"""Import validation/authentication use a disposable database, never real accounts."""
import tempfile
import unittest
import os
from pathlib import Path
from unittest.mock import patch
import mobile_server
from personal_api import PersonalAPI
from test_personal import Client, course


class LocalClient(Client):
    def call(self, path, body=None, method=None, **extra):
        return super().call(path, body, method, **{'HTTP_HOST': '127.0.0.1:8888',
                           'HTTP_ORIGIN': 'http://127.0.0.1:8888', **extra})


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.api = PersonalAPI(Path(self.tmp.name) / 'test.db', 'http://127.0.0.1:8888',
                               secure=False, image_import=True)
        self.client = LocalClient(self.api)

    def tearDown(self):
        self.tmp.cleanup()

    def test_authenticated_atomic_idempotent_batch(self):
        path = '/api/me/import/courses'
        self.assertEqual(self.client.call(path, {'courses': [course()]})[0], 401)
        self.client.register('image_student')
        self.assertEqual(self.client.call(path, {'courses': [course()]}, HTTP_X_CSRF_TOKEN='wrong')[0], 403)
        self.assertEqual(self.client.call(path, {'courses': [course(), course(room='')]})[0], 400)
        self.assertEqual(self.client.call('/api/me/courses')[1]['courses'], [])
        payload = {'courses': [course(), course(), course(title='体育', building='邱德拔', room='')]}
        status, result = self.client.call(path, payload)
        self.assertEqual(status, 200); self.assertEqual((result['imported'], result['skipped']), (2, 1))
        self.assertEqual(self.client.call(path, payload)[1]['imported'], 0)
        self.assertEqual(len(self.client.call('/api/me/courses')[1]['courses']), 2)
        other = LocalClient(self.api); other.register('another_student')
        self.assertEqual(other.call(path, {'courses': [course()]})[1]['imported'], 1)
        self.assertEqual(len(self.client.call('/api/me/courses')[1]['courses']), 2)

    def test_import_requires_explicit_enablement_and_has_no_image_upload_api(self):
        for origin, secure in [('https://test.local', True), ('http://127.0.0.1:8888', False)]:
            api = PersonalAPI(Path(self.tmp.name) / 'off.db', origin, secure=secure)
            self.assertFalse(api.image_import)
        self.client.register('no_image_upload')
        self.assertEqual(self.client.call('/api/me/import/recognize', {'image': 'x'})[0], 404)
        self.assertEqual(self.client.call('/api/me/import/courses', {'courses': []})[0], 400)
        self.assertEqual(self.client.call('/api/me/import/courses', {'courses': [course()] * 81})[0], 400)

    def test_https_import_preserves_session_origin_csrf_and_user_isolation(self):
        api = PersonalAPI(Path(self.tmp.name) / 'secure.db', 'https://test.local', image_import=True)
        client = Client(api)
        path = '/api/me/import/courses'
        self.assertIn('Secure', client.headers['Set-Cookie'])
        self.assertEqual(client.call(path, {'courses': [course()]})[0], 401)
        self.assertEqual(client.register('secure_import')[0], 200)
        self.assertTrue(client.call('/api/me')[1]['features']['course_image_import'])
        self.assertEqual(client.call(path, {'courses': [course()]}, HTTP_X_CSRF_TOKEN='wrong')[0], 403)
        self.assertEqual(client.call(path, {'courses': [course()]}, HTTP_ORIGIN='https://other.test')[0], 403)
        self.assertEqual(client.call(path, {'courses': [course()]}, HTTP_SEC_FETCH_SITE='cross-site')[0], 403)
        self.assertEqual(client.call(path, {'courses': [course()]})[1]['imported'], 1)
        other = Client(api)
        self.assertEqual(other.register('secure_other')[0], 200)
        self.assertEqual(other.call('/api/me/courses')[1]['courses'], [])

    def test_wsgi_feature_flag_is_explicit(self):
        for flag in ['0', '1']:
            with patch.dict(os.environ, {'CLASSROOM_PERSONAL_DB': str(Path(self.tmp.name) / f'wsgi-{flag}.db'),
                                        'CLASSROOM_ORIGIN': 'https://test.local', 'CLASSROOM_COURSE_IMPORT': flag}), \
                 patch.object(mobile_server, '_personal', None):
                client = Client(mobile_server.application)
                profile = client.call('/api/auth/session')[1]
                self.assertEqual(bool(profile.get('features', {}).get('course_image_import')), flag == '1')


if __name__ == '__main__':
    unittest.main()
