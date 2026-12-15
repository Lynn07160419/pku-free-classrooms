"""Private feedback inbox; visitors use an anonymous session, readers must be admins."""
import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import shutil
import sqlite3
import threading
import unicodedata
from contextlib import contextmanager
from http import HTTPStatus
from urllib.parse import parse_qs, quote

from personal_api import APIError, digest

MAX_FILE = 5 * 1024 * 1024
MAX_TOTAL = 10 * 1024 * 1024
MAX_BODY = 15 * 1024 * 1024
MAX_STORED = 512 * 1024 * 1024
UPLOAD_SLOT = threading.BoundedSemaphore(1)


def field(value, maximum, label, multiline=False):
    if not isinstance(value, str) or len(value) > maximum:
        raise APIError(400, f'{label}最多 {maximum} 个字')
    value = value.strip()
    if any(unicodedata.category(c) in ('Cc', 'Cs') and not (multiline and c in '\n\r\t') for c in value):
        raise APIError(400, f'{label}含有无效字符')
    return value


class FeedbackAPI:
    def __init__(self, personal):
        self.personal = personal
        self.database = personal.database.with_name('feedback.sqlite3')
        self.database.touch(mode=0o600, exist_ok=True)
        os.chmod(self.database, 0o600)
        with self.db() as db:
            db.executescript('''
              PRAGMA journal_mode=WAL;
              CREATE TABLE IF NOT EXISTS feedback (
                id INTEGER PRIMARY KEY AUTOINCREMENT, created REAL NOT NULL,
                session_hash TEXT NOT NULL, request_id TEXT NOT NULL,
                ip_hash TEXT NOT NULL, username TEXT NOT NULL,
                message TEXT NOT NULL, contact TEXT NOT NULL, page TEXT NOT NULL,
                handled INTEGER NOT NULL DEFAULT 0, total_bytes INTEGER NOT NULL,
                UNIQUE(session_hash, request_id));
              CREATE INDEX IF NOT EXISTS feedback_created ON feedback(created);
              CREATE TABLE IF NOT EXISTS feedback_files (
                id TEXT PRIMARY KEY, feedback_id INTEGER NOT NULL REFERENCES feedback(id),
                name TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL);
              CREATE INDEX IF NOT EXISTS feedback_file_owner ON feedback_files(feedback_id);
            ''')
        os.chmod(self.database, 0o600)

    @staticmethod
    def handles(path):
        return path == '/api/feedback' or path.startswith('/api/feedback/')

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.database, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        try:
            with db:
                yield db
        finally:
            db.close()

    def __call__(self, env, start_response):
        headers = [('Cache-Control', 'no-store'), ('X-Content-Type-Options', 'nosniff')]
        status = 200
        try:
            result = self.request(env, headers)
        except APIError as error:
            status, result = error.status, {'error': error.message}
            if getattr(error, 'retry_after', None) is not None:
                headers.append(('Retry-After', str(error.retry_after)))
        except (ValueError, UnicodeError, TypeError, binascii.Error):
            status, result = 400, {'error': '反馈或附件格式无效，请重新添加附件后重试'}
        except (OSError, sqlite3.Error):
            status, result = 503, {'error': '暂时无法保存反馈，内容已保留，请稍后重试；也可以通过微信联系开发者'}
        if isinstance(result, bytes):
            payload = result
        else:
            payload = json.dumps(result, ensure_ascii=False).encode()
            headers.append(('Content-Type', 'application/json; charset=utf-8'))
        start_response(f'{status} {HTTPStatus(status).phrase}', headers + [('Content-Length', str(len(payload)))])
        return [payload]

    def request(self, env, headers):
        p = self.personal
        path, method = env.get('PATH_INFO', ''), env.get('REQUEST_METHOD', '')
        if env.get('HTTP_HOST') != p.host or env.get('HTTP_SEC_FETCH_SITE') == 'cross-site':
            raise APIError(403, '请从本站页面操作')
        origin = env.get('HTTP_ORIGIN')
        if (origin and origin != p.origin) or (method != 'GET' and origin != p.origin):
            raise APIError(403, '请求来源无效，请刷新页面后重试')
        if path == '/api/feedback/session' and method == 'GET':
            session = p.request({**env, 'PATH_INFO': '/api/auth/session'}, headers)
            return {'csrf': session['csrf']}
        with p.db() as db:
            token, session = p.session(env, db)
            if not session:
                raise APIError(401, '页面已过期，请重试发送')
            account = db.execute('SELECT username FROM users WHERE id=?', (session['user_id'],)).fetchone()
        if method != 'GET' and not hmac.compare_digest(env.get('HTTP_X_CSRF_TOKEN', ''), digest('csrf:' + token)):
            raise APIError(403, '页面状态已更新，请重试发送')
        if path.startswith('/api/feedback/admin'):
            if not p.is_admin(session['user_id']):
                raise APIError(403, '只有管理员可以查看反馈')
            return self.admin(path, method, env, headers)
        if path != '/api/feedback' or method != 'POST':
            raise APIError(404, '反馈接口不存在')
        if not UPLOAD_SLOT.acquire(blocking=False):
            headers.append(('Retry-After', '3'))
            raise APIError(503, '其他反馈正在上传，请稍后重试')
        try:
            p.limit([(f'feedback-browser:{digest(token)}', 12, 3600),
                     (f'feedback-ip:{digest(p.client_ip(env))}', 240, 3600)])
            body = self.body(env, MAX_BODY)
            return self.save(body, digest(token), digest(p.client_ip(env)), account['username'] if account else '')
        finally:
            UPLOAD_SLOT.release()

    @staticmethod
    def body(env, limit):
        length = int(env.get('CONTENT_LENGTH') or 0)
        if not 0 < length <= limit:
            raise APIError(413, '附件总计不能超过 10 MB，每个文件不能超过 5 MB')
        if env.get('CONTENT_TYPE', env.get('HTTP_CONTENT_TYPE', '')).split(';')[0] != 'application/json':
            raise APIError(415, '请求格式无效')
        raw = env['wsgi.input'].read(length)
        if len(raw) != length:
            raise APIError(400, '上传没有完成，请重试')
        result = json.loads(raw)
        if not isinstance(result, dict):
            raise APIError(400, '反馈格式无效')
        return result

    def save(self, body, session_hash, ip_hash, username):
        request_id = body.get('request_id', '')
        if not isinstance(request_id, str) or not re.fullmatch(r'[a-f0-9]{32}', request_id):
            raise APIError(400, '反馈标识无效，请重新打开反馈')
        message = field(body.get('message', ''), 5000, '反馈内容', True)
        contact = field(body.get('contact', ''), 200, '联系方式')
        page = body.get('page', '')
        if page not in ('/', '/?mode=range', '/my/', '/admin/'):
            page = ''
        files = body.get('files', [])
        if not isinstance(files, list) or len(files) > 3:
            raise APIError(400, '一次最多添加 3 个附件')
        if not message and not files:
            raise APIError(400, '写点内容或添加一个附件，再发送吧')
        decoded, total = [], 0
        for item in files:
            if not isinstance(item, dict):
                raise APIError(400, '附件格式无效')
            name = field(item.get('name'), 180, '文件名')
            if not name or '/' in name or '\\' in name:
                raise APIError(400, '请使用有效的附件文件名')
            encoded = item.get('data')
            if not isinstance(encoded, str) or len(encoded) > 4 * ((MAX_FILE + 2) // 3):
                raise APIError(413, '每个文件不能超过 5 MB')
            content = base64.b64decode(encoded, validate=True)
            total += len(content)
            if len(content) > MAX_FILE or total > MAX_TOTAL:
                raise APIError(413, '附件总计不能超过 10 MB，每个文件不能超过 5 MB')
            decoded.append((name, content))
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            old = db.execute('SELECT id FROM feedback WHERE session_hash=? AND request_id=?', (session_hash, request_id)).fetchone()
            if old:
                return {'ok': True, 'id': old['id']}
            usage = db.execute('SELECT count(*), coalesce(sum(total_bytes),0) FROM feedback').fetchone()
            if usage[0] >= 10000 or usage[1] + total > MAX_STORED or shutil.disk_usage(self.database.parent).free < 256 * 1024 * 1024:
                raise APIError(503, '反馈暂时无法保存，请通过微信 w15016451147 联系开发者')
            cursor = db.execute('''INSERT INTO feedback
                (created,session_hash,request_id,ip_hash,username,message,contact,page,total_bytes)
                VALUES(?,?,?,?,?,?,?,?,?)''',
                (self.personal.now(), session_hash, request_id, ip_hash, username, message, contact, page, total))
            feedback_id = cursor.lastrowid
            for index, (name, content) in enumerate(decoded):
                file_id = hashlib.sha256(f'{feedback_id}:{index}:{request_id}'.encode()).hexdigest()[:32]
                db.execute('INSERT INTO feedback_files VALUES(?,?,?,?,?)', (file_id, feedback_id, name, len(content), content))
        return {'ok': True, 'id': feedback_id}

    def admin(self, path, method, env, headers):
        with self.db() as db:
            if path == '/api/feedback/admin' and method == 'GET':
                values = parse_qs(env.get('QUERY_STRING', ''))
                before = int(values.get('before', ['9223372036854775807'])[0])
                if not 0 < before <= 9223372036854775807:
                    raise APIError(400, '反馈分页参数无效')
                rows = db.execute('''SELECT id,created,username,message,contact,page,handled
                    FROM feedback WHERE id<? ORDER BY id DESC LIMIT 31''', (before,)).fetchall()
                items = []
                for row in rows[:30]:
                    item = dict(row)
                    item['files'] = [dict(file) for file in db.execute('SELECT id,name,size FROM feedback_files WHERE feedback_id=?', (row['id'],))]
                    items.append(item)
                return {'items': items, 'next': items[-1]['id'] if len(rows) > 30 else None,
                        'unhandled': db.execute('SELECT count(*) FROM feedback WHERE handled=0').fetchone()[0]}
            match = re.fullmatch(r'/api/feedback/admin/(\d+)', path)
            if match and method == 'PATCH':
                body = self.body(env, 1024)
                if not isinstance(body.get('handled'), bool):
                    raise APIError(400, '请选择有效的处理状态')
                changed = db.execute('UPDATE feedback SET handled=? WHERE id=?', (int(body['handled']), match[1]))
                if not changed.rowcount:
                    raise APIError(404, '这条反馈不存在')
                return {'ok': True, 'handled': body['handled']}
            match = re.fullmatch(r'/api/feedback/admin/files/([a-f0-9]{32})', path)
            if match and method == 'GET':
                row = db.execute('SELECT name,content FROM feedback_files WHERE id=?', (match[1],)).fetchone()
                if not row:
                    raise APIError(404, '附件不存在')
                headers.extend([('Content-Type', 'application/octet-stream'),
                                ('Content-Disposition', "attachment; filename=feedback-file; filename*=UTF-8''" + quote(row['name'], safe='')),
                                ('Content-Security-Policy', "sandbox; default-src 'none'"),
                                ('Cross-Origin-Resource-Policy', 'same-origin')])
                return bytes(row['content'])
        raise APIError(404, '反馈接口不存在')
