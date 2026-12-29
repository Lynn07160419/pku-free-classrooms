"""Local-only classroom site and authenticated Chrome collector bridge."""
import argparse
import json
import re
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from collector import Collector
from reservation_store import reservation_stamp, with_reservations
from snapshot_store import latest_complete
from feedback_api import FeedbackAPI
from exam_schedule import with_exams

ROOT = Path(__file__).resolve().parents[1]
COLLECTOR = None
PERSONAL = {}
FEEDBACK = {}
MAX_BODY = 2 * 1024 * 1024

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / 'site' / 'dist'), **kwargs)

    def local_host(self):
        return self.headers.get('Host') in (f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}')

    def end_headers(self):
        asset_path = urlsplit(self.path).path
        self.send_header('Cache-Control', 'public, max-age=86400' if asset_path.startswith('/ocr-assets/') and not asset_path.endswith('/worker.mjs') else 'no-store')
        origin = self.headers.get('Origin', '')
        if not urlsplit(self.path).path.startswith(('/api/auth/', '/api/me', '/api/feedback')) and re.fullmatch(r'chrome-extension://[a-p]{32}', origin):
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        super().end_headers()

    def do_OPTIONS(self):
        if not self.local_host() or not re.fullmatch(r'chrome-extension://[a-p]{32}', self.headers.get('Origin', '')):
            self.send_error(403)
            return
        self.send_response(204)
        self.send_header('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        self.end_headers()

    def do_GET(self):
        if not self.local_host():
            self.send_error(403)
            return
        path = urlsplit(self.path).path
        if path.startswith('/ocr-assets/'):
            name = path.removeprefix('/ocr-assets/')
            if not re.fullmatch(r'[A-Za-z0-9_.-]+', name):
                self.send_error(404)
                return
            asset = ROOT / '.runtime/browser-ocr/assets' / name
            if not asset.is_file():
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/wasm' if name.endswith('.wasm') else 'text/javascript' if name.endswith(('.js', '.mjs')) else 'application/octet-stream')
            self.send_header('Content-Length', str(asset.stat().st_size))
            self.end_headers()
            with asset.open('rb') as stream:
                self.copyfile(stream, self.wfile)
            return
        if self.personal_request(path):
            return
        if path == '/api/collector/status':
            self.reply(200, {**COLLECTOR.status(), 'reservation_fetched_at': reservation_stamp(ROOT, ROOT/'data')})
        elif path == '/api/data':
            try:
                payload = {'snapshot': with_exams(with_reservations(latest_complete(ROOT / 'data'), ROOT, ROOT / 'data')),
                           'config': json.loads((ROOT / 'config/opening_hours.json').read_text()),
                           'collector': COLLECTOR.status()}
                research = ROOT / 'config/research.json'
                payload['research'] = json.loads(research.read_text()) if research.exists() else []
                self.reply(200, payload)
            except Exception as exc:
                self.reply(503, {'error': str(exc)})
        else:
            super().do_GET()

    def do_POST(self):
        if not self.local_host():
            self.send_error(403)
            return
        path = urlsplit(self.path).path
        if self.personal_request(path):
            return
        if path == '/api/refresh':
            if self.headers.get('Origin') != f'http://{self.headers.get("Host")}':
                self.reply(403, {'error': '请求来源无效'})
                return
            self.reply(*COLLECTOR.request())
            return
        if path not in ('/api/collector/claim', '/api/collector/result', '/api/collector/request', '/api/collector/progress'):
            self.send_error(404)
            return
        if not COLLECTOR.authorized(self.headers.get('Authorization')):
            self.reply(403, {'error': '本地采集连接未授权'})
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length <= 0 or length > MAX_BODY:
                raise ValueError('数据长度无效')
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError('数据格式无效')
            if path.endswith('/claim'):
                self.reply(200, COLLECTOR.wait_claim() if body.get('wait') is True else COLLECTOR.claim())
            elif path.endswith('/request'):
                self.reply(*COLLECTOR.request())
            elif path.endswith('/progress'):
                self.reply(200, COLLECTOR.progress(body.get('job_id'), body.get('completed')))
            else:
                self.reply(200, COLLECTOR.finish(body.get('job_id'), body.get('snapshot'), body.get('error')))
        except (ValueError, TypeError, KeyError) as exc:
            self.reply(400, {'error': str(exc)})

    def personal_request(self, path):
        if not (path == '/api/me' or path.startswith(('/api/me/', '/api/auth/')) or FeedbackAPI.handles(path)):
            return False
        api = PERSONAL.get(self.headers.get('Host'))
        if not api:
            self.reply(503, {'error': '个人课表服务尚未启动'})
            return True
        if FeedbackAPI.handles(path):
            host = self.headers.get('Host')
            if host not in FEEDBACK:
                FEEDBACK[host] = FeedbackAPI(api)
            api = FEEDBACK[host]
        env = {'PATH_INFO': path, 'QUERY_STRING': urlsplit(self.path).query, 'REQUEST_METHOD': self.command,
               'CONTENT_LENGTH': self.headers.get('Content-Length', '0'), 'wsgi.input': self.rfile,
               'REMOTE_ADDR': self.client_address[0]}
        env.update({'HTTP_' + k.upper().replace('-', '_'): v for k, v in self.headers.items()})
        def start_response(status, headers):
            self.send_response(int(status.split()[0]))
            for key, value in headers:
                self.send_header(key, value)
            self.end_headers()
        for data in api(env, start_response):
            self.wfile.write(data)
        return True

    def do_PATCH(self):
        if not self.local_host():
            self.send_error(403)
        elif not self.personal_request(urlsplit(self.path).path):
            self.send_error(404)

    do_DELETE = do_PATCH

    def reply(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8791)
    args = parser.parse_args()
    from personal_api import PersonalAPI
    for host in (f'127.0.0.1:{args.port}', f'localhost:{args.port}'):
        PERSONAL[host] = PersonalAPI(os.environ.get('CLASSROOM_PERSONAL_DB', ROOT / '.runtime/personal-dev.sqlite3'),
                                     f'http://{host}', secure=False,
                                     image_import=(ROOT / '.runtime/browser-ocr/assets/manifest.json').exists())
    COLLECTOR = Collector(ROOT)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print(f'Local preview: http://127.0.0.1:{args.port}', flush=True)
    server.serve_forever()
