import base64
import hashlib
import hmac
import json
import tempfile
import unittest
from pathlib import Path

from campus_access import CampusAccess, DEVICE_SECONDS
from campus_attestation import PURPOSE, CURRENT_NETWORK_SECONDS
from personal_api import PersonalAPI
from test_campus_access import Visitor


class AttestationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.now = 1795500000
        self.config = {'url':'https://verifier.example/attest', 'secret':'a1' * 32}
        self.personal = PersonalAPI(Path(self.tmp.name) / 'test.sqlite3', 'https://test.local', now=lambda:self.now)
        def app(env, start):
            if self.personal.handles(env['PATH_INFO']):
                return self.personal(env, start)
            start('200 OK', [('Content-Type','application/json')])
            return [b'{}']
        self.base = app
        self.app = CampusAccess(app, self.personal, attestation_config=self.config)
        self.visitor = Visitor(self.app, '203.0.113.24')
        self.configure(mode='verified')

    def tearDown(self):
        self.tmp.cleanup()

    def configure(self, **changes):
        with self.personal.db() as db:
            row = db.execute('SELECT payload FROM campus_settings').fetchone()
            db.execute('UPDATE campus_settings SET payload=?', (json.dumps({**json.loads(row[0]), **changes}),))

    def challenge(self, visitor=None):
        code, result = (visitor or self.visitor).call('/api/access/challenge', {})
        self.assertEqual(code, 200, result)
        return result['nonce']

    def sign(self, nonce, **changes):
        payload = {'v':1,'nonce':nonce,'ip':'240c:c001:1234:abcd::5678',
                   'iat':int(self.now),'exp':int(self.now)+120,'aud':'https://test.local', **changes}
        encoded = base64.urlsafe_b64encode(json.dumps(payload, separators=(',',':')).encode()).decode().rstrip('=')
        mac = hmac.new(self.config['secret'].encode(), (PURPOSE+'.'+encoded).encode(), hashlib.sha256).digest()
        return encoded + '.' + base64.urlsafe_b64encode(mac).decode().rstrip('=')

    def verify(self, nonce=None, **changes):
        nonce = nonce or self.challenge()
        return self.visitor.call('/api/access/verify', {'token':self.sign(nonce, **changes)})

    def test_ipv6_grants_anonymous_browser_then_off_campus_use(self):
        before = self.visitor.call('/api/access/status')[1]
        self.assertFalse(before['allowed'])
        self.assertTrue(before['verification']['required'])
        code, state = self.verify()
        self.assertEqual(code, 200)
        self.assertTrue(state['on_campus'] and state['browser_verified'] and state['allowed'])
        self.assertFalse(state['signed_in'])
        self.assertFalse(state['verification']['required'])
        self.visitor.ip = '198.51.100.5'
        state = self.visitor.call('/api/access/status')[1]
        self.assertFalse(state['on_campus'])
        self.assertTrue(state['allowed'] and state['browser_verified'])
        self.assertEqual(self.visitor.call('/api/data')[0], 200)
        self.now += DEVICE_SECONDS + 1
        self.assertEqual(self.visitor.call('/api/data')[0], 403)

    def test_known_ipv4_can_also_be_witnessed(self):
        self.assertTrue(self.verify(ip='162.105.10.20')[1]['browser_verified'])

    def test_neighbouring_cernet_or_operator_addresses_do_not_grant(self):
        for ip in ['240c:c002::1', '2001:da8:202::1', '2001:250::1', '111.205.233.132', '106.120.124.1']:
            with self.subTest(ip=ip):
                code, state = self.verify(ip=ip)
                self.assertEqual(code, 200)
                self.assertFalse(state['allowed'] or state['browser_verified'])

    def test_tokens_are_bound_to_the_originating_browser_and_one_use(self):
        token = self.sign(self.challenge())
        other = Visitor(self.app, self.visitor.ip)
        self.assertEqual(other.call('/api/access/verify', {'token':token})[0], 403)
        self.challenge(other)
        self.assertEqual(other.call('/api/access/verify', {'token':token})[0], 403)
        self.assertEqual(self.visitor.call('/api/access/verify', {'token':token})[0], 200)
        self.assertEqual(self.visitor.call('/api/access/verify', {'token':token})[0], 403)
        with self.personal.db() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM campus_devices').fetchone()[0], 1)

    def test_browser_cannot_change_ip_signature_or_success_flag(self):
        nonce = self.challenge()
        token = self.sign(nonce)
        forged = token[:-5] + ('a' if token[-5] != 'a' else 'b') + token[-4:]
        for body in [{'verified':True}, {'ip':'162.105.1.2'}, {'token':forged}, {'token':token,'verified':True}]:
            self.assertIn(self.visitor.call('/api/access/verify', body)[0], (400,403))
        for header in ['HTTP_CF_CONNECTING_IP', 'HTTP_CF_CONNECTING_IPV6', 'HTTP_X_REAL_IP', 'HTTP_X_FORWARDED_FOR']:
            state = self.visitor.call('/api/access/status', **{header:'240c:c001::1'})[1]
            self.assertFalse(state['browser_verified'])

    def test_expired_future_wrong_audience_and_invalid_addresses(self):
        nonce = self.challenge()
        for changes in [{'exp':int(self.now)}, {'iat':int(self.now)+6},
                        {'exp':int(self.now)+121}, {'aud':'https://evil.example'},
                        {'ip':'240c:c001::1, 203.0.113.1'}, {'iat':True}]:
            with self.subTest(changes=changes):
                self.assertEqual(self.verify(nonce, **changes)[0], 403)
        self.assertEqual(self.visitor.call('/api/access/verify', {'token':self.sign('x'*64)})[0], 403)
        token = self.sign(nonce)
        self.now += 121
        self.assertEqual(self.visitor.call('/api/access/verify', {'token':token})[0], 403)

    def test_changing_network_between_challenge_and_response_retries(self):
        token = self.sign(self.challenge())
        self.visitor.ip = '198.51.100.5'
        self.assertEqual(self.visitor.call('/api/access/verify', {'token':token})[0], 403)
        self.assertFalse(self.visitor.call('/api/access/status')[1]['browser_verified'])

    def test_strict_access_expires_and_needs_fresh_network_proof(self):
        self.configure(mode='strict')
        self.verify()
        self.assertEqual(self.visitor.call('/api/data')[0], 200)
        self.now += CURRENT_NETWORK_SECONDS-44
        state = self.visitor.call('/api/access/status')[1]
        self.assertTrue(state['allowed'] and state['verification']['required'])
        self.now += 44
        state = self.visitor.call('/api/access/status')[1]
        self.assertFalse(state['on_campus'] or state['allowed'])
        self.assertTrue(state['browser_verified'])
        self.assertEqual(self.visitor.call('/api/data')[0], 403)
        self.verify()
        self.visitor.ip = '198.51.100.5'
        self.assertEqual(self.visitor.call('/api/data')[0], 403)
        self.configure(mode='verified')
        self.assertEqual(self.visitor.call('/api/data')[0], 200)

    def test_account_binding_survives_another_device(self):
        self.verify()
        self.visitor.ip = '198.51.100.5'
        self.assertEqual(self.visitor.register('campus_student')[0], 200)
        other = Visitor(self.app)
        other.call('/api/auth/session')
        self.assertEqual(other.call('/api/auth/login', {'username':'campus_student','password':'campus-test-1234'})[0], 200)
        state = other.call('/api/access/status')[1]
        self.assertTrue(state['account_verified'] and state['allowed'])
        self.assertFalse(state['browser_verified'])

    def test_removed_network_revokes_both_cached_proof_and_grant(self):
        self.verify()
        self.configure(networks=[{'cidr':'162.105.0.0/16', 'label':'本部'}])
        state = self.visitor.call('/api/access/status')[1]
        self.assertFalse(state['on_campus'] or state['browser_verified'] or state['allowed'])

    def test_cookie_flags_and_wrong_origin_are_rejected(self):
        self.challenge()
        cookie = next(v for k,v in self.visitor.headers if k == 'Set-Cookie')
        for flag in ['__Host-pku_campus_probe=', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']:
            self.assertIn(flag, cookie)
        for origin in ['', 'https://evil.example', 'null']:
            self.assertEqual(self.visitor.call('/api/access/challenge', {}, HTTP_ORIGIN=origin)[0], 403)
        self.assertEqual(self.visitor.call('/api/access/challenge', {}, HTTP_SEC_FETCH_SITE='cross-site')[0], 403)
        self.assertEqual(self.visitor.call('/api/access/challenge')[0], 405)

    def test_new_challenge_invalidates_previous_and_cookie_is_reused(self):
        first = self.challenge()
        cookie = self.visitor.cookies.copy()
        second = self.challenge()
        self.assertEqual(cookie, self.visitor.cookies)
        self.assertEqual(self.verify(first)[0], 403)
        self.assertEqual(self.verify(second)[0], 200)

    def test_key_rotation_invalidates_current_network_without_revoking_historical_grants(self):
        self.verify()
        self.configure(mode='strict')
        replacement = CampusAccess(self.base, self.personal,
            attestation_config={**self.config, 'secret':'b2'*32})
        self.visitor.app = replacement
        state = self.visitor.call('/api/access/status')[1]
        self.assertFalse(state['on_campus'] or state['allowed'])
        self.assertTrue(state['browser_verified'])

    def test_disabled_by_default_and_existing_direct_verification_works(self):
        app = CampusAccess(self.base, self.personal, attestation_config={})
        off = Visitor(app)
        self.assertNotIn('verification', off.call('/api/access/status')[1])
        self.assertEqual(off.call('/api/access/challenge', {})[0], 404)
        campus = Visitor(app, '162.105.3.4')
        self.assertTrue(campus.call('/api/access/status')[1]['browser_verified'])

    def test_measure_network_attempts_without_counting_forged_results(self):
        self.verify()
        self.verify(ip='198.51.100.4')
        self.challenge()
        self.assertEqual(self.visitor.call('/api/access/verify', {'token':'fake'})[0], 403)
        with self.personal.db() as db:
            counts = {row['kind']:row['total'] for row in db.execute('SELECT * FROM campus_network_counts')}
        self.assertEqual(counts, {'started':3, 'ipv6':1, 'matched_ipv6':1, 'ipv4':1})


if __name__ == '__main__':
    unittest.main()
