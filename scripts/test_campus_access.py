import io
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta
from http.cookies import SimpleCookie
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from campus_access import CampusAccess, DEFAULT_SETTINGS, DEVICE_SECONDS
from personal_api import PersonalAPI, digest


class Visitor:
    def __init__(self, app, ip='203.0.113.24'):
        self.app, self.ip, self.cookies, self.csrf = app, ip, {}, ''

    def call(self, path, body=None, method=None, **extra):
        raw = json.dumps(body).encode() if body is not None else b''
        path, _, query = path.partition('?')
        env = {'PATH_INFO': path, 'QUERY_STRING': query, 'REQUEST_METHOD': method or ('POST' if body is not None else 'GET'),
            'HTTP_HOST': 'test.local', 'HTTP_ORIGIN': 'https://test.local', 'REMOTE_ADDR': self.ip,
            'HTTP_COOKIE': '; '.join(k+'='+v for k,v in self.cookies.items()), 'HTTP_X_CSRF_TOKEN': self.csrf,
            'CONTENT_LENGTH': str(len(raw)), 'wsgi.input': io.BytesIO(raw), **extra}
        received = []
        result = json.loads(b''.join(self.app(env, lambda status,headers: received.append((int(status.split()[0]),headers)))))
        self.headers = received[0][1]
        for key,value in self.headers:
            if key.lower() == 'set-cookie':
                self.cookies.update({k:m.value for k,m in SimpleCookie(value).items()})
        if 'csrf' in result:
            self.csrf = result['csrf']
        return received[0][0], result

    def register(self, name):
        self.call('/api/auth/session')
        return self.call('/api/auth/register', {'username':name,'password':'campus-test-1234','question_id':'hometown','answer':'北京'})


class CampusTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.now = datetime(2026,11,24,12,tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()
        self.personal = PersonalAPI(Path(self.tmp.name)/'personal.sqlite3','https://test.local',now=lambda:self.now)
        self.personal.admin_user_id_file = Path(self.tmp.name)/'admin-id'
        def app(env,start):
            if self.personal.handles(env['PATH_INFO']):
                return self.personal(env,start)
            start('200 OK',[('Content-Type','application/json'),('Cache-Control','no-store')])
            return [b'{"snapshot":{"queries":["protected-data"]}}']
        self.access = CampusAccess(app,self.personal)
        self.admin = Visitor(self.access)
        self.admin.register('administrator')
        with self.personal.db() as db:
            self.admin_id = db.execute('SELECT id FROM users WHERE username=?',('administrator',)).fetchone()[0]
        self.personal.admin_user_id_file.write_text(self.admin_id)

    @patch('exam_schedule.latest_complete')
    def test_exam_overlay_requires_admin_and_atomic_save(self, latest):
        latest.return_value = {'queries': [{'building': '一教', 'rows': [{'room': '101'}]}]}
        path = '/api/me/exam-schedule'
        visitor = Visitor(self.access)
        self.assertEqual(visitor.call(path)[0], 401)
        visitor.register('study_test')
        self.assertEqual(visitor.call(path)[0], 403)
        body = {'revision': 0, 'text': '2026-12-30 09:00 11:00 一教101'}
        self.assertEqual(visitor.call(path, body)[0], 403)
        self.assertEqual(self.admin.call(path, body, HTTP_X_CSRF_TOKEN='')[0], 403)
        self.assertEqual(self.admin.call(path, {**body, 'text': body['text'] + '\n错误'})[0], 400)
        self.assertEqual(self.admin.call(path)[1]['events'], [])
        status, updated = self.admin.call(path, body)
        self.assertEqual(status, 200)
        self.assertEqual(updated['events'], [['2026-12-30', '09:00', '11:00', '一教101']])
        self.assertEqual(self.admin.call(path, body)[0], 409)
        self.assertEqual(self.admin.call(path, {'revision': 1, 'text': ''})[1]['events'], [])
        with self.personal.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM campus_audit WHERE action='exam-supplement'").fetchone()[0], 2)

    def tearDown(self):
        self.tmp.cleanup()

    def configure(self, **changes):
        status,current = self.admin.call('/api/me/access-settings')
        self.assertEqual(status,200)
        status,result = self.admin.call('/api/me/access-settings',{'revision':current['revision'],'changes':changes},'PATCH')
        self.assertEqual(status,200,result)
        return result

    def test_anonymous_auto_verification_and_cookie_security(self):
        self.configure(mode='verified')
        campus = Visitor(self.access,'162.105.10.25')
        code,state = campus.call('/api/access/status')
        self.assertEqual(code,200)
        self.assertTrue(state['on_campus'] and state['browser_verified'])
        self.assertFalse(state['signed_in'])
        cookie = next(v for k,v in campus.headers if k=='Set-Cookie')
        for flag in ['__Host-pku_campus=','HttpOnly','Secure','SameSite=Lax','Path=/']:
            self.assertIn(flag,cookie)
        campus.ip = '203.0.113.24'
        self.assertEqual(campus.call('/api/data')[0],200)
        stranger = Visitor(self.access)
        self.assertEqual(stranger.call('/api/data')[0],403)
        stranger.cookies['__Host-pku_campus'] = 'f'*64
        self.assertEqual(stranger.call('/api/data')[0],403)
        self.now += DEVICE_SECONDS+1
        self.assertEqual(campus.call('/api/data')[0],403)

    def test_account_binding_and_new_browser_login(self):
        self.configure(mode='verified')
        original = Visitor(self.access,'162.105.1.2')
        original.call('/api/access/status')
        original.ip = '203.0.113.24'
        self.assertEqual(original.register('student')[0],200)
        fresh = Visitor(self.access)
        fresh.call('/api/auth/session')
        self.assertEqual(fresh.call('/api/auth/login',{'username':'student','password':'campus-test-1234'})[0],200)
        state = fresh.call('/api/access/status')[1]
        self.assertTrue(state['account_verified'])
        self.assertFalse(state['browser_verified'])
        self.assertEqual(fresh.call('/api/data')[0],200)
        self.assertEqual(fresh.call('/api/auth/logout',{})[0],200)
        self.assertEqual(fresh.call('/api/data')[0],403)

    def test_admin_records_include_anonymous_browsers_without_exposing_credentials(self):
        visitor = Visitor(self.access, '162.105.1.2')
        visitor.call('/api/access/status')
        code, result = self.admin.call('/api/me/campus-browsers')
        self.assertEqual(code, 200)
        self.assertEqual(len(result['browsers']), 1)
        browser = result['browsers'][0]
        self.assertEqual(browser['account_count'], 0)
        self.assertEqual(browser['status'], 'verified')
        self.assertEqual(browser['verified_at'], self.now)
        self.assertEqual(browser['expires'], self.now + DEVICE_SECONDS)
        self.assertEqual(browser['network_label'], '北京大学本部')
        token = visitor.cookies['__Host-pku_campus']
        self.assertNotIn(token, json.dumps(result))
        self.assertNotIn(digest(token), json.dumps(result))
        self.assertNotIn('token_hash', browser)
        self.assertRegex(browser['id'], r'^[A-F0-9]{12}$')
        self.assertEqual(self.admin.call('/api/me/campus-users')[1]['users'], [])
        self.assertEqual(self.admin.call('/api/me/access-settings')[1]['counts'], {'browsers': 1, 'accounts': 0})
        visitor.call('/api/access/status')
        self.assertEqual(self.admin.call('/api/me/campus-browsers')[1], result)

        visitor.register('student')
        bound = self.admin.call('/api/me/campus-browsers')[1]['browsers'][0]
        self.assertEqual(bound['id'], browser['id'])
        self.assertEqual(bound['account_count'], 1)
        user = self.admin.call('/api/me/campus-users')[1]['users'][0]
        self.assertEqual(user['username'], 'student')
        self.assertEqual(user['status'], 'verified')
        self.assertEqual(self.admin.call('/api/me/access-settings')[1]['counts'], {'browsers': 1, 'accounts': 1})
        self.admin.call('/api/me/campus-revoke', {'user_id': user['id']})
        self.assertEqual(self.admin.call('/api/me/campus-browsers')[1]['browsers'][0]['status'], 'revoked')
        self.assertEqual(self.admin.call('/api/me/campus-users')[1]['users'][0]['status'], 'revoked')
        self.assertEqual(self.admin.call('/api/me/access-settings')[1]['counts'], {'browsers': 0, 'accounts': 0})

    def test_verification_records_require_admin_even_in_strict_mode(self):
        stranger, ordinary = Visitor(self.access), Visitor(self.access)
        ordinary.register('ordinary')
        self.configure(mode='strict')
        for path in ['/api/me/campus-browsers', '/api/me/campus-users']:
            self.assertEqual(stranger.call(path)[0], 401)
            self.assertEqual(ordinary.call(path)[0], 403)
            self.assertEqual(self.admin.call(path)[0], 200)
            self.assertEqual(self.admin.call(path, HTTP_SEC_FETCH_SITE='cross-site')[0], 403)
            self.assertEqual(self.admin.call(path, {})[0], 405)

    def test_record_states_and_totals_exclude_expired_revoked_and_removed_networks(self):
        visitor = Visitor(self.access, '162.105.1.2')
        visitor.register('student')
        self.configure(networks=[{'cidr': '202.112.176.0/20', 'label': '医学部'}])
        with self.personal.db() as db:
            for name, expires, revoked in [('active', self.now+100, 0), ('expired', self.now, 0), ('revoked', self.now+100, 1)]:
                db.execute('INSERT INTO campus_devices VALUES (?,?,?,?,?)',
                    (digest(name), self.now, expires, '202.112.176.0/20', revoked))
        records = self.admin.call('/api/me/campus-browsers')[1]['browsers']
        self.assertCountEqual([r['status'] for r in records], ['verified', 'expired', 'revoked', 'network_removed'])
        self.assertEqual(self.admin.call('/api/me/campus-users')[1]['users'][0]['status'], 'network_removed')
        self.assertEqual(self.admin.call('/api/me/access-settings')[1]['counts'], {'browsers': 1, 'accounts': 0})

    def test_browser_record_list_is_bounded_and_newest_first(self):
        with self.personal.db() as db:
            db.executemany('INSERT INTO campus_devices VALUES (?,?,?,?,0)', [
                (digest(f'browser-{i}'), self.now-i, self.now+100, '162.105.0.0/16') for i in range(205)])
        records = self.admin.call('/api/me/campus-browsers')[1]['browsers']
        self.assertEqual(len(records), 200)
        self.assertEqual([r['verified_at'] for r in records], [self.now-i for i in range(200)])
        self.assertEqual(self.admin.call('/api/me/access-settings')[1]['counts']['browsers'], 205)

    def test_existing_session_is_automatically_bound_on_campus(self):
        visitor = Visitor(self.access)
        visitor.register('existing')
        self.assertFalse(visitor.call('/api/access/status')[1]['account_verified'])
        visitor.ip = '162.105.3.4'
        self.assertTrue(visitor.call('/api/access/status')[1]['account_verified'])
        visitor.ip = '203.0.113.24'
        self.configure(mode='verified')
        visitor.cookies.pop('__Host-pku_campus')
        self.assertEqual(visitor.call('/api/data')[0],200)

    def test_strict_mode_checks_each_request_and_admin_can_recover(self):
        visitor = Visitor(self.access,'162.105.3.4')
        visitor.register('student')
        self.configure(mode='strict')
        self.assertEqual(visitor.call('/api/data')[0],200)
        visitor.ip = '203.0.113.24'
        self.assertEqual(visitor.call('/api/data')[0],403)
        self.assertEqual(visitor.call('/api/me/courses')[0],403)
        self.assertEqual(visitor.call('/api/auth/session')[0],200)
        self.assertEqual(self.admin.call('/api/me/admin-stats')[0],200)
        self.configure(mode='public')
        self.assertEqual(visitor.call('/api/data')[0],200)

    def test_headers_cannot_forge_campus_origin(self):
        self.configure(mode='verified')
        visitor = Visitor(self.access)
        for headers in [{'HTTP_X_REAL_IP':'162.105.1.2'}, {'HTTP_X_FORWARDED_FOR':'162.105.1.2'},
                        {'HTTP_X_CAMPUS_VERIFIED':'true'}, {'REMOTE_ADDR':'127.0.0.1','HTTP_X_FORWARDED_FOR':'162.105.1.2'},
                        {'REMOTE_ADDR':'127.0.0.1','HTTP_X_REAL_IP':'162.105.1.2, 8.8.8.8'}]:
            self.assertEqual(visitor.call('/api/data',**headers)[0],403)
        self.assertEqual(visitor.call('/api/data',REMOTE_ADDR='127.0.0.1',HTTP_X_REAL_IP='::ffff:162.105.1.2')[0],200)
        stranger = Visitor(self.access)
        self.assertEqual(stranger.call('/api/access/status',{'verified':True})[0],405)
        self.assertEqual(stranger.call('/api/data')[0],403)

    def test_revocation_removes_account_and_linked_browser_access(self):
        self.configure(mode='verified')
        visitor = Visitor(self.access,'162.105.1.2')
        visitor.register('student')
        visitor.ip = '203.0.113.24'
        users = self.admin.call('/api/me/campus-users')[1]['users']
        user_id = next(u['id'] for u in users if u['username']=='student')
        self.assertEqual(self.admin.call('/api/me/campus-revoke',{'user_id':user_id})[0],200)
        self.assertEqual(visitor.call('/api/data')[0],403)
        visitor.call('/api/auth/login',{'username':'student','password':'campus-test-1234'})
        self.assertEqual(visitor.call('/api/data')[0],403)
        visitor.ip = '162.105.1.2'
        visitor.call('/api/access/status')
        visitor.ip = '203.0.113.24'
        self.assertEqual(visitor.call('/api/data')[0],200)

    def test_transition_is_per_open_state_and_does_not_switch_modes(self):
        self.configure(transition_enabled=True)
        visitor = Visitor(self.access)
        for _ in range(3):
            state = visitor.call('/api/access/status')[1]
            self.assertTrue(state['transition']['active'])
            self.assertEqual(state['transition']['auto_close_seconds'],20)
            self.assertEqual(state['transition']['title'], '期末自习提醒')
            opening = state['transition']['message'].split('\n\n', 1)[0]
            self.assertIn('考场信息还不全', opening)
            self.assertIn('请以教室门口的通知和现场安排为准', opening)
            self.assertIn('选好日期，展开「当天考试」就能查考场。',state['transition']['message'])
            self.assertNotIn('北大门户',state['transition']['message'])
            self.assertIn('至 1 月 10 日，一教至四教、理教、老地学楼和文史楼每天早 7 点开门，晚 11 点关门',state['transition']['message'])
            self.assertIn('本次考试周已收录 85 间教室的 275 条考场安排',state['transition']['message'])
            self.assertEqual(state['transition']['message'].splitlines()[-1], '发现遗漏，点「反馈」告诉我吧～')
            self.assertIn('考前留 30 分钟，考后留 10 分钟',state['transition']['message'])
            self.assertIn('「反馈」',state['transition']['message'])
            self.assertNotIn('校园网',state['transition']['message'])
        verified = Visitor(self.access, '162.105.10.25').call('/api/access/status')[1]
        self.assertTrue(verified['browser_verified'])
        self.assertEqual(verified['transition'],state['transition'])
        self.now = datetime(2026,12,8,tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()
        state = visitor.call('/api/access/status')[1]
        self.assertFalse(state['transition']['active'])
        self.assertEqual(state['mode'],'public')
        self.assertEqual(visitor.call('/api/data')[0],200)

    def test_admin_auth_csrf_revision_and_validation(self):
        stranger = Visitor(self.access)
        self.assertEqual(stranger.call('/api/me/access-settings')[0],401)
        stranger.register('ordinary')
        self.assertEqual(stranger.call('/api/me/access-settings')[0],403)
        current = self.admin.call('/api/me/access-settings')[1]
        edit = {'revision':current['revision'],'changes':{'mode':'strict'}}
        self.assertEqual(self.admin.call('/api/me/access-settings',edit,'PATCH',HTTP_X_CSRF_TOKEN='forged')[0],403)
        self.assertEqual(self.admin.call('/api/me/access-settings',edit,'PATCH',HTTP_ORIGIN='https://evil.example')[0],403)
        for changes in [{'mode':'anything'},{'mode':[]},{'transition_enabled':1},
                        {'transition_end':'bad'}, {'networks':[]},
                        {'networks':[{'cidr':'0.0.0.0/0','label':'all'}]},
                        {'networks':[{'cidr':'127.0.0.1/32','label':'local'}]},
                        {'networks':[{'cidr':'162.105.1.1/16','label':'misaligned'}]}]:
            status,_ = self.admin.call('/api/me/access-settings',{'revision':current['revision'],'changes':changes},'PATCH')
            self.assertEqual(status,400,changes)
        self.configure(mode='verified')
        self.assertEqual(self.admin.call('/api/me/access-settings',edit,'PATCH')[0],409)

    def test_network_removal_invalidates_prior_grants_and_database_failure_closes_access(self):
        visitor = Visitor(self.access,'162.105.1.2')
        visitor.register('student')
        visitor.ip = '203.0.113.24'
        self.configure(mode='verified',networks=[{'cidr':'162.105.128.0/17','label':'narrowed'}])
        self.assertEqual(visitor.call('/api/data')[0],403)
        with patch.object(self.personal,'db',side_effect=sqlite3.OperationalError('test outage')):
            self.assertEqual(visitor.call('/api/data')[0],503)
            self.assertEqual(visitor.call('/api/mobile/upload',{})[0],200)

    def test_medical_ipv6_and_configuration_survive_restart(self):
        self.configure(mode='strict')
        for ip in ['202.112.176.1', '202.112.191.254', '211.71.48.1', '211.71.63.254',
                   '211.82.64.1', '211.82.79.254', '222.28.96.1', '222.28.111.254']:
            visitor = Visitor(self.access, ip)
            self.assertTrue(visitor.call('/api/access/status')[1]['on_campus'])
        for ip in ['202.112.175.255','211.71.64.1','211.82.80.1','222.28.112.1']:
            self.assertEqual(Visitor(self.access, ip).call('/api/data')[0], 403)
        self.configure(networks=[{**row, 'label':'IPv6 test only'} if row['cidr']=='2001:da8:201::/48' else row
                                 for row in DEFAULT_SETTINGS['networks']])
        visitor = Visitor(self.access, '2001:da8:201::1234')
        self.assertEqual(visitor.call('/api/data')[0], 200)
        restarted = CampusAccess(self.access.app, self.personal)
        self.assertEqual(Visitor(restarted).call('/api/data')[0], 403)
        self.assertEqual(Visitor(restarted, '2001:da8:201::1234').call('/api/data')[0], 200)

    def test_current_campus_can_replace_an_obsolete_account_network(self):
        visitor = Visitor(self.access, '162.105.1.2')
        visitor.register('student')
        self.configure(mode='verified', networks=[{'cidr':'202.112.176.0/20','label':'医学部'}])
        visitor.ip = '203.0.113.24'
        self.assertFalse(visitor.call('/api/access/status')[1]['allowed'])
        visitor.ip = '202.112.190.25'
        self.assertTrue(visitor.call('/api/access/status')[1]['account_verified'])
        visitor.ip = '203.0.113.24'
        visitor.cookies.pop('__Host-pku_campus')
        self.assertEqual(visitor.call('/api/data')[0], 200)

    def test_production_entry_point_preserves_upload_credentials_and_feature_rollback(self):
        import mobile_server
        root = Path(__file__).resolve().parents[1]
        mobile = mobile_server.MobileAPI(root, Path(self.tmp.name)/'data', 'test-upload-key-'+'a'*32,
            now=lambda:datetime.fromtimestamp(self.now, ZoneInfo('Asia/Shanghai')))
        snapshot = json.loads((root/'tests/fixtures/2026-09-28_100728/snapshot.json').read_text())
        fetched = datetime.fromtimestamp(self.now, ZoneInfo('Asia/Shanghai'))
        snapshot['fetched_at'] = fetched.isoformat()
        dates = sorted({q['date'] for q in snapshot['queries']})
        for query in snapshot['queries']:
            query['date'] = (fetched + timedelta(days=dates.index(query['date']))).date().isoformat()
        with patch.dict('os.environ', {'CLASSROOM_CAMPUS_ACCESS':'1'}), \
                patch.object(mobile_server,'_personal',self.personal), \
                patch.object(mobile_server,'_campus',None), patch.object(mobile_server,'_app',mobile):
            visitor = Visitor(mobile_server.application)
            self.assertEqual(visitor.call('/api/access/status')[0], 200)
            self.assertEqual(visitor.call('/api/mobile/upload', snapshot)[0], 401)
            self.assertEqual(visitor.call('/api/mobile/upload', snapshot, HTTP_AUTHORIZATION='Bearer test-upload-key-'+'a'*32)[0], 200)
            self.assertEqual(len(visitor.call('/api/data')[1]['snapshot']['queries']), 30)
            self.configure(mode='strict')
            self.assertEqual(visitor.call('/api/data')[0], 403)
            with patch.dict('os.environ', {'CLASSROOM_CAMPUS_ACCESS':'0'}):
                self.assertEqual(visitor.call('/api/data')[0], 200)


if __name__ == '__main__':
    unittest.main()
