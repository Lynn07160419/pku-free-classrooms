"""Same-origin personal timetable API, shared by production WSGI and local preview."""
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
import unicodedata
import ipaddress
from contextlib import contextmanager
from http.cookies import SimpleCookie, CookieError
from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError, InvalidHashError
from admin_stats import dashboard
from personal_calendar import (Invalid, validate_course, day, preview, is_occurrence,
                               expand, mark_conflicts, remaining_count, BUILDINGS, text)

DEFAULT_PREFERENCES = {'proximity': 'balanced'}
PASSWORDS = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1)
MAX_BODY = 32768
SESSION_DAYS = 30
RESET_SECONDS = 10 * 60
RECOVERY_QUESTIONS = {
    'father_name': '父亲名字',
    'mother_name': '母亲名字',
    'birthplace': '出生地',
    'hometown': '家乡',
    'primary_school': '小学名称',
    'first_pet': '第一只宠物的名字',
}


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


class APIError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def recovery_text(value, minimum, maximum, label):
    if not isinstance(value, str):
        raise Invalid(f'请填写{label}')
    value = value.strip()
    if not minimum <= len(value) <= maximum:
        raise Invalid(f'{label}须为 {minimum} 至 {maximum} 个字符')
    if any(unicodedata.category(char) in ('Cc', 'Cs', 'Zl', 'Zp') for char in value):
        raise Invalid(f'{label}须为单行文本')
    return value


def security_question(body):
    choice = body.get('question_id')
    if choice == 'custom':
        question = recovery_text(body.get('custom_question'), 4, 80, '自定义问题')
    elif isinstance(choice, str) and choice in RECOVERY_QUESTIONS:
        question = RECOVERY_QUESTIONS[choice]
    else:
        raise Invalid('请选择密保问题')
    answer = recovery_text(body.get('answer'), 2, 128, '密保答案')
    return question, answer


def verify_secret(encoded, supplied):
    try:
        return PASSWORDS.verify(encoded, supplied)
    except (VerificationError, InvalidHashError):
        return False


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
    def __init__(self, database, origin='https://39.96.206.228', secure=True, now=None, image_import=False):
        self.database, self.origin, self.secure = Path(database), origin.rstrip('/'), secure
        self.host = urlsplit(self.origin).netloc
        self.cookie_name = '__Host-pku_session' if secure else 'pku_dev_session'
        self.campus = None
        self.admin_user_id_file = Path(os.environ.get(
            'CLASSROOM_ADMIN_USER_ID_FILE', '/etc/pku-classrooms/admin-user-id'))
        self.now = now or time.time
        # Both local preview and HTTPS deployment opt in explicitly. Imports
        # keep the same session, origin and CSRF checks as manual course writes.
        self.image_import = bool(image_import)
        self.database.parent.mkdir(parents=True, exist_ok=True)
        with self.db() as db:
            db.executescript('''
              PRAGMA journal_mode=WAL;
              BEGIN IMMEDIATE;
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
              CREATE TABLE IF NOT EXISTS security_questions (
                user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                question TEXT NOT NULL,
                answer_hash TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS password_resets (
                token_hash TEXT PRIMARY KEY,
                session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token) ON DELETE CASCADE,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires REAL NOT NULL);
              CREATE INDEX IF NOT EXISTS reset_owner ON password_resets(user_id);
            ''')
            if db.execute('PRAGMA user_version').fetchone()[0] < 2:
                # Keep the column for older schemas while invalidating the retired codes.
                db.execute("UPDATE users SET recovery='' WHERE recovery<>''")
                db.execute('PRAGMA user_version=2')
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
        user = db.execute('''
            SELECT username, revision, preferences,
                   EXISTS (SELECT 1 FROM security_questions WHERE user_id=users.id) AS has_recovery_question
            FROM users WHERE id=?
        ''', (user_id,)).fetchone() if user_id else None
        account = {'username': user['username'], 'revision': user['revision'],
                   'has_recovery_question': bool(user['has_recovery_question'])} if user else None
        return {'user': account,
                'preferences': json.loads(user['preferences']) if user else DEFAULT_PREFERENCES,
                'csrf': digest('csrf:' + token),
                **({'features': {'course_image_import': True}} if self.image_import else {})}

    def client_ip(self, env):
        remote = env.get('REMOTE_ADDR', 'unknown')
        # Production binds loopback; nginx overwrites X-Real-IP, never appends client input.
        if self.secure and remote in ('127.0.0.1', '::1') and env.get('HTTP_X_REAL_IP'):
            try:
                return str(ipaddress.ip_address(env['HTTP_X_REAL_IP']))
            except ValueError:
                pass
        return remote

    def is_admin(self, user_id):
        try:
            admin_user_id = self.admin_user_id_file.read_text(encoding='ascii').strip()
        except (OSError, UnicodeError):
            return False
        return bool(user_id and admin_user_id and user_id == admin_user_id)

    def __call__(self, environ, start_response):
        headers = [('Content-Type', 'application/json; charset=utf-8'), ('Cache-Control', 'no-store'),
                   ('X-Content-Type-Options', 'nosniff')]
        try:
            result, status = self.request(environ, headers), 200
        except APIError as exc:
            result, status = {'error': exc.message}, exc.status
            if status == 429:
                headers.append(('Retry-After', '900'))
        except (Invalid, json.JSONDecodeError, UnicodeError) as exc:
            result, status = {'error': str(exc) if isinstance(exc, Invalid) else '请求格式无效'}, 400
        except sqlite3.Error:
            result, status = {'error': '暂时无法保存，请稍后重试'}, 503
        payload = json.dumps(result, ensure_ascii=False).encode()
        start_response(f'{status} {HTTPStatus(status).phrase}', headers + [('Content-Length', str(len(payload)))])
        return [payload]

    def request(self, env, headers):
        path, method = env.get('PATH_INFO', ''), env.get('REQUEST_METHOD', '')
        importing = path == '/api/me/import/courses'
        if importing and not self.image_import:
            raise APIError(404, '课表导入暂未开放')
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
            if path == '/api/me/admin-stats':
                if not session or not session['user_id']:
                    raise APIError(401, '请先登录查看统计')
                if write:
                    raise APIError(405, '仅支持读取统计')
                if not self.is_admin(session['user_id']):
                    raise APIError(403, '当前账号没有查看统计的权限')
                return dashboard(db, self.database.with_name('admin-traffic.json'), self.now())
            if session is None:
                raise APIError(401, '登录已过期，请重新登录')
            if write:
                if not hmac.compare_digest(env.get('HTTP_X_CSRF_TOKEN', ''), digest('csrf:' + token)):
                    raise APIError(403, '页面已失效，请刷新后重试')
                try:
                    length = int(env.get('CONTENT_LENGTH') or 0)
                except ValueError:
                    raise Invalid('请求长度无效')
                limit = 128 * 1024 if importing else MAX_BODY
                if not 0 < length <= limit:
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
            if path == '/api/me/import/courses' and method == 'POST':
                return self.import_courses(db, user_id, body)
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
    def import_courses(db, user_id, body):
        raw = body.get('courses')
        if not isinstance(raw, list) or not 1 <= len(raw) <= 80:
            raise Invalid('每次请导入 1 至 80 条课程安排')
        # Validate the entire batch before writing anything.
        courses = []
        for index, item in enumerate(raw, 1):
            try:
                courses.append(validate_course(item))
            except Invalid as exc:
                raise Invalid(f'第 {index} 条课程：{exc}')
        def identity(course):
            return json.dumps({k: v for k, v in course.items() if k not in ('id', 'version', 'before_date', 'started')}, sort_keys=True)
        existing = list(db.execute('SELECT * FROM courses WHERE user_id=?', (user_id,)))
        seen = {identity(json.loads(row['payload'])) for row in existing if row['before_date'] is None
                and not db.execute('SELECT 1 FROM exceptions WHERE course_id=? LIMIT 1', (row['id'],)).fetchone()}
        unique, skipped = [], 0
        for course in courses:
            key = identity(course)
            if key in seen:
                skipped += 1
            else:
                seen.add(key)
                unique.append(course)
        if len(existing) + len(unique) > 500:
            raise Invalid('最多保存 500 个课程系列，请先整理旧课表')
        ids = []
        for course in unique:
            key = secrets.token_hex(16)
            db.execute('INSERT INTO courses(id,user_id,payload) VALUES (?,?,?)', (key, user_id, json.dumps(course)))
            ids.append(key)
        if ids:
            PersonalAPI.bump(db, user_id)
        return {'imported': len(ids), 'skipped': skipped, 'ids': ids,
                'first_date': min(c['start_date'] for c in courses)}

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
        ip = self.client_ip(env)
        if action in ('recovery-question', 'verify-recovery', 'recover'):
            return self.recover_password(action, body, token, headers, ip)
        allowed = ('register', 'login', 'logout', 'password', 'delete', 'security-question')
        if action not in allowed:
            raise APIError(404, '接口不存在')
        if action in ('register', 'login'):
            name = username(body.get('username'))
            self.limit([(f'auth-ip:{ip}', 40, 900), (f'{action}:{name}', 8, 900)])
        else:
            if not session['user_id']:
                raise APIError(401, '请先登录')
            self.limit([(f'account:{session["user_id"]}', 15, 900)])
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            current = db.execute('SELECT * FROM sessions WHERE token=? AND expires>?', (digest(token), self.now())).fetchone()
            if not current:
                raise APIError(401, '登录已过期，请刷新页面')
            if action == 'register':
                if db.execute('SELECT 1 FROM users WHERE username=?', (name,)).fetchone():
                    raise APIError(409, '该用户名已被使用')
                supplied = password(body.get('password'))
                question, answer = security_question(body)
                uid = secrets.token_hex(16)
                db.execute("""
                    INSERT INTO users (id, username, password, recovery, preferences, created)
                    VALUES (?, ?, ?, '', ?, ?)
                """, (uid, name, PASSWORDS.hash(supplied), json.dumps(DEFAULT_PREFERENCES), self.now()))
                self.save_security_question(db, uid, question, answer)
            elif action == 'login':
                user = db.execute('SELECT * FROM users WHERE username=?', (name,)).fetchone()
                supplied = password(body.get('password'))
                if not verify_secret(user['password'] if user else self.dummy_password, supplied) or not user:
                    raise APIError(401, '用户名或密码不正确')
                uid = user['id']
                if PASSWORDS.check_needs_rehash(user['password']):
                    db.execute('UPDATE users SET password=? WHERE id=?', (PASSWORDS.hash(supplied), uid))
            else:
                uid = current['user_id']
                if not uid:
                    raise APIError(401, '请先登录')
                if action == 'logout':
                    uid = None
                else:
                    user = db.execute('SELECT password FROM users WHERE id=?', (uid,)).fetchone()
                    if not verify_secret(user['password'], password(body.get('password'))):
                        raise APIError(401, '当前密码不正确')
                    if action == 'security-question':
                        self.save_security_question(db, uid, *security_question(body))
                        return self.profile(db, uid, token)
                    if action == 'password':
                        self.replace_password(db, uid, password(body.get('new_password')))
                    else:
                        db.execute('DELETE FROM users WHERE id=?', (uid,))
                        uid = None
            if self.campus and uid and action in ('register', 'login'):
                self.campus.bind_account(db, uid, env)
            new_token = self.new_session(db, headers, uid, token)
            return self.profile(db, uid, new_token)

    @staticmethod
    def save_security_question(db, user_id, question, answer):
        db.execute('''
            INSERT INTO security_questions (user_id, question, answer_hash) VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET question=excluded.question, answer_hash=excluded.answer_hash
        ''', (user_id, question, PASSWORDS.hash(answer)))
        db.execute('DELETE FROM password_resets WHERE user_id=?', (user_id,))

    @staticmethod
    def replace_password(db, user_id, new_password):
        db.execute('UPDATE users SET password=? WHERE id=?', (PASSWORDS.hash(new_password), user_id))
        db.execute('DELETE FROM password_resets WHERE user_id=?', (user_id,))
        db.execute('DELETE FROM sessions WHERE user_id=?', (user_id,))

    def recover_password(self, action, body, token, headers, ip):
        if action in ('recovery-question', 'verify-recovery'):
            name = username(body.get('username'))
        if action == 'verify-recovery':
            self.limit([(f'recovery-answer:{name}', 5, 900), (f'recovery-answer-ip:{ip}', 20, 900)])
        else:
            self.limit([(f'{action}-ip:{ip}', 40, 900)])

        session_hash = digest(token)
        with self.db() as db:
            if action != 'recovery-question':
                db.execute('BEGIN IMMEDIATE')
            now = self.now()
            current = db.execute('SELECT user_id, expires FROM sessions WHERE token=? AND expires>?',
                                 (session_hash, now)).fetchone()
            if not current:
                raise APIError(401, '会话已过期，请重新开始')
            if current['user_id']:
                raise APIError(409, '请退出登录后再找回密码')

            if action == 'recover':
                reset_token = body.get('reset_token')
                if not isinstance(reset_token, str) or not re.fullmatch(r'[a-f0-9]{64}', reset_token):
                    raise APIError(410, '请重新验证密保答案')
                grant = db.execute('''
                    SELECT user_id FROM password_resets WHERE token_hash=? AND session_hash=? AND expires>?
                ''', (digest(reset_token), session_hash, now)).fetchone()
                if not grant:
                    raise APIError(410, '验证已过期，请重新回答密保问题')
                self.replace_password(db, grant['user_id'], password(body.get('new_password')))
                new_token = self.new_session(db, headers, old_token=token)
                return self.profile(db, None, new_token)

            question = db.execute('''
                SELECT q.user_id, q.question, q.answer_hash
                FROM security_questions AS q JOIN users ON users.id=q.user_id WHERE users.username=?
            ''', (name,)).fetchone()
            if action == 'recovery-question':
                return {'question': question['question'] if question else None}

            answer = recovery_text(body.get('answer'), 2, 128, '密保答案')
            if not verify_secret(question['answer_hash'] if question else self.dummy_password, answer) or not question:
                raise APIError(401, '用户名或密保答案不正确')
            reset_token = secrets.token_hex(32)
            db.execute('DELETE FROM password_resets WHERE expires<=? OR session_hash=?', (now, session_hash))
            db.execute('''
                INSERT INTO password_resets (token_hash, session_hash, user_id, expires) VALUES (?, ?, ?, ?)
            ''', (digest(reset_token), session_hash, question['user_id'], min(now + RESET_SECONDS, current['expires'])))
            return {'reset_token': reset_token}
