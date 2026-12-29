"""Loopback-only preview with synthetic classrooms/accounts and simulated network exits.

Never deploy this file. Production trusts only the real reverse-proxy source address.
"""
import argparse
import io
import json
import sys
import tempfile
from datetime import datetime, timedelta
from http.cookies import SimpleCookie
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import serve
from exam_schedule import with_exams
from campus_access import CampusAccess
from personal_api import PersonalAPI
from personal_calendar import BUILDINGS

parser = argparse.ArgumentParser()
parser.add_argument('--port', type=int, default=8898)
args = parser.parse_args()
fixture = json.loads((ROOT / 'tests/fixtures/2026-09-28_100728/snapshot.json').read_text())
now = datetime.now(ZoneInfo('Asia/Shanghai'))
fixture['fetched_at'] = now.isoformat()
fixture['queries'] = []
for offset in range(3):
    for building in BUILDINGS:
        rows = [{'room': str(n), 'cap': 40, **{f'c{i}': '' for i in range(1, 13)}} for n in [101, 102, 103]]
        rows[1]['c6'] = '占用'
        rows[2]['c5'] = '占用'
        fixture['queries'].append({'date': (now + timedelta(days=offset)).date().isoformat(), 'building': building, 'rows': rows})
status = {'status': 'ready', 'mode': 'mobile', 'fetched_at': fixture['fetched_at']}

class Handler(serve.Handler):
    def log_message(self, *args):
        pass

    def personal_request(self, path):
        if not path.startswith('/api/'):
            return False
        cookie = SimpleCookie(self.headers.get('Cookie', ''))
        network = cookie.get('campus_preview_network')
        ip = {'pku': '162.105.20.30', 'bjmu': '202.112.190.45'}.get(network.value if network else '', '203.0.113.25')
        env = {'PATH_INFO': path, 'QUERY_STRING': urlsplit(self.path).query,
               'REQUEST_METHOD': self.command, 'CONTENT_LENGTH': self.headers.get('Content-Length', '0'),
               'wsgi.input': self.rfile, 'REMOTE_ADDR': ip}
        env.update({'HTTP_' + k.upper().replace('-', '_'): v for k, v in self.headers.items()})
        def start_response(status, headers):
            self.send_response(int(status.split()[0]))
            for key, value in headers:
                self.send_header(key, value)
            self.end_headers()
        for chunk in access(env, start_response):
            self.wfile.write(chunk)
        return True

    def do_POST(self):
        if urlsplit(self.path).path != '/__preview__/network':
            return super().do_POST()
        if not self.local_host() or self.headers.get('Origin') != origin:
            return self.send_error(403)
        length = int(self.headers.get('Content-Length', 0))
        if not 0 < length < 100:
            return self.send_error(400)
        network = json.loads(self.rfile.read(length)).get('network')
        if network not in ['off', 'pku', 'bjmu']:
            return self.send_error(400)
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Set-Cookie', f'campus_preview_network={network}; Path=/; SameSite=Strict')
        self.end_headers()
        self.wfile.write(b'{}')

with tempfile.TemporaryDirectory(prefix='quna-campus-preview-') as tmp:
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    origin = f'http://127.0.0.1:{server.server_port}'
    personal = PersonalAPI(Path(tmp) / 'test.sqlite3', origin, secure=False)
    personal.admin_user_id_file = Path(tmp) / 'admin-id'
    def base(env, start):
        if personal.handles(env['PATH_INFO']):
            return personal(env, start)
        if env['PATH_INFO'] == '/api/data':
            payload = {'snapshot': with_exams(fixture, env.get('pku.exam_supplement', (0, ()))), 'config': json.loads((ROOT / 'config/opening_hours.json').read_text()),
                       'research': [], 'collector': status, 'sync_mode': 'mobile'}
        elif env['PATH_INFO'] == '/api/collector/status':
            payload = status
        else:
            start('404 Not Found', [('Content-Type', 'application/json')])
            return [b'{}']
        start('200 OK', [('Content-Type', 'application/json'), ('Cache-Control', 'no-store')])
        return [json.dumps(payload).encode()]
    access = CampusAccess(base, personal)
    cookies = {}
    csrf = ''
    def call(path, body=None):
        global csrf
        raw = json.dumps(body).encode() if body is not None else b''
        env = {'PATH_INFO': path, 'REQUEST_METHOD': 'POST' if body is not None else 'GET',
               'HTTP_HOST': urlsplit(origin).netloc, 'HTTP_ORIGIN': origin, 'REMOTE_ADDR': '203.0.113.25',
               'HTTP_COOKIE': '; '.join(f'{k}={v}' for k,v in cookies.items()), 'HTTP_X_CSRF_TOKEN': csrf,
               'CONTENT_LENGTH': str(len(raw)), 'wsgi.input': io.BytesIO(raw)}
        def start(status, headers):
            assert status.startswith('200'), status
            for key, value in headers:
                if key.lower() == 'set-cookie':
                    cookies.update({k:m.value for k,m in SimpleCookie(value).items()})
        result = json.loads(b''.join(access(env, start)))
        csrf = result.get('csrf', csrf)
        return result
    call('/api/auth/session')
    call('/api/auth/register', {'username': 'preview_admin', 'password': 'preview-campus-2026', 'question_id': 'hometown', 'answer': '北京'})
    with personal.db() as db:
        personal.admin_user_id_file.write_text(db.execute("SELECT id FROM users WHERE username='preview_admin'").fetchone()[0])
        row = db.execute('SELECT payload FROM campus_settings').fetchone()
        settings = json.loads(row[0])
        settings.update(transition_enabled=True,
                        transition_start=(now - timedelta(days=1)).strftime('%Y-%m-%dT%H:%M'),
                        transition_end=(now + timedelta(days=1)).strftime('%Y-%m-%dT%H:%M'))
        db.execute('UPDATE campus_settings SET payload=?', (json.dumps(settings),))
    print(json.dumps({'url': origin, 'admin': 'preview_admin', 'password': 'preview-campus-2026', 'data': 'synthetic only'}), flush=True)
    server.serve_forever()
