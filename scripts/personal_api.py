"""Same-origin personal timetable API, shared by production WSGI and local preview."""
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
import ipaddress
from contextlib import contextmanager
from http.cookies import SimpleCookie, CookieError
from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError, InvalidHashError
from personal_calendar import (Invalid, validate_course, day, preview, is_occurrence,
                               expand, mark_conflicts, remaining_count, BUILDINGS, text)

DEFAULT_PREFERENCES = {'proximity': 'balanced'}
PASSWORDS = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1)
MAX_BODY = 32768
SESSION_DAYS = 30


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


class APIError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def recovery():
    raw = secrets.token_hex(32).upper()
    return '-'.join(raw[i:i+8] for i in range(0, len(raw), 8)), digest(raw)


def password(value):
    if not isinstance(value, str) or not 10 <= len(value) <= 128:
        raise Invalid('密码须为 10 至 128 个字符')
    return value


def username(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{3,32}', value):
        raise Invalid('用户名须为 3 至 32 位字母、数字、下划线或短横线')
    return value.lower()


def study_choice(value):
    if not isinstance(value, dict):
        raise Invalid('请选择有效的自习方案')
    key = value.get('key')
    match = re.fullmatch(r'(\d{4}-\d{2}-\d{2})\|(before|after|between|lunch|all-day)\|(\d{1,4})\|(\d{1,4})', key) if isinstance(key, str) else None
    if not match or not 0 <= int(match[3]) < int(match[4]) <= 1440:
        raise Invalid('自习时段无效，请刷新后重选')
    day(match[1])
    if value.get('building') not in BUILDINGS:
        raise Invalid('请选择有效的教学楼')
    room = text(value.get('room'), 30, '教室号')
    if not room:
        raise Invalid('请选择有效的教室')
    return key, {'building': value['building'], 'room': room}


class PersonalAPI:
    def __init__(self, database, origin='https://39.96.206.228', secure=True, now=None):
        self.database, self.origin, self.secure = Path(database), origin.rstrip('/'), secure
        self.host = urlsplit(self.origin).netloc
        self.cookie_name = '__Host-pku_session' if secure else 'pku_dev_session'
        self.now = now or time.time
        self.database.parent.mkdir(parents=True, exist_ok=True)
        with self.db() as db:
            db.executescript('''
              PRAGMA journal_mode=WAL;
              CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
                recovery TEXT NOT NULL, preferences TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
                created REAL NOT NULL);
              CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
                expires REAL NOT NULL);
              CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
              CREATE TABLE IF NOT EXISTS courses (
                id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                payload TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, before_date TEXT);
              CREATE INDEX IF NOT EXISTS course_owner ON courses(user_id);
              CREATE TABLE IF NOT EXISTS exceptions (
                course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
                original_date TEXT NOT NULL, payload TEXT,
                PRIMARY KEY(course_id, original_date));
              CREATE TABLE IF NOT EXISTS rate_limits (bucket TEXT NOT NULL, stamp REAL NOT NULL);
              CREATE INDEX IF NOT EXISTS rate_bucket ON rate_limits(bucket, stamp);
              PRAGMA user_version=1;
            ''')
        os.chmod(self.database, 0o600)
        self.dummy_password = PASSWORDS.hash(secrets.token_hex(20))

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

    @staticmethod
    def handles(path):
        return path == '/api/me' or path.startswith('/api/me/') or path.startswith('/api/auth/')

    def session(self, environ, db):
        cookie = SimpleCookie()
        try:
            cookie.load(environ.get('HTTP_COOKIE', ''))
            token = cookie[self.cookie_name].value
        except (KeyError, CookieError):
            # Malformed cookies are treated as signed out.
            return None, None
        if not re.fullmatch(r'[a-f0-9]{64}', token):
            return None, None
        row = db.execute('SELECT * FROM sessions WHERE token=? AND expires>?',
                         (digest(token), self.now())).fetchone()
        return token, row

    def new_session(self, db, headers, user_id=None, old_token=None):
        if old_token:
            db.execute('DELETE FROM sessions WHERE token=?', (digest(old_token),))
        token = secrets.token_hex(32)
        age = SESSION_DAYS * 86400 if user_id else 3600
        db.execute('DELETE FROM sessions WHERE expires<?', (self.now(),))
        db.execute('INSERT INTO sessions VALUES (?,?,?)', (digest(token), user_id, self.now() + age))
        cookie = f'{self.cookie_name}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={age}'
        if self.secure:
            cookie += '; Secure'
        headers.append(('Set-Cookie', cookie))
        return token

    def limit(self, buckets):
        # Persist failures across workers/restarts; only the caller IP from trusted nginx is used.
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute('DELETE FROM rate_limits WHERE stamp<?', (self.now() - 86400,))
            for bucket, maximum, window in buckets:
                count = db.execute('SELECT count(*) FROM rate_limits WHERE bucket=? AND stamp>?',
                                   (bucket, self.now() - window)).fetchone()[0]
                if count >= maximum:
                    raise APIError(429, '尝试次数过多，请稍后再试')
            for bucket, _, _ in buckets:
                db.execute('INSERT INTO rate_limits VALUES (?,?)', (bucket, self.now()))

    def profile(self, db, user_id, token):
        user = db.execute('SELECT username,revision,preferences FROM users WHERE id=?', (user_id,)).fetchone() if user_id else None
        return {'user': {'username': user['username'], 'revision': user['revision']} if user else None,
                'preferences': json.loads(user['preferences']) if user else DEFAULT_PREFERENCES,
                'csrf': digest('csrf:' + token)}

    def client_ip(self, env):
        remote = env.get('REMOTE_ADDR', 'unknown')
        # Production binds loopback; nginx overwrites X-Real-IP, never appends client input.
        if self.secure and remote in ('127.0.0.1', '::1') and env.get('HTTP_X_REAL_IP'):
            try:
                return str(ipaddress.ip_address(env['HTTP_X_REAL_IP']))
            except ValueError:
                pass
        return remote

    def __call__(self, environ, start_response):
        headers = [('Content-Type', 'application/json; charset=utf-8'), ('Cache-Control', 'no-store'),
                   ('X-Content-Type-Options', 'nosniff')]
        try:
            result, status = self.request(environ, headers), 200
        except APIError as exc:
            result, status = {'error': exc.message}, exc.status
            if status == 429:
                headers.append(('Retry-After', '900'))
        except (Invalid, json.JSONDecodeError, UnicodeDecodeError) as exc:
            result, status = {'error': str(exc) if isinstance(exc, Invalid) else '请求格式无效'}, 400
        except sqlite3.Error:
            result, status = {'error': '暂时无法保存，请稍后重试'}, 503
        payload = json.dumps(result, ensure_ascii=False).encode()
        start_response(f'{status} {HTTPStatus(status).phrase}', headers + [('Content-Length', str(len(payload)))])
        return [payload]

    def request(self, env, headers):
        path, method = env.get('PATH_INFO', ''), env.get('REQUEST_METHOD', '')
        if env.get('HTTP_HOST', '') != self.host or env.get('HTTP_SEC_FETCH_SITE') == 'cross-site':
            raise APIError(403, '请从本站页面操作')
        supplied_origin = env.get('HTTP_ORIGIN')
        if supplied_origin and supplied_origin != self.origin:
            raise APIError(403, '请求来源无效')
        if method not in ('GET', 'POST', 'PATCH', 'DELETE'):
            raise APIError(405, '不支持此操作')
        write = method != 'GET'
        if write and supplied_origin != self.origin:
            raise APIError(403, '请求来源无效，请刷新页面')
        with self.db() as db:
            token, session = self.session(env, db)
            if path == '/api/auth/session' and method == 'GET':
                if session is None:
                    ip = self.client_ip(env)
                    self.limit([(f'session:{ip}', 120, 900)])
                    token = self.new_session(db, headers)
                return self.profile(db, session['user_id'] if session else None, token)
            if session is None:
                raise APIError(401, '登录已过期，请重新登录')
            if write:
                if not hmac.compare_digest(env.get('HTTP_X_CSRF_TOKEN', ''), digest('csrf:' + token)):
                    raise APIError(403, '页面已失效，请刷新后重试')
                try:
                    length = int(env.get('CONTENT_LENGTH') or 0)
                except ValueError:
                    raise Invalid('请求长度无效')
                if not 0 < length <= MAX_BODY:
                    raise APIError(413, '请求内容过大或为空')
                body = json.loads(env['wsgi.input'].read(length))
                if not isinstance(body, dict):
                    raise Invalid('请求格式无效')
            else:
                body = {}
            if path.startswith('/api/auth/'):
                if method != 'POST':
                    raise APIError(405, '请使用 POST')
                return self.auth(path.rsplit('/', 1)[-1], body, session, token, headers, env)
            user_id = session['user_id']
            if not user_id:
                raise APIError(401, '请先登录')
            if write:
                self.limit([(f'write:{user_id}', 120, 60)])
                db.execute('BEGIN IMMEDIATE')
                # Recheck after acquiring the write lock (password reset/delete can revoke this session).
                if not db.execute('SELECT 1 FROM sessions WHERE token=? AND user_id=?', (digest(token), user_id)).fetchone():
                    raise APIError(401, '登录已过期，请重新登录')
            if path == '/api/me' and method == 'GET':
                return self.profile(db, user_id, token)
            if path == '/api/me/preferences':
                if method == 'PATCH':
                    if not body or set(body) - {'proximity', 'study_choice'}:
                        raise Invalid('推荐偏好无效')
                    preferences = json.loads(db.execute('SELECT preferences FROM users WHERE id=?', (user_id,)).fetchone()[0])
                    if 'proximity' in body:
                        if body['proximity'] not in ('balanced', 'next', 'previous'):
                            raise Invalid('推荐偏好无效')
                        preferences['proximity'] = body['proximity']
                    if 'study_choice' in body:
                        key, choice = study_choice(body['study_choice'])
                        # Merge one choice inside the write transaction so another
                        # device's choices and distance preference are preserved.
                        choices = preferences.get('study_choices', {})
                        choices.pop(key, None)
                        choices[key] = choice
                        preferences['study_choices'] = dict(list(choices.items())[-100:])
                    db.execute('UPDATE users SET preferences=?,revision=revision+1 WHERE id=?',
                               (json.dumps(preferences), user_id))
                elif method != 'GET':
                    raise APIError(405, '不支持此操作')
                return self.profile(db, user_id, token)
            if path == '/api/me/courses/preview' and method == 'POST':
                before, exceptions = None, []
                edit = body.get('edit')
                if edit:
                    if not isinstance(edit, dict):
                        raise Invalid('预览参数无效')
                    row = db.execute('SELECT * FROM courses WHERE id=? AND user_id=?', (edit.get('id'), user_id)).fetchone()
                    if not row:
                        raise APIError(404, '课程不存在')
                    if edit.get('scope') != 'one':
                        before = row['before_date']
                        exceptions = [{'original_date': r['original_date'], 'payload': json.loads(r['payload']) if r['payload'] else None}
                                      for r in db.execute('SELECT original_date,payload FROM exceptions WHERE course_id=?', (row['id'],))]
                        if edit.get('scope') == 'future':
                            original = day(edit.get('original_date')).isoformat()
                            exceptions = [e for e in exceptions if e['original_date'] > original]
                return {'dates': preview(validate_course(body), before, exceptions)}
            if path == '/api/me/courses':
                if method == 'GET':
                    return {'courses': self.courses(db, user_id)}
                if method == 'POST':
                    count = db.execute('SELECT count(*) FROM courses WHERE user_id=?', (user_id,)).fetchone()[0]
                    if count >= 500:
                        raise Invalid('最多保存 500 个课程系列，请先整理旧课表')
                    course = validate_course(body)
                    key = secrets.token_hex(16)
                    db.execute('INSERT INTO courses(id,user_id,payload) VALUES (?,?,?)', (key, user_id, json.dumps(course)))
                    self.bump(db, user_id)
                    return {'id': key, 'version': 1}
            if path.startswith('/api/me/courses/') and method in ('PATCH', 'DELETE'):
                return self.modify(db, user_id, path.rsplit('/', 1)[-1], body, method)
            if path == '/api/me/calendar' and method == 'GET':
                query = parse_qs(env.get('QUERY_STRING', ''))
                start, end = query.get('start', [''])[0], query.get('end', [''])[0]
                if not 0 <= (day(end) - day(start)).days < 90:
                    raise Invalid('每次最多查询连续 90 天')
                # One read transaction keeps revision, courses and exceptions consistent.
                db.execute('BEGIN')
                courses, events = self.courses(db, user_id), []
                for course in courses:
                    exceptions = [{'original_date': r['original_date'], 'payload': json.loads(r['payload']) if r['payload'] else None}
                                  for r in db.execute('SELECT original_date,payload FROM exceptions WHERE course_id=?', (course['id'],))]
                    events.extend(expand(course, start, end, exceptions, course['before_date']))
                return {'events': mark_conflicts(events), 'courses': courses, **self.profile(db, user_id, token)}
            raise APIError(404, '接口不存在')

    @staticmethod
    def courses(db, user_id):
        return [{**json.loads(r['payload']), 'id': r['id'], 'version': r['version'], 'before_date': r['before_date']}
                for r in db.execute('SELECT * FROM courses WHERE user_id=? ORDER BY id', (user_id,))]

    @staticmethod
    def bump(db, user_id):
        db.execute('UPDATE users SET revision=revision+1 WHERE id=?', (user_id,))

    def modify(self, db, user_id, key, body, method):
        row = db.execute('SELECT * FROM courses WHERE id=? AND user_id=?', (key, user_id)).fetchone()
        if not row:
            raise APIError(404, '课程不存在')
        if type(body.get('version')) is not int or body['version'] != row['version']:
            raise APIError(409, '这门课已在另一台设备修改，请重新载入后再编辑')
        old = json.loads(row['payload'])
        scope = body.get('scope')
        if scope not in ('one', 'future', 'all'):
            raise Invalid('请选择本次、本次及以后或整个系列')
        original = body.get('original_date')
        if scope != 'all' and not is_occurrence(old, original, row['before_date']):
            raise Invalid('该日期不是此系列的上课日期')
        course = validate_course(body.get('course')) if method == 'PATCH' else None
        if course and scope != 'one' and row['before_date'] and course['start_date'] >= row['before_date']:
            raise Invalid('该系列已在分界日期结束，请修改之后的课程')
        if scope == 'one':
            if course:
                course['recurrence'] = {'freq': 'none'}
            db.execute('INSERT OR REPLACE INTO exceptions VALUES (?,?,?)',
                       (key, original, json.dumps(course) if course else None))
            db.execute('UPDATE courses SET version=version+1 WHERE id=?', (key,))
        elif scope == 'all':
            if method == 'DELETE':
                db.execute('DELETE FROM courses WHERE id=?', (key,))
            else:
                db.execute('UPDATE courses SET payload=?,version=version+1 WHERE id=?', (json.dumps(course), key))
                for ex in db.execute('SELECT original_date FROM exceptions WHERE course_id=?', (key,)).fetchall():
                    if not is_occurrence(course, ex['original_date'], row['before_date']):
                        db.execute('DELETE FROM exceptions WHERE course_id=? AND original_date=?', (key, ex['original_date']))
        else:
            # Truncate by original slot, not the (possibly moved) occurrence date.
            db.execute('UPDATE courses SET before_date=?,version=version+1 WHERE id=?', (original, key))
            future = db.execute('SELECT * FROM exceptions WHERE course_id=? AND original_date>=?', (key, original)).fetchall()
            db.execute('DELETE FROM exceptions WHERE course_id=? AND original_date>=?', (key, original))
            if course:
                if course['start_date'] < original:
                    raise Invalid('本次及以后的首次日期不能早于所选课程的原日期')
                if course['recurrence'] == old['recurrence'] and not body.get('count_is_remaining'):
                    left = remaining_count(old, original)
                    if left is not None:
                        course['recurrence']['count'] = left
                new_key = secrets.token_hex(16)
                db.execute('INSERT INTO courses(id,user_id,payload,before_date) VALUES (?,?,?,?)',
                           (new_key, user_id, json.dumps(course), row['before_date']))
                # Retain still-applicable individual cancellations/changes, except the selected slot being edited.
                for ex in future:
                    if ex['original_date'] != original and is_occurrence(course, ex['original_date'], row['before_date']):
                        db.execute('INSERT INTO exceptions VALUES (?,?,?)', (new_key, ex['original_date'], ex['payload']))
                key = new_key
        self.bump(db, user_id)
        return {'ok': True, 'id': key}

    def auth(self, action, body, session, token, headers, env):
        allowed = ('register', 'login', 'recover', 'logout', 'password', 'delete')
        if action not in allowed:
            raise APIError(404, '接口不存在')
        ip = self.client_ip(env)
        if action in ('register', 'login', 'recover'):
            name = username(body.get('username'))
            self.limit([(f'auth-ip:{ip}', 40, 900), (f'{action}:{name}', 8, 900)] +
                       ([(f'register-ip:{ip}', 10, 86400)] if action == 'register' else []))
        else:
            if not session['user_id']:
                raise APIError(401, '请先登录')
            self.limit([(f'account:{session["user_id"]}', 15, 900)])
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            current = db.execute('SELECT * FROM sessions WHERE token=? AND expires>?', (digest(token), self.now())).fetchone()
            if not current:
                raise APIError(401, '登录已过期，请刷新页面')
            result = {}
            if action == 'register':
                if db.execute('SELECT 1 FROM users WHERE username=?', (name,)).fetchone():
                    raise APIError(409, '该用户名已被使用')
                code, code_hash = recovery()
                uid = secrets.token_hex(16)
                db.execute('INSERT INTO users VALUES (?,?,?,?,?,1,?)',
                           (uid, name, PASSWORDS.hash(password(body.get('password'))), code_hash,
                            json.dumps(DEFAULT_PREFERENCES), self.now()))
                result['recovery_code'] = code
            elif action in ('login', 'recover'):
                user = db.execute('SELECT * FROM users WHERE username=?', (name,)).fetchone()
                if action == 'login':
                    supplied = password(body.get('password'))
                    try:
                        PASSWORDS.verify(user['password'] if user else self.dummy_password, supplied)
                        valid = user is not None
                    except (VerificationError, InvalidHashError):
                        valid = False
                    if not valid:
                        raise APIError(401, '用户名或密码不正确')
                    if PASSWORDS.check_needs_rehash(user['password']):
                        db.execute('UPDATE users SET password=? WHERE id=?', (PASSWORDS.hash(supplied), user['id']))
                else:
                    supplied = body.get('recovery_code', '')
                    if not isinstance(supplied, str) or len(supplied) > 100:
                        raise Invalid('恢复码格式无效')
                    normalized = re.sub(r'[\s-]', '', supplied).upper()
                    if not user or not hmac.compare_digest(user['recovery'], digest(normalized)):
                        raise APIError(401, '用户名或恢复码不正确')
                    code, code_hash = recovery()
                    db.execute('UPDATE users SET password=?,recovery=? WHERE id=?',
                               (PASSWORDS.hash(password(body.get('password'))), code_hash, user['id']))
                    db.execute('DELETE FROM sessions WHERE user_id=?', (user['id'],))
                    result['recovery_code'] = code
                uid = user['id']
            else:
                uid = current['user_id']
                if not uid:
                    raise APIError(401, '请先登录')
                if action in ('password', 'delete'):
                    user = db.execute('SELECT * FROM users WHERE id=?', (uid,)).fetchone()
                    try:
                        PASSWORDS.verify(user['password'], password(body.get('password')))
                    except (VerificationError, InvalidHashError):
                        raise APIError(401, '当前密码不正确')
                    if action == 'password':
                        db.execute('UPDATE users SET password=? WHERE id=?', (PASSWORDS.hash(password(body.get('new_password'))), uid))
                        db.execute('DELETE FROM sessions WHERE user_id=?', (uid,))
                    else:
                        db.execute('DELETE FROM users WHERE id=?', (uid,))
                        uid = None
                if action == 'logout':
                    uid = None
            new_token = self.new_session(db, headers, uid, token)
            return {**result, **self.profile(db, uid, new_token)}
