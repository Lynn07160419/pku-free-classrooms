import base64
import io
import json
import sqlite3
import tempfile
import unittest
from http.cookies import SimpleCookie
from pathlib import Path
from unittest.mock import patch

from backup_personal import backup
from feedback_api import FeedbackAPI, MAX_FILE, MAX_BODY
from personal_api import PersonalAPI


class Client:
    def __init__(self, app):
        self.app, self.cookie, self.csrf = app, '', ''

    def call(self, path, body=None, method=None, headers=None):
        raw = json.dumps(body, ensure_ascii=False).encode() if body is not None else b''
        path, _, query = path.partition('?')
        env = {'PATH_INFO':path, 'QUERY_STRING':query, 'REQUEST_METHOD':method or ('POST' if body is not None else 'GET'),
               'HTTP_HOST':'127.0.0.1:8908', 'HTTP_ORIGIN':'http://127.0.0.1:8908', 'REMOTE_ADDR':'127.0.0.1',
               'CONTENT_TYPE':'application/json', 'CONTENT_LENGTH':str(len(raw)), 'wsgi.input':io.BytesIO(raw),
               'HTTP_COOKIE':self.cookie, 'HTTP_X_CSRF_TOKEN':self.csrf}
        env.update(headers or {})
        response = {}
        def start(status, pairs):
            response['status'] = int(status.split()[0]);response['headers'] = dict(pairs)
            for key,value in pairs:
                if key == 'Set-Cookie':
                    parsed = SimpleCookie(value);self.cookie = '; '.join(f'{name}={part.value}' for name,part in parsed.items())
        payload = b''.join(self.app(env, start))
        result = payload if response['headers'].get('Content-Type') == 'application/octet-stream' else json.loads(payload)
        if isinstance(result, dict) and 'csrf' in result:self.csrf=result['csrf']
        return response['status'], result, response['headers']


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.personal=PersonalAPI(self.root/'personal.sqlite3','http://127.0.0.1:8908',secure=False)
        self.personal.admin_user_id_file=self.root/'admin-id';self.personal.admin_user_id_file.write_text('admin-id')
        self.app=FeedbackAPI(self.personal);self.visitor=Client(self.app);self.visitor.call('/api/feedback/session')
        self.admin=Client(self.app);self.admin.call('/api/feedback/session')
        with self.personal.db() as db:
            db.execute('INSERT INTO users VALUES(?,?,?,?,?,?,?)',('admin-id','admin','unused','','{}',1,0))
            _,session=self.personal.session({'HTTP_COOKIE':self.admin.cookie},db)
            db.execute('UPDATE sessions SET user_id=? WHERE token=?',('admin-id',session['token']))

    def data(self, **changes):
        return {'request_id':'1'*32,'message':'手机端的日期选择想改进一下','contact':'测试微信','page':'/my/','files':[],**changes}

    def attachment(self,name='截图.png',content=b'private image sample'):
        return {'name':name,'data':base64.b64encode(content).decode()}

    def test_visitor_can_submit_without_account_and_only_admin_reads(self):
        status,result,_=self.visitor.call('/api/feedback',self.data())
        self.assertEqual(status,200);self.assertTrue(result['ok'])
        self.assertEqual(self.visitor.call('/api/feedback/admin')[0],403)
        status,result,_=self.admin.call('/api/feedback/admin');self.assertEqual(status,200)
        self.assertEqual(result['unhandled'],1);self.assertEqual(result['items'][0]['username'],'')
        self.assertEqual(result['items'][0]['message'],self.data()['message'])
        self.assertNotIn('session_hash',result['items'][0]);self.assertNotIn('ip_hash',result['items'][0])
        with self.personal.db() as db:
            db.execute('INSERT INTO users VALUES(?,?,?,?,?,?,?)',('regular-id','regular','unused','','{}',1,0))
            _,session=self.personal.session({'HTTP_COOKIE':self.visitor.cookie},db)
            db.execute('UPDATE sessions SET user_id=? WHERE token=?',('regular-id',session['token']))
        self.assertEqual(self.visitor.call('/api/feedback/admin')[0],403)
        self.assertEqual(self.visitor.call('/api/feedback/admin/'+str(result['items'][0]['id']),{'handled':True},'PATCH')[0],403)

    def test_pagination_does_not_skip_feedback(self):
        for n in range(33):self.app.save(self.data(request_id=f'{n:032x}'), 'test-session', 'test-ip', '')
        first=self.admin.call('/api/feedback/admin')[1]
        second=self.admin.call('/api/feedback/admin?before='+str(first['next']))[1]
        self.assertEqual(len(first['items']),30);self.assertEqual(len(second['items']),3)
        self.assertEqual({item['id'] for item in first['items']+second['items']},set(range(1,34)))
        self.assertIsNone(second['next'])
        self.assertEqual(self.admin.call('/api/feedback/admin?before=99999999999999999999')[0],400)

    def test_binary_files_round_trip_private_download_and_backup(self):
        contents=[b'\x89PNG\r\n\x1a\nexample','课程,地点\n'.encode()]
        files=[self.attachment(name,content) for name,content in zip(['截图.png','课表.csv'],contents)]
        self.assertEqual(self.visitor.call('/api/feedback',self.data(message='',files=files))[0],200)
        item=self.admin.call('/api/feedback/admin')[1]['items'][0]
        for file,content in zip(item['files'],contents):
            route='/api/feedback/admin/files/'+file['id']
            self.assertEqual(self.visitor.call(route)[0],403)
            status,result,headers=self.admin.call(route)
            self.assertEqual(status,200);self.assertEqual(result,content)
            self.assertTrue(headers['Content-Disposition'].startswith('attachment;'))
            self.assertIn('sandbox',headers['Content-Security-Policy'])
        target=backup(self.app.database,self.root/'backups',prefix='feedback')
        with sqlite3.connect(target) as db:self.assertEqual(db.execute('SELECT count(*) FROM feedback_files').fetchone()[0],2)

    def test_origin_csrf_and_expired_session_are_enforced(self):
        self.assertEqual(self.visitor.call('/api/feedback',self.data(),headers={'HTTP_X_CSRF_TOKEN':''})[0],403)
        self.assertEqual(self.visitor.call('/api/feedback',self.data(),headers={'HTTP_ORIGIN':'https://example.org'})[0],403)
        self.assertEqual(self.visitor.call('/api/feedback',self.data(),headers={'HTTP_COOKIE':''})[0],401)
        self.assertEqual(self.admin.call('/api/feedback/admin',headers={'HTTP_SEC_FETCH_SITE':'cross-site'})[0],403)
        with self.personal.db() as db:db.execute('UPDATE sessions SET expires=0')
        self.assertEqual(self.admin.call('/api/feedback/admin')[0],401)

    def test_validation_is_atomic_and_large_uploads_are_bounded(self):
        for body in [self.data(message='',files=[]),self.data(message='字'*5001),self.data(files=[self.attachment()]*4),
                     self.data(files=[self.attachment(),{'name':'broken.txt','data':'not base64!'}])]:
            self.assertEqual(self.visitor.call('/api/feedback',body)[0],400)
        self.assertEqual(self.visitor.call('/api/feedback',self.data(),headers={'CONTENT_LENGTH':str(MAX_BODY+1)})[0],413)
        self.assertEqual(self.visitor.call('/api/feedback',self.data(files=[self.attachment(content=b'x'*(MAX_FILE+1))]))[0],413)
        self.assertEqual(self.admin.call('/api/feedback/admin')[1]['items'],[])

    def test_repeat_submission_is_idempotent_and_handled_is_reversible(self):
        first=self.visitor.call('/api/feedback',self.data())[1]
        self.assertEqual(first,self.visitor.call('/api/feedback',self.data())[1])
        self.assertEqual(len(self.admin.call('/api/feedback/admin')[1]['items']),1)
        for handled in (True,False):
            self.assertEqual(self.admin.call('/api/feedback/admin/'+str(first['id']),{'handled':handled},'PATCH')[0],200)
            self.assertEqual(self.admin.call('/api/feedback/admin')[1]['unhandled'],0 if handled else 1)

    def test_rate_and_storage_limits_preserve_existing_feedback(self):
        for n in range(12):self.assertEqual(self.visitor.call('/api/feedback',self.data(request_id=f'{n:032x}'))[0],200)
        self.assertEqual(self.visitor.call('/api/feedback',self.data(request_id='f'*32))[0],429)
        fresh=Client(self.app);fresh.call('/api/feedback/session')
        with patch('feedback_api.MAX_STORED',1):
            self.assertEqual(fresh.call('/api/feedback',self.data(files=[self.attachment()]))[0],503)
        self.assertEqual(len(self.admin.call('/api/feedback/admin')[1]['items']),12)


if __name__=='__main__':unittest.main()
