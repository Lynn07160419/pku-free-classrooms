"""Optional, browser-bound network attestations from our dual-stack verifier.

The verifier signs the address it observes at its edge. The browser only relays
the token; it cannot choose an address or assert that verification succeeded.
Absent CLASSROOM_CAMPUS_ATTESTATION_FILE, this path is completely disabled.
"""
import base64
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
from datetime import datetime, timedelta
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from personal_api import APIError, digest

PURPOSE = 'pku-campus-attestation-v1'
TOKEN_SECONDS = 120
CURRENT_NETWORK_SECONDS = 90
PATHS = {'/api/access/challenge', '/api/access/verify'}


def match_network(address, networks):
    try:
        address = ipaddress.ip_address(address)
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        return next((cidr for cidr in networks if address in ipaddress.ip_network(cidr)), None)
    except (ValueError, TypeError):
        return None


class CampusAttestation:
    def __init__(self, personal, config=None):
        self.personal = personal
        path = os.environ.get('CLASSROOM_CAMPUS_ATTESTATION_FILE')
        if config is None:
            config = json.loads(Path(path).read_text()) if path else {}
        self.url, self.secret = config.get('url', ''), config.get('secret', '')
        self.enabled = bool(config)
        self.cookie_name = '__Host-pku_campus_probe' if personal.secure else 'pku_dev_campus_probe'
        if not self.enabled:
            return
        parsed = urlsplit(self.url)
        local = not personal.secure and parsed.scheme == 'http' and parsed.hostname in ('127.0.0.1', 'localhost')
        if (not isinstance(self.secret, str) or not re.fullmatch(r'[a-f0-9]{64}', self.secret)
                or not parsed.hostname or (parsed.scheme != 'https' and not local)
                or parsed.username or parsed.password or parsed.query or parsed.fragment
                or parsed.path != '/attest'):
            raise ValueError('Invalid campus attestation configuration')
        self.key_id = digest(self.secret)
        with personal.db() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS campus_challenges (
                    nonce_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL UNIQUE,
                    address_hash TEXT NOT NULL, created_at REAL NOT NULL, expires REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS campus_current_networks (
                    browser_hash TEXT PRIMARY KEY, address_hash TEXT NOT NULL,
                    network TEXT NOT NULL, expires REAL NOT NULL, key_id TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS campus_network_counts (
                    day TEXT NOT NULL, kind TEXT NOT NULL, total INTEGER NOT NULL,
                    PRIMARY KEY(day,kind));
            ''')

    def _count(self, db, kind):
        day = datetime.fromtimestamp(self.personal.now(), ZoneInfo('Asia/Shanghai')).date()
        db.execute('''INSERT INTO campus_network_counts VALUES (?,?,1)
            ON CONFLICT(day,kind) DO UPDATE SET total=total+1''', (day.isoformat(), kind))
        db.execute('DELETE FROM campus_network_counts WHERE day<?', ((day-timedelta(days=30)).isoformat(),))

    def _browser(self, env):
        try:
            token = SimpleCookie(env.get('HTTP_COOKIE', ''))[self.cookie_name].value
            return token if re.fullmatch(r'[a-f0-9]{64}', token) else None
        except (CookieError, KeyError):
            return None

    def _address_hash(self, env):
        return digest(self.personal.client_ip(env))

    def current(self, env, db, networks):
        token = self._browser(env) if self.enabled else None
        if not token:
            return None
        row = db.execute('''SELECT network,expires FROM campus_current_networks
            WHERE browser_hash=? AND address_hash=? AND key_id=? AND expires>?''',
            (digest(token), self._address_hash(env), self.key_id, self.personal.now())).fetchone()
        return row if row and row['network'] in networks else None

    def request(self, env):
        if not self.enabled:
            raise APIError(404, '此验证入口尚未启用')
        if env.get('REQUEST_METHOD') != 'POST':
            raise APIError(405, '请使用 POST')
        if env.get('HTTP_ORIGIN') != self.personal.origin or env.get('HTTP_SEC_FETCH_SITE') == 'cross-site':
            raise APIError(403, '请从本站页面操作')
        try:
            length = int(env.get('CONTENT_LENGTH', '0'))
            if not 0 < length <= 4096:
                raise ValueError()
            body = json.loads(env['wsgi.input'].read(length))
            if not isinstance(body, dict):
                raise ValueError()
            return body
        except (ValueError, TypeError):
            raise APIError(400, '请求格式无效') from None

    def start(self, env, headers, body):
        if body:
            raise APIError(400, '请求格式无效')
        now = self.personal.now()
        browser = self._browser(env) or secrets.token_hex(32)
        # A campus may share one IPv4 exit. The small quota is per browser;
        # the much larger address quota only bounds anonymous challenge spam.
        self.personal.limit([(f'campus-browser:{digest(browser)}', 12, 60),
                             (f'campus-address:{self._address_hash(env)}', 1200, 60)])
        nonce = secrets.token_hex(32)
        with self.personal.db() as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute('DELETE FROM campus_challenges WHERE expires<=?', (now,))
            db.execute('DELETE FROM campus_current_networks WHERE expires<=?', (now,))
            db.execute('''INSERT INTO campus_challenges VALUES (?,?,?,?,?)
                ON CONFLICT(browser_hash) DO UPDATE SET nonce_hash=excluded.nonce_hash,
                    address_hash=excluded.address_hash,created_at=excluded.created_at,expires=excluded.expires''',
                (digest(nonce), digest(browser), self._address_hash(env), now, now + TOKEN_SECONDS))
            self._count(db, 'started')
        headers.append(('Set-Cookie', f'{self.cookie_name}={browser}; Path=/; HttpOnly; SameSite=Lax; '
                        'Max-Age=600' + ('; Secure' if self.personal.secure else '')))
        return {'nonce': nonce, 'endpoint': self.url}

    def _decode(self, token):
        try:
            if not isinstance(token, str) or len(token) > 2048:
                raise ValueError()
            encoded, signature = token.split('.')
            if not re.fullmatch(r'[A-Za-z0-9_-]{1,1600}', encoded) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', signature):
                raise ValueError()
            expected = hmac.new(self.secret.encode(), (PURPOSE + '.' + encoded).encode(), hashlib.sha256).digest()
            supplied = base64.urlsafe_b64decode(signature + '=')
            if not hmac.compare_digest(expected, supplied):
                raise ValueError()
            payload = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
            if (set(payload) != {'v', 'nonce', 'ip', 'iat', 'exp', 'aud'} or payload['v'] != 1
                    or payload['aud'] != self.personal.origin or not isinstance(payload['ip'], str)
                    or not isinstance(payload['nonce'], str) or not re.fullmatch(r'[a-f0-9]{64}', payload['nonce'])
                    or type(payload['iat']) is not int or type(payload['exp']) is not int
                    or not 0 < payload['exp'] - payload['iat'] <= TOKEN_SECONDS
                    or payload['iat'] > self.personal.now() + 5 or payload['exp'] <= self.personal.now()):
                raise ValueError()
            ipaddress.ip_address(payload['ip'])
            return payload
        except (ValueError, TypeError, KeyError, UnicodeError):
            raise APIError(403, '网络验证凭据无效或已过期，请重试') from None

    def finish(self, env, body, networks):
        if set(body) != {'token'}:
            raise APIError(400, '请求格式无效')
        browser = self._browser(env)
        if not browser:
            raise APIError(403, '请使用发起验证的浏览器重试')
        payload = self._decode(body['token'])
        now = self.personal.now()
        with self.personal.db() as db:
            db.execute('BEGIN IMMEDIATE')
            challenge = db.execute('''SELECT * FROM campus_challenges WHERE nonce_hash=?
                AND browser_hash=? AND address_hash=? AND expires>?''',
                (digest(payload['nonce']), digest(browser), self._address_hash(env), now)).fetchone()
            if not challenge or payload['iat'] < challenge['created_at'] - 5:
                raise APIError(403, '验证已过期或已使用，请重试')
            network = match_network(payload['ip'], networks)
            db.execute('DELETE FROM campus_challenges WHERE nonce_hash=?', (digest(payload['nonce']),))
            family = 'ipv' + str(ipaddress.ip_address(payload['ip']).version)
            self._count(db, family)
            if network:
                self._count(db, 'matched_' + family)
            if network:
                # Short current-network proof is distinct from the year-long
                # browser grant. Strict mode never relies on the latter.
                db.execute('''INSERT INTO campus_current_networks VALUES (?,?,?,?,?)
                    ON CONFLICT(browser_hash) DO UPDATE SET address_hash=excluded.address_hash,
                        network=excluded.network,expires=excluded.expires,key_id=excluded.key_id''',
                    (digest(browser), self._address_hash(env), network,
                     min(payload['exp'], payload['iat'] + CURRENT_NETWORK_SECONDS), self.key_id))
            else:
                db.execute('DELETE FROM campus_current_networks WHERE browser_hash=?', (digest(browser),))
        return bool(network)
