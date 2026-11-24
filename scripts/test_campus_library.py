import json
import unittest

from campus_access import DEVICE_SECONDS, LIBRARY_ENDPOINT, LIBRARY_LABEL, LIBRARY_PATH, LIBRARY_SOURCE
from personal_api import digest
import test_campus_access as fixtures
from test_campus_access import Visitor


PERMISSION = {'flag': True, 'code': 200, 'data': {
    'allowOpenFreeFile': True, 'allowOpenfile': True, 'allowSearch': True, 'allowMetadata': True}}


class LibraryTests(unittest.TestCase):
    setUp = fixtures.CampusTests.setUp
    tearDown = fixtures.CampusTests.tearDown
    configure = fixtures.CampusTests.configure

    def grant(self, visitor, result=None, **headers):
        return visitor.call(LIBRARY_PATH, {'result': PERMISSION if result is None else result},
                            **{'HTTP_CONTENT_TYPE': 'application/json', **headers})

    def test_anonymous_report_grants_remembered_access_not_current_network(self):
        self.configure(mode='verified')
        visitor = Visitor(self.access)
        state = visitor.call('/api/access/status')[1]
        self.assertFalse(state['allowed'])
        self.assertEqual(state['library_verification'], {'endpoint': LIBRARY_ENDPOINT, 'required': True})
        code, state = self.grant(visitor)
        self.assertEqual(code, 200)
        self.assertTrue(state['browser_verified'] and state['allowed'])
        self.assertFalse(state['on_campus'] or state['signed_in'] or state['library_verification']['required'])
        cookie = next(value for name, value in visitor.headers if name == 'Set-Cookie')
        for part in ['__Host-pku_campus=', 'HttpOnly', 'Secure', 'SameSite=Lax']:
            self.assertIn(part, cookie)
        self.assertEqual(visitor.call('/api/me/courses')[0], 401)
        self.assertEqual(visitor.call('/api/me/campus-browsers')[0], 401)
        visitor.ip = '198.51.100.8'
        self.assertEqual(visitor.call('/api/data')[0], 200)
        self.assertEqual(Visitor(self.access).call('/api/data')[0], 403)
        self.grant(visitor)
        records = self.admin.call('/api/me/campus-browsers')[1]['browsers']
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]['network'], LIBRARY_SOURCE)
        self.assertEqual(records[0]['network_label'], LIBRARY_LABEL)
        self.assertEqual(records[0]['status'], 'verified')
        self.assertEqual(records[0]['account_count'], 0)
        self.assertNotIn(visitor.cookies['__Host-pku_campus'], json.dumps(records))
        self.now += DEVICE_SECONDS + 1
        self.assertEqual(visitor.call('/api/data')[0], 403)

    def test_registration_binding_and_new_browser_login(self):
        self.configure(mode='verified')
        visitor = Visitor(self.access)
        self.grant(visitor)
        self.assertEqual(visitor.register('student')[0], 200)
        self.assertEqual(visitor.call('/api/me/access-settings')[0], 403)
        user = self.admin.call('/api/me/campus-users')[1]['users'][0]
        self.assertEqual(user['network'], LIBRARY_SOURCE)
        fresh = Visitor(self.access)
        fresh.call('/api/auth/session')
        self.assertEqual(fresh.call('/api/auth/login', {'username': 'student', 'password': 'campus-test-1234'})[0], 200)
        state = fresh.call('/api/access/status')[1]
        self.assertTrue(state['account_verified'] and state['allowed'])
        self.assertFalse(state['browser_verified'] or state['library_verification']['required'])
        self.assertEqual(fresh.call('/api/me/courses')[0], 200)
        self.assertEqual(self.admin.call('/api/me/access-settings')[1]['counts'], {'browsers': 1, 'accounts': 1})
        self.admin.call('/api/me/campus-revoke', {'user_id': user['id']})
        self.assertEqual(visitor.call('/api/data')[0], 403)
        self.assertEqual(fresh.call('/api/data')[0], 403)

    def test_requires_explicit_fulltext_permission_and_same_origin_json(self):
        visitor = Visitor(self.access)
        for result in [False, {}, {'flag': True}, {**PERMISSION, 'flag': 'true'},
                       {**PERMISSION, 'code': '200'}, {**PERMISSION, 'code': 403},
                       {**PERMISSION, 'data': {'allowSearch': True, 'allowOpenFreeFile': True}},
                       {**PERMISSION, 'data': {'allowOpenfile': 'true'}}]:
            with self.subTest(result=result):
                self.assertIn(self.grant(visitor, result)[0], (400, 403))
        for headers in [{'HTTP_ORIGIN': ''}, {'HTTP_ORIGIN': 'https://evil.example'},
                        {'HTTP_CONTENT_TYPE': 'text/plain'}, {'HTTP_SEC_FETCH_SITE': 'cross-site'}]:
            self.assertEqual(self.grant(visitor, **headers)[0], 403)
        self.assertEqual(visitor.call(LIBRARY_PATH)[0], 405)
        self.assertEqual(visitor.call(LIBRARY_PATH, {'verified': True}, HTTP_CONTENT_TYPE='application/json')[0], 400)
        self.assertEqual(self.grant(visitor, CONTENT_LENGTH='4097')[0], 400)
        self.assertNotIn('__Host-pku_campus', visitor.cookies)

    def test_switch_disables_existing_library_grants_without_changing_ip_rules(self):
        self.configure(mode='verified')
        visitor = Visitor(self.access)
        self.grant(visitor)
        visitor.register('student')
        self.configure(library_verification_enabled=False)
        state = visitor.call('/api/access/status')[1]
        self.assertFalse(state['browser_verified'] or state['account_verified'] or state['allowed'])
        self.assertFalse(state['library_verification']['required'])
        self.assertEqual(self.grant(visitor)[0], 404)
        self.assertEqual(self.admin.call('/api/me/access-settings')[1]['counts'], {'browsers': 0, 'accounts': 0})
        self.assertEqual(self.admin.call('/api/me/campus-browsers')[1]['browsers'][0]['status'], 'source_disabled')
        self.assertEqual(self.admin.call('/api/me/campus-users')[1]['users'][0]['network_label'], LIBRARY_LABEL)
        self.assertEqual(Visitor(self.access, '162.105.1.2').call('/api/data')[0], 200)
        self.configure(library_verification_enabled=True)
        self.assertEqual(visitor.call('/api/data')[0], 200)

    def test_strict_mode_never_uses_a_library_report_or_saved_library_grant(self):
        visitor = Visitor(self.access)
        self.grant(visitor)
        self.configure(mode='strict')
        state = visitor.call('/api/access/status')[1]
        self.assertTrue(state['browser_verified'])
        self.assertFalse(state['allowed'] or state['on_campus'] or state['library_verification']['required'])
        self.assertEqual(self.grant(visitor)[0], 403)
        self.assertEqual(visitor.call('/api/data')[0], 403)
        visitor.ip = '162.105.1.2'
        self.assertEqual(visitor.call('/api/data')[0], 200)

    def test_real_network_upgrades_library_record_and_is_never_downgraded(self):
        visitor = Visitor(self.access)
        self.grant(visitor)
        visitor.register('student')
        token = visitor.cookies['__Host-pku_campus']
        visitor.ip = '162.105.1.2'
        self.assertTrue(visitor.call('/api/access/status')[1]['on_campus'])
        visitor.ip = '203.0.113.24'
        self.grant(visitor)
        with self.personal.db() as db:
            self.assertEqual(db.execute('SELECT network FROM campus_devices WHERE token_hash=?', (digest(token),)).fetchone()[0], '162.105.0.0/16')
        fresh = Visitor(self.access)
        self.grant(fresh)
        fresh.call('/api/auth/session')
        fresh.call('/api/auth/login', {'username': 'student', 'password': 'campus-test-1234'})
        user = self.admin.call('/api/me/campus-users')[1]['users'][0]
        self.assertEqual(user['network'], '162.105.0.0/16')

    def test_old_settings_keep_modes_dates_and_networks(self):
        with self.personal.db() as db:
            before = json.loads(db.execute('SELECT payload FROM campus_settings').fetchone()[0])
            before.pop('library_verification_enabled')
            before['mode'] = 'verified'
            db.execute('UPDATE campus_settings SET payload=?', (json.dumps(before),))
        current = self.admin.call('/api/me/access-settings')[1]['settings']
        self.assertTrue(current.pop('library_verification_enabled'))
        self.assertEqual(current, before)
        self.configure(transition_enabled=True)
        self.assertEqual(self.admin.call('/api/me/access-settings')[1]['settings']['mode'], 'verified')

    def test_library_flag_requires_boolean_and_reports_are_rate_limited(self):
        current = self.admin.call('/api/me/access-settings')[1]
        code, _ = self.admin.call('/api/me/access-settings', {'revision': current['revision'],
            'changes': {'library_verification_enabled': 'true'}}, 'PATCH')
        self.assertEqual(code, 400)
        visitor = Visitor(self.access)
        for _ in range(120):
            self.assertEqual(self.grant(visitor)[0], 200)
        self.assertEqual(self.grant(visitor)[0], 429)


if __name__ == '__main__':
    unittest.main()
