"""Local coordinator for normal browser-based collection. No portal credentials."""
import copy
import hmac
import json
import secrets
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
from snapshot_store import complete, coverage, latest_complete, save_snapshot

TZ = ZoneInfo('Asia/Shanghai')
INTERVAL = 30 * 60
COOLDOWN = 5 * 60
LEASE = 5 * 60

class Collector:
    def __init__(self, root, now=time.time):
        self.root, self.now = Path(root), now
        self.lock = threading.RLock()
        self.changed = threading.Condition(self.lock)
        self.runtime = self.root / '.runtime'
        self.runtime.mkdir(exist_ok=True)
        token_path = self.runtime / 'collector-token'
        if not token_path.exists():
            token_path.write_text(secrets.token_urlsafe(32))
            token_path.chmod(0o600)
        self.token = token_path.read_text().strip()
        self.path = self.runtime / 'collector-state.json'
        try:
            self.state = json.loads(self.path.read_text())
        except (OSError, ValueError):
            self.state = {'status': 'waiting', 'failures': 0, 'last_success': 0,
                          'next_attempt': 0, 'message': '等待连接 Chrome 采集扩展'}
        self.seen = 0
        self.state.pop('job', None)
        if self.state['status'] == 'collecting':
            self.state.update(status='waiting', next_attempt=0, message='采集已中断，等待重新同步')
        self._save()

    def _save(self):
        pending = self.path.with_suffix('.pending')
        pending.write_text(json.dumps(self.state, ensure_ascii=False))
        pending.replace(self.path)

    def authorized(self, value):
        return hmac.compare_digest(value or '', 'Bearer ' + self.token)

    def _recover(self):
        job = self.state.get('job')
        if job and self.now() - job['started'] >= LEASE:
            self._failure('network', '浏览器采集超时，稍后重试')

    def status(self):
        with self.lock:
            self._recover()
            result = copy.deepcopy(self.state)
            result['connected'] = self.seen > 0 and self.now() - self.seen < 150
            result.pop('job', None)
            if not result['connected'] and result['status'] not in ('blocked', 'collecting'):
                result['message'] = 'Chrome 采集未连接，保留已保存课表'
            return result

    def request(self):
        with self.lock:
            self._recover()
            if self.state.get('job'):
                return 202, {'queued': True, 'collector': self.status()}
            if self.now() - self.state.get('last_success', 0) < COOLDOWN:
                return 429, {'error': '刚刚更新过课表，请五分钟后再试。'}
            if not self.status()['connected']:
                return 503, {'error': '请先连接 Chrome 采集扩展，再更新课表。'}
            self.state.update(status='waiting', next_attempt=0, message='等待浏览器同步')
            self._save()
            self.changed.notify_all()
            return 202, {'queued': True, 'collector': self.status()}

    def wait_claim(self, timeout=20):
        """Wait locally for queued/due work; never contacts the portal."""
        deadline = time.monotonic() + timeout
        with self.changed:
            while True:
                result = self.claim()
                remaining = deadline - time.monotonic()
                if result['job'] or remaining <= 0:
                    return result
                if self.state.get('job'):
                    due = self.state['job']['started'] + LEASE
                elif self.state['status'] != 'blocked':
                    due = self.state.get('next_attempt', self.now())
                else:
                    due = self.now() + remaining
                self.changed.wait(min(remaining, max(0.01, due - self.now())))

    def claim(self):
        with self.lock:
            self.seen = self.now()
            self._recover()
            if (self.state.get('job') or self.state['status'] == 'blocked'
                    or self.now() < self.state.get('next_attempt', 0)):
                return {'job': None, 'collector': self.status()}
            job = {'id': secrets.token_urlsafe(18), 'started': self.now()}
            self.state.update(job=job, status='collecting', message='正在同步课表', completed=0, total=30)
            self._save()
            return {'job': job, 'collector': self.status()}

    def progress(self, job_id, completed):
        with self.lock:
            self._recover()
            job = self.state.get('job')
            if not job or not hmac.compare_digest(job['id'], str(job_id)):
                raise ValueError('采集任务已过期')
            if type(completed) is not int or not 0 <= completed <= 30:
                raise ValueError('采集进度无效')
            self.seen = self.now()
            self.state['completed'] = max(self.state.get('completed', 0), completed)
            self._save()
            return self.status()

    def _failure(self, kind, message):
        self.state.pop('job', None)
        failures = self.state.get('failures', 0) + 1
        delay = (300, 900, 1800)[min(failures - 1, 2)]
        self.state.update(status='blocked' if kind in ('access', 'format') else 'retry',
                          failures=failures, last_attempt=self.now(),
                          next_attempt=self.now() + delay, message=message)
        self._save()

    def finish(self, job_id, snapshot=None, error=None):
        with self.lock:
            self.seen = self.now()
            self._recover()
            job = self.state.get('job')
            if not job or not hmac.compare_digest(job['id'], str(job_id)):
                raise ValueError('采集任务已过期，请等待下一次同步')
            if error:
                kind = error.get('kind', 'network')
                messages = {'access': '门户访问受限，请在 Chrome 打开门户后手动重试',
                            'format': '门户数据格式改变，已暂停自动同步',
                            'pending': '门户部分课表暂未提供，稍后自动重试；保留上次课表',
                            'network': '同步失败，稍后自动重试；保留上次课表'}
                self._failure(kind, messages.get(kind, messages['network']))
                return self.status()
            now = datetime.fromtimestamp(self.now(), TZ)
            if not complete(snapshot) or snapshot['fetched_at'][:10] != now.date().isoformat():
                self._failure('network', '采集数据不完整或已跨天，稍后重试')
                raise ValueError('数据不完整或日期失效，未替换已保存课表')
            fetched = datetime.fromisoformat(snapshot['fetched_at'])
            if fetched.tzinfo is None or abs(self.now() - fetched.timestamp()) > LEASE:
                self._failure('network', '采集时间无效，稍后重试')
                raise ValueError('采集时间无效')
            folder = self.root / 'data' / now.strftime('%Y-%m-%d_%H%M%S_%f')
            folder.mkdir(parents=True)
            # Retain only classroom data; never persist browser/session credentials.
            clean = {k: snapshot[k] for k in ('fetched_at', 'timezone', 'periods', 'queries')}
            clean['schema_version'] = snapshot.get('schema_version', 1)
            clean.update(source='https://portal.pku.edu.cn/publicQuery/#/freeClassroom',
                         transport='chrome-extension', errors=[])
            clean['queries'] = [
                {k: q[k] for k in ('date', 'day', 'building', 'rows')} for q in clean['queries']]
            for q in clean['queries']:
                q['rows'] = [{k: row[k] for k in ('room', 'cap', *[f'c{i}' for i in range(1, 13)])}
                             for row in q['rows']]
            save_snapshot(folder, clean)
            midnight = datetime.combine(now.date() + timedelta(days=1), datetime.min.time(), TZ).timestamp() + 5
            days = coverage(clean)
            partial = bool(days['missing_dates'])
            self.state.pop('job', None)
            self.state.update(status='ready', last_success=self.now(), last_attempt=self.now(),
                              next_attempt=min(self.now() + (300 if partial else INTERVAL), midnight), failures=0,
                              message=(f"已更新 {len(days['available_dates'])} 天课表；缺失日期稍后自动重试" if partial else '每 30 分钟自动同步'),
                              fetched_at=clean['fetched_at'], completed=30, total=30, **days)
            self._save()
            return self.status()
