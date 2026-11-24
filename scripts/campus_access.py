"""Server-side campus grants and administrator-controlled access modes.

Only source addresses accepted by PersonalAPI.client_ip can establish a grant.
Browser grants are opaque HttpOnly cookies; client-reported verification is ignored.
"""
import ipaddress
import json
import re
import secrets
import sqlite3
from datetime import datetime
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from zoneinfo import ZoneInfo

from personal_api import APIError, digest

TZ = ZoneInfo('Asia/Shanghai')
DEVICE_SECONDS = 365 * 86400
DEFAULT_SETTINGS = {
    'mode': 'public',
    'transition_enabled': False,
    'transition_start': '2026-11-24T00:00',
    'transition_end': '2026-12-08T00:00',
    'networks': [
        {'cidr': '162.105.0.0/16', 'label': '北京大学本部'},
        {'cidr': '202.112.176.0/20', 'label': '北京大学医学部'},
        {'cidr': '211.71.48.0/20', 'label': '北京大学医学部'},
        {'cidr': '211.82.64.0/20', 'label': '北京大学医学部'},
        {'cidr': '222.28.96.0/20', 'label': '北京大学医学部'},
    ],
}
MODE_NAMES = {'public': '公开访问', 'verified': '校园网验证版', 'strict': '严格校园网限制版'}
ADMIN_PATHS = {'/api/me/access-settings', '/api/me/campus-users', '/api/me/campus-revoke'}


def timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}', value):
        raise APIError(400, '请填写有效的北京时间')
    try:
        return datetime.fromisoformat(value).replace(tzinfo=TZ).timestamp()
    except ValueError:
        raise APIError(400, '请填写有效的北京时间') from None


def validate_settings(value):
    if set(value) != set(DEFAULT_SETTINGS) or not isinstance(value['mode'], str) or value['mode'] not in MODE_NAMES:
        raise APIError(400, '访问设置无效')
    if type(value['transition_enabled']) is not bool:
        raise APIError(400, '过渡提示设置无效')
    if timestamp(value['transition_start']) >= timestamp(value['transition_end']):
        raise APIError(400, '结束时间须晚于开始时间')
    rows = value['networks']
    if not isinstance(rows, list) or not 1 <= len(rows) <= 100:
        raise APIError(400, '请保留至少一个已核实的校园网地址段，最多 100 个')
    cleaned = []
    for row in rows:
        try:
            network = ipaddress.ip_network(row['cidr'], strict=True)
            label = row['label'].strip()
        except (ValueError, KeyError, TypeError, AttributeError):
            raise APIError(400, '地址段须使用完整 CIDR 格式，并填写名称') from None
        # A routing/education-network aggregate is not a university allowlist.
        if (not network.is_global or network.prefixlen < (16 if network.version == 4 else 32)
                or not 1 <= len(label) <= 40 or any(ord(c) < 32 for c in label)):
            raise APIError(400, '请使用范围明确的公网地址段和 1 至 40 字的名称')
        if str(network) in {item['cidr'] for item in cleaned}:
            raise APIError(400, '校园网地址段重复')
        cleaned.append({'cidr': str(network), 'label': label})
    return {**value, 'networks': cleaned}


class CampusAccess:
    def __init__(self, app, personal):
        self.app, self.personal = app, personal
        self.cookie_name = '__Host-pku_campus' if personal.secure else 'pku_dev_campus'
        personal.campus = self
        with personal.db() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS campus_settings (
                    id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS campus_devices (
                    token_hash TEXT PRIMARY KEY, verified_at REAL NOT NULL, expires REAL NOT NULL,
                    network TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE IF NOT EXISTS campus_accounts (
                    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                    verified_at REAL NOT NULL, network TEXT NOT NULL, revoked_at REAL);
                CREATE TABLE IF NOT EXISTS campus_bindings (
                    token_hash TEXT NOT NULL REFERENCES campus_devices(token_hash) ON DELETE CASCADE,
                    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    PRIMARY KEY(token_hash,user_id));
                CREATE TABLE IF NOT EXISTS campus_audit (
                    id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL,
                    stamp REAL NOT NULL, details TEXT NOT NULL);
            ''')
            db.execute('INSERT OR IGNORE INTO campus_settings VALUES (1,1,?)',
                       (json.dumps(DEFAULT_SETTINGS, ensure_ascii=False),))

    def settings(self, db):
        row = db.execute('SELECT revision,payload FROM campus_settings WHERE id=1').fetchone()
        return row['revision'], json.loads(row['payload'])

    @staticmethod
    def protected(path):
        return path == '/api/data' or (path.startswith('/api/me/')
            and path not in ADMIN_PATHS and path != '/api/me/admin-stats')

    def _device(self, env, db):
        try:
            cookie = SimpleCookie(env.get('HTTP_COOKIE', ''))
            token = cookie[self.cookie_name].value
        except (CookieError, KeyError):
            return None
        if not re.fullmatch(r'[a-f0-9]{64}', token):
            return None
        return db.execute('SELECT * FROM campus_devices WHERE token_hash=? AND revoked=0 AND expires>?',
                          (digest(token), self.personal.now())).fetchone()

    def bind_account(self, db, user_id, env):
        proof = env.get('pku.campus.proof')
        if not proof or not user_id:
            return
        # The proof exists only in the WSGI environment, never in user input.
        old = db.execute('SELECT revoked_at FROM campus_accounts WHERE user_id=?', (user_id,)).fetchone()
        if old and old['revoked_at'] is not None and not proof['on_campus']:
            return
        db.execute('''INSERT INTO campus_accounts VALUES (?,?,?,NULL)
            ON CONFLICT(user_id) DO UPDATE SET verified_at=excluded.verified_at,
                network=excluded.network,revoked_at=NULL WHERE campus_accounts.revoked_at IS NOT NULL
                    OR campus_accounts.network<>excluded.network''',
            (user_id, proof['verified_at'], proof['network']))
        if proof.get('device'):
            db.execute('INSERT OR IGNORE INTO campus_bindings VALUES (?,?)', (proof['device'], user_id))

    def inspect(self, env, headers):
        now = self.personal.now()
        with self.personal.db() as db:
            revision, settings = self.settings(db)
            networks = {row['cidr']: row['label'] for row in settings['networks']}
            try:
                address = ipaddress.ip_address(self.personal.client_ip(env))
                if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
                    address = address.ipv4_mapped
                network = next((cidr for cidr in networks if address in ipaddress.ip_network(cidr)), None)
            except ValueError:
                network = None
            device = self._device(env, db)
            if device and device['network'] not in networks:
                device = None
            if network and not device:
                token = secrets.token_hex(32)
                db.execute('DELETE FROM campus_devices WHERE expires<=?', (now,))
                db.execute('INSERT INTO campus_devices VALUES (?,?,?,?,0)',
                           (digest(token), now, now + DEVICE_SECONDS, network))
                headers.append(('Set-Cookie', f'{self.cookie_name}={token}; Path=/; HttpOnly; SameSite=Lax; '
                    f'Max-Age={DEVICE_SECONDS}' + ('; Secure' if self.personal.secure else '')))
                device = db.execute('SELECT * FROM campus_devices WHERE token_hash=?', (digest(token),)).fetchone()
            proof = {'network': network or (device['network'] if device else None),
                     'verified_at': now if network else (device['verified_at'] if device else None),
                     'device': device['token_hash'] if device else None, 'on_campus': bool(network)}
            if proof['network']:
                env['pku.campus.proof'] = proof
            _, session = self.personal.session(env, db)
            user_id = session['user_id'] if session else None
            self.bind_account(db, user_id, env)
            account = db.execute('SELECT * FROM campus_accounts WHERE user_id=? AND revoked_at IS NULL',
                                 (user_id,)).fetchone() if user_id else None
            account_verified = bool(account and account['network'] in networks)
            verified = bool(device) or account_verified
            mode = settings['mode']
            allowed = mode == 'public' or bool(network) or (mode == 'verified' and verified)
            start, end = timestamp(settings['transition_start']), timestamp(settings['transition_end'])
            deadline = datetime.fromtimestamp(end, TZ)
            transition = settings['transition_enabled'] and start <= now < end
            return {'enabled': True, 'mode': mode, 'mode_name': MODE_NAMES[mode], 'allowed': allowed,
                'on_campus': bool(network), 'network_label': networks.get(network, ''),
                'browser_verified': bool(device), 'account_verified': account_verified,
                'signed_in': bool(user_id), 'browser_expires': device['expires'] if device else None,
                'revision': revision, 'transition': {'active': transition, 'ends_at': deadline.isoformat(),
                    'message': f'去哪儿自习即将启用北大访问限制。请在 {deadline.month} 月 {deadline.day} 日前连接 PKU 或 My BJMU 校园网，然后打开本站。系统将自动完成身份识别。',
                    'auto_close_seconds': 10, 'after_end': 'manual'}}

    def _admin(self, env, headers):
        path, method = env['PATH_INFO'], env['REQUEST_METHOD']
        with self.personal.db() as db:
            token, session = self.personal.session(env, db)
            if not session or not session['user_id']:
                raise APIError(401, '请使用管理员账号登录')
            user_id = session['user_id']
            if not self.personal.is_admin(user_id):
                raise APIError(403, '当前账号没有管理权限')
            if method == 'GET':
                if path == '/api/me/access-settings':
                    revision, settings = self.settings(db)
                    counts = {'browsers': db.execute('SELECT count(*) FROM campus_devices WHERE revoked=0 AND expires>?',
                        (self.personal.now(),)).fetchone()[0], 'accounts': db.execute('SELECT count(*) FROM campus_accounts WHERE revoked_at IS NULL').fetchone()[0]}
                    return {'revision': revision, 'settings': settings, 'counts': counts, 'timezone': 'Asia/Shanghai'}
                if path == '/api/me/campus-users':
                    rows = db.execute('''SELECT u.id,u.username,c.verified_at,c.network,c.revoked_at
                        FROM campus_accounts c JOIN users u ON u.id=c.user_id ORDER BY c.verified_at DESC LIMIT 200''')
                    return {'users': [dict(row) for row in rows]}
                raise APIError(405, '请使用 POST')
            if env.get('HTTP_ORIGIN') != self.personal.origin:
                raise APIError(403, '请从本站后台操作')
            import hmac
            if not hmac.compare_digest(env.get('HTTP_X_CSRF_TOKEN', ''), digest('csrf:' + token)):
                raise APIError(403, '页面已失效，请刷新后重试')
            try:
                length = int(env.get('CONTENT_LENGTH', 0))
                if not 0 < length <= 32768:
                    raise ValueError()
                body = json.loads(env['wsgi.input'].read(length))
                if not isinstance(body, dict):
                    raise ValueError()
            except (ValueError, TypeError):
                raise APIError(400, '请求格式无效') from None
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT 1 FROM sessions WHERE token=? AND user_id=? AND expires>?',
                    (digest(token), user_id, self.personal.now())).fetchone():
                raise APIError(401, '登录已过期')
            if path == '/api/me/access-settings' and method == 'PATCH':
                revision, old = self.settings(db)
                if body.get('revision') != revision:
                    raise APIError(409, '设置已被更新，请刷新后再修改')
                changes = body.get('changes')
                if not isinstance(changes, dict) or not changes or set(changes) - set(DEFAULT_SETTINGS):
                    raise APIError(400, '访问设置无效')
                new = validate_settings({**old, **changes})
                db.execute('UPDATE campus_settings SET revision=?,payload=? WHERE id=1',
                           (revision + 1, json.dumps(new, ensure_ascii=False)))
                action, details = 'settings', {'before': old, 'after': new}
                result = {'revision': revision + 1, 'settings': new}
            elif path == '/api/me/campus-revoke' and method == 'POST':
                target = body.get('user_id')
                if not isinstance(target, str) or not db.execute('SELECT 1 FROM campus_accounts WHERE user_id=?', (target,)).fetchone():
                    raise APIError(404, '验证记录不存在')
                db.execute('UPDATE campus_accounts SET revoked_at=? WHERE user_id=?', (self.personal.now(), target))
                db.execute('UPDATE campus_devices SET revoked=1 WHERE token_hash IN (SELECT token_hash FROM campus_bindings WHERE user_id=?)', (target,))
                action, details, result = 'revoke', {'user_id': target}, {'ok': True}
            else:
                raise APIError(405, '不支持此操作')
            db.execute('INSERT INTO campus_audit(actor,action,stamp,details) VALUES (?,?,?,?)',
                       (user_id, action, self.personal.now(), json.dumps(details, ensure_ascii=False)))
            return result

    def __call__(self, env, start_response):
        path = env.get('PATH_INFO', '')
        if path == '/api/mobile/upload':
            return self.app(env, start_response)
        headers = [('Cache-Control', 'no-store'), ('Content-Type', 'application/json; charset=utf-8'),
                   ('X-Content-Type-Options', 'nosniff')]
        def reply(status, body):
            raw = json.dumps(body, ensure_ascii=False).encode()
            start_response(f'{status} {HTTPStatus(status).phrase}', headers + [('Content-Length', str(len(raw)))])
            return [raw]
        try:
            if env.get('HTTP_HOST') != self.personal.host or env.get('HTTP_SEC_FETCH_SITE') == 'cross-site':
                raise APIError(403, '请从本站页面操作')
            if env.get('HTTP_ORIGIN') and env['HTTP_ORIGIN'] != self.personal.origin:
                raise APIError(403, '请求来源无效')
            # Clear internal state in case an application reuses an environment.
            env.pop('pku.campus.proof', None)
            if path in ADMIN_PATHS:
                return reply(200, self._admin(env, headers))
            state = self.inspect(env, headers)
            if path == '/api/access/status':
                if env.get('REQUEST_METHOD') != 'GET':
                    raise APIError(405, '仅支持读取状态')
                return reply(200, state)
            if self.protected(path) and not state['allowed']:
                return reply(403, {'error': '请连接校园网后重试。' if state['mode'] == 'strict' else
                    '请在校园网打开本网页完成识别，或登录已验证的账号。', 'code': 'campus_access_required', 'access': state})
            def forward(status, original_headers, exc_info=None):
                cookies = [(key, value) for key, value in headers if key == 'Set-Cookie']
                return start_response(status, original_headers + cookies, exc_info) if exc_info else start_response(status, original_headers + cookies)
            return self.app(env, forward)
        except APIError as exc:
            return reply(exc.status, {'error': exc.message})
        except (sqlite3.Error, OSError, ValueError, KeyError, TypeError):
            return reply(503, {'error': '访问验证暂时不可用，请稍后重试', 'code': 'campus_access_unavailable'})
