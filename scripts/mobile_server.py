"""Public read-only query API and authenticated, atomic mobile snapshot upload.

Run behind HTTPS nginx with one gunicorn worker and multiple threads.
The portal's cookies and passwords never enter this service.
"""
import hmac
import json
import os
import re
import threading
import sqlite3
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
from reservation_store import reservation_stamp, save_reservations, with_reservations
from snapshot_store import complete, coverage, latest_complete, save_snapshot
from personal_api import PersonalAPI
from feedback_api import FeedbackAPI
import exam_schedule

TZ = ZoneInfo('Asia/Shanghai')
MAX_BODY = 2 * 1024 * 1024


def clean_snapshot(snapshot):
    return {
        'schema_version': snapshot.get('schema_version', 1),
        'fetched_at': snapshot['fetched_at'], 'timezone': 'Asia/Shanghai',
        'source': 'https://portal.pku.edu.cn/publicQuery/#/freeClassroom',
        'transport': 'browser-upload', 'errors': [],
        'periods': [{k: p[k] for k in ('period', 'start', 'end')} for p in snapshot['periods']],
        'queries': [
            {'date': q['date'], 'day': ('今天', '明天', '后天')[(datetime.fromisoformat(q['date']).date() - datetime.fromisoformat(snapshot['fetched_at']).date()).days],
             'building': q['building'],
             'rows': [{k: row[k] for k in ('room', 'cap', *[f'c{i}' for i in range(1, 13)])} for row in q['rows']]}
            for q in snapshot['queries']
        ],
    }


class MobileAPI:
    def __init__(self, root, data_dir, token, now=None, personal=None):
        if len(token) < 32:
            raise ValueError('Upload token must contain at least 32 characters')
        self.root, self.data_dir, self.token = Path(root), Path(data_dir), token
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.now = now or (lambda: datetime.now(TZ))
        self.lock = threading.RLock()
        self.personal = personal

    def status(self, snapshot=None):
        if snapshot is None:
            try:
                snapshot = latest_complete(self.data_dir)
            except ValueError:
                snapshot = {}
        return {'status': 'ready' if snapshot else 'waiting', 'mode': 'mobile',
                'schema_versions': [1, 2],
                'reservation_fetched_at': reservation_stamp(self.root, self.data_dir),
                **(coverage(snapshot) if snapshot else {}),
                'fetched_at': snapshot.get('fetched_at'), 'message': ''}

    def __call__(self, environ, start_response):
        if self.personal and self.personal.handles(environ.get('PATH_INFO', '')):
            return self.personal(environ, start_response)
        origin = environ.get('HTTP_ORIGIN', '')
        headers = [('Content-Type', 'application/json; charset=utf-8'), ('Cache-Control', 'no-store')]
        if re.fullmatch(r'(?:moz-extension://[a-f0-9-]+|chrome-extension://[a-p]{32})', origin):
            headers += [('Access-Control-Allow-Origin', origin), ('Vary', 'Origin')]
        def reply(code, body):
            text = json.dumps(body, ensure_ascii=False).encode()
            reasons = {200:'OK', 204:'No Content', 400:'Bad Request', 401:'Unauthorized',
                       404:'Not Found', 405:'Method Not Allowed', 409:'Conflict',
                       413:'Content Too Large', 503:'Service Unavailable'}
            start_response(f'{code} {reasons[code]}', headers + [('Content-Length', str(len(text)))])
            return [text]
        path, method = environ.get('PATH_INFO'), environ.get('REQUEST_METHOD')
        if path == '/api/mobile/upload':
            if method == 'OPTIONS' and re.fullmatch(r'(?:moz-extension://[a-f0-9-]+|chrome-extension://[a-p]{32})', origin):
                headers += [('Access-Control-Allow-Methods', 'POST'), ('Access-Control-Allow-Headers', 'Authorization, Content-Type')]
                start_response('204 No Content', headers)
                return [b'']
            if method != 'POST':
                return reply(405, {'error':'请使用 Via 同步脚本或 Chrome 采集扩展上传课表'})
            supplied = environ.get('HTTP_AUTHORIZATION', '').encode()
            if not hmac.compare_digest(supplied, ('Bearer ' + self.token).encode()):
                return reply(401, {'error':'同步密钥无效，请检查扩展设置'})
            try:
                length = int(environ.get('CONTENT_LENGTH') or 0)
                if length <= 0 or length > MAX_BODY:
                    return reply(413, {'error':'课表数据大小无效'})
                snapshot = json.loads(environ['wsgi.input'].read(length))
                if isinstance(snapshot, dict) and snapshot.get('kind') == 'reservations':
                    try:
                        with self.lock:
                            accepted = save_reservations(self.root, self.data_dir, snapshot, self.now())
                    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
                        return reply(400, {'error':'预约时段不完整或采集时间无效，已保留原数据'})
                    except OSError:
                        return reply(503, {'error':'预约数据写入失败，已保留原数据'})
                    if not accepted:
                        return reply(409, {'error':'已有更新的预约数据','already_newer':True})
                    return reply(200, {'ok':True, 'fetched_at':snapshot['fetched_at']})
                if not complete(snapshot):
                    return reply(400, {'error':'所含日期未覆盖全部教学楼，或课表格式无效；已保留原数据'})
                now = self.now()
                fetched = datetime.fromisoformat(snapshot['fetched_at'])
                if (fetched.tzinfo is None or snapshot.get('timezone') != 'Asia/Shanghai'
                    or fetched.astimezone(TZ).date() != now.date()
                    or fetched.date() != now.date() or not -60 <= (now - fetched).total_seconds() <= 600):
                    return reply(400, {'error':'课表时间无效或已跨天，请重新采集'})
                clean = clean_snapshot(snapshot)
                with self.lock:
                    try:
                        previous = latest_complete(self.data_dir)
                    except ValueError:
                        previous = None
                    if previous and fetched <= datetime.fromisoformat(previous['fetched_at']):
                        return reply(409, {'error':'服务器已有同一时间或更新的课表','already_newer':True})
                    folder = self.data_dir / now.strftime('%Y-%m-%d_%H%M%S_%f')
                    folder.mkdir()
                    save_snapshot(folder, clean)
                return reply(200, {'ok':True, 'fetched_at':clean['fetched_at'], **coverage(clean)})
            except (ValueError, TypeError, KeyError, OverflowError):
                return reply(400, {'error':'课表格式无效，已保留原数据'})
        if method != 'GET':
            return reply(405, {'error':'请使用手机 Via 同步脚本，或已开启服务器上传的 Chrome 采集扩展同步课表'})
        supplement = environ.get('pku.exam_supplement', (0, ()))
        if path == '/api/collector/status':
            return reply(200, {**self.status(), 'exam_version': exam_schedule.version(supplement)})
        if path == '/api/data':
            try:
                snapshot = latest_complete(self.data_dir)
            except ValueError:
                return reply(503, {'error':'尚未上传课表，请先使用 Via 同步脚本或 Chrome 采集扩展同步'})
            combined = exam_schedule.with_exams(with_reservations(snapshot, self.root, self.data_dir), supplement)
            return reply(200, {'snapshot':combined, 'config':json.loads((self.root/'config/opening_hours.json').read_text()),
                               'research':json.loads((self.root/'config/research.json').read_text()),
                               'collector':{**self.status(snapshot), 'exam_version': exam_schedule.version(supplement)}, 'sync_mode':'mobile'})
        return reply(404, {'error':'接口不存在'})


_app = None
_personal = None
_campus = None
_feedback = None
_app_lock = threading.Lock()

def _unrestricted_application(environ, start_response):
    global _app, _personal
    # A personal-database outage must not take down the public classroom query.
    if PersonalAPI.handles(environ.get('PATH_INFO', '')):
        try:
            if _personal is None:
                with _app_lock:
                    if _personal is None:
                        _personal = PersonalAPI(os.environ.get('CLASSROOM_PERSONAL_DB', '/var/lib/pku-classrooms/personal.sqlite3'),
                                                os.environ.get('CLASSROOM_ORIGIN', 'https://39.96.206.228'),
                                                image_import=os.environ.get('CLASSROOM_COURSE_IMPORT') == '1')
            return _personal(environ, start_response)
        except (OSError, sqlite3.Error):
            body = json.dumps({'error': '个人课表暂时不可用，请稍后重试'}, ensure_ascii=False).encode()
            start_response('503 Service Unavailable', [('Content-Type', 'application/json; charset=utf-8'),
                                                       ('Cache-Control', 'no-store'), ('Content-Length', str(len(body)))])
            return [body]
    if _app is None:
        with _app_lock:
            if _app is None:
                root = Path(os.environ.get('CLASSROOM_ROOT', Path(__file__).resolve().parents[1]))
                token = Path(os.environ['CLASSROOM_UPLOAD_TOKEN_FILE']).read_text().strip()
                _app = MobileAPI(root, os.environ['CLASSROOM_DATA_DIR'], token)
    return _app(environ, start_response)


def application(environ, start_response):
    global _personal, _campus, _feedback
    # Feedback remains available to visitors, including people reporting access trouble.
    if FeedbackAPI.handles(environ.get('PATH_INFO', '')):
        try:
            if _feedback is None:
                with _app_lock:
                    if _feedback is None:
                        if _personal is None:
                            _personal = PersonalAPI(os.environ.get('CLASSROOM_PERSONAL_DB', '/var/lib/pku-classrooms/personal.sqlite3'),
                                os.environ.get('CLASSROOM_ORIGIN', 'https://39.96.206.228'),
                                image_import=os.environ.get('CLASSROOM_COURSE_IMPORT') == '1')
                        _feedback = FeedbackAPI(_personal)
            return _feedback(environ, start_response)
        except (OSError, sqlite3.Error):
            body = json.dumps({'error': '反馈暂时不可用，请通过微信 w15016451147 联系开发者'}, ensure_ascii=False).encode()
            start_response('503 Service Unavailable', [('Content-Type', 'application/json; charset=utf-8'),
                ('Cache-Control', 'no-store'), ('Content-Length', str(len(body)))])
            return [body]
    if os.environ.get('CLASSROOM_CAMPUS_ACCESS') != '1':
        return _unrestricted_application(environ, start_response)
    # Upload retains its existing independent credential and does not rely on a browser grant.
    if environ.get('PATH_INFO') == '/api/mobile/upload':
        return _unrestricted_application(environ, start_response)
    try:
        if _campus is None:
            with _app_lock:
                if _campus is None:
                    from campus_access import CampusAccess
                    if _personal is None:
                        _personal = PersonalAPI(os.environ.get('CLASSROOM_PERSONAL_DB', '/var/lib/pku-classrooms/personal.sqlite3'),
                            os.environ.get('CLASSROOM_ORIGIN', 'https://39.96.206.228'),
                            image_import=os.environ.get('CLASSROOM_COURSE_IMPORT') == '1')
                    _campus = CampusAccess(_unrestricted_application, _personal)
        return _campus(environ, start_response)
    except (OSError, sqlite3.Error):
        body = json.dumps({'error': '访问验证暂时不可用，请稍后重试', 'code': 'campus_access_unavailable'}, ensure_ascii=False).encode()
        start_response('503 Service Unavailable', [('Content-Type', 'application/json; charset=utf-8'),
            ('Cache-Control', 'no-store'), ('Content-Length', str(len(body)))])
        return [body]
