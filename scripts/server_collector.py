"""Dedicated server browser. No passwords, cookie exports, or public control API."""
import argparse
import asyncio
import contextlib
import fcntl
import hashlib
import json
import os
import signal
import socket
import sys
from datetime import datetime, timedelta
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler
from zoneinfo import ZoneInfo

from snapshot_store import BUILDINGS, complete, coverage
from reservation_collector import (
    DAILY_HOURS, SpaceAccessDenied, SpaceLoginRequired, SpaceRedirectIncomplete,
    PANEL, capture_reservations, enter_space, reservation_due_at, space_page,
)

TZ = ZoneInfo('Asia/Shanghai')
DAILY_COLLECTION_TIME = (2, 10)
PORTAL = 'https://portal.pku.edu.cn/publicQuery/#/freeClassroom'
UPLOAD = 'http://127.0.0.1:8792/api/mobile/upload'
COLLECTION_POLICY = {'maxAttempts': 4, 'maxDurationMs': 180000, 'requireAllDates': True}
MAX_QUERY_RECORDS = 30 * COLLECTION_POLICY['maxAttempts']
MESSAGES = {
    'idle': '试运行已准备好，尚未启用每日采集',
    'collecting': '正在采集课表', 'ready': '采集及上传成功',
    'partial': '历史批次仅有部分日期；新批次取齐三天后发布',
    'access': '需要在服务器浏览器中重新登录或处理验证',
    'format': '门户数据格式异常，已暂停；请检查采集程序',
    'network': '本轮网络或浏览器异常，保留原课表',
    'pending': '本轮重试后仍未取齐三天课表，未发布，保留原课表',
    'upload': '上传失败，原课表未被替换',
    'login': '人工登录模式，定时采集暂停',
}
BOOKING_MESSAGES = {
    'idle': '预约采集尚未运行', 'collecting': '正在读取北大空间',
    'ready': '预约时段已同步', 'access': '北大空间需要重新登录，保留上次预约数据',
    'redirect': '北大空间页面跳转未完成，保留上次预约数据',
    'denied': '北大空间拒绝访问，保留上次预约数据',
    'format': '教室目录或时段不匹配，保留上次预约数据',
    'network': '未取齐预约时段，保留上次预约数据',
    'upload': '预约上传未完成，保留上次预约数据',
    'login': '正在登录北大空间',
}


def now():
    return datetime.now(TZ)


async def start_playwright():
    # Import and start the driver only when a browser is needed.
    from playwright.async_api import async_playwright
    return await async_playwright().start()


def safe_query_record(value):
    """Allow only fixed classroom identifiers, timing and numeric response metadata."""
    if not isinstance(value, dict):
        return None
    if (not isinstance(value.get('building'), str) or value.get('building') not in BUILDINGS
            or value.get('day') not in ('今天', '明天', '后天')
            or value.get('outcome') not in ('ok', 'empty', 'network', 'access', 'format')):
        return None
    try:
        day = datetime.strptime(value['date'], '%Y-%m-%d').date().isoformat()
        requested = datetime.fromisoformat(value['requested_at'])
        if requested.tzinfo is None:
            return None
    except (KeyError, TypeError, ValueError):
        return None
    record = {k: value[k] for k in ('building', 'day', 'outcome')}
    record.update(date=day, requested_at=requested.astimezone(TZ).isoformat())
    for key, maximum in [('http_status', 599), ('reported_results', 100000),
                         ('row_count', 100000), ('elapsed_ms', 300000),
                         ('request_attempt', COLLECTION_POLICY['maxAttempts'])]:
        number = value.get(key)
        if type(number) is int and 0 <= number <= maximum:
            record[key] = number
    if value.get('transport_error') in ('timeout', 'aborted', 'request_failed'):
        record['transport_error'] = value['transport_error']
    try:
        at = datetime.fromisoformat(value.get('response_date', '').replace('Z', '+00:00'))
        if at.tzinfo is not None:
            record['response_date'] = at.astimezone(TZ).isoformat()
    except (TypeError, ValueError, AttributeError):
        pass
    return record


def due_at(state, at):
    """One daily batch; retries of missing queries happen inside that batch."""
    if not state.get('enabled') or state.get('status') in ('access', 'format', 'login'):
        return None
    at = at.astimezone(TZ)
    planned = at.replace(hour=DAILY_COLLECTION_TIME[0], minute=DAILY_COLLECTION_TIME[1],
                         second=0, microsecond=0)
    if state.get('cycle_date') != at.date().isoformat() or not state.get('attempts'):
        return planned
    return planned + timedelta(days=1)


class UploadFailure(ValueError):
    def __init__(self, retryable):
        super().__init__('upload')
        self.retryable = retryable


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def upload(snapshot, token_path):
    """Use the existing API's lock, sanitization and newer-snapshot protection."""
    key = token_path.read_text().strip()
    req = Request(UPLOAD, data=json.dumps(snapshot).encode(), method='POST',
                  headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
    try:
        with build_opener(NoRedirect()).open(req, timeout=20) as response:
            result = json.load(response)
            if result.get('ok') is not True:
                raise UploadFailure(False)
    except HTTPError as error:
        if error.code != 409:
            raise UploadFailure(error.code == 429 or error.code >= 500) from None
        result = json.load(error)
        if result.get('already_newer') is not True:
            raise UploadFailure(False)
        result['skipped'] = True
    except OSError:
        raise UploadFailure(True) from None
    except (ValueError, TypeError, AttributeError):
        raise UploadFailure(False) from None
    return result


class Worker:
    def __init__(self, state_dir, socket_path, core_path, token_path):
        self.directory = state_dir
        self.socket_path = socket_path
        self.core = core_path.read_text()
        self.token_path = token_path
        self.path = state_dir / 'state.json'
        self.state = {'enabled': False, 'status': 'idle', 'attempts': 0}
        if self.path.exists():
            # Corrupted state must not silently turn into a new collection schedule.
            self.state.update(json.loads(self.path.read_text()))
        self.bookings = self.state.setdefault('reservations', {'enabled': False, 'status': 'idle'})
        self.task = None
        self.page = None
        self.context = None
        self.playwright = None
        self.lock = asyncio.Lock()
        self.stop = asyncio.Event()
        self.diagnostic = None
        self.diagnostic_path = None

    def save(self):
        self.state['updated_at'] = now().isoformat()
        pending = self.path.with_suffix('.pending')
        pending.write_text(json.dumps(self.state, ensure_ascii=False, indent=2))
        pending.chmod(0o600)
        pending.replace(self.path)

    def status(self):
        state = dict(self.state)
        state['diagnostics_version'] = 2
        state['collection_policy'] = dict(COLLECTION_POLICY)
        state['schedule'] = 'daily_single_batch'
        state['schedule_time'] = '%02d:%02d' % DAILY_COLLECTION_TIME
        state['schedule_timezone'] = str(TZ)
        state['message'] = MESSAGES.get(state['status'], '查看服务状态')
        at = now()
        due = None if self.bookings['status'] == 'login' else due_at(state, at)
        state['next_attempt'] = due.isoformat() if due else None
        booking_due = self.next_reservation(at)
        state['reservations'] = {
            **self.bookings,
            'message': BOOKING_MESSAGES.get(self.bookings['status'], ''),
            'schedule_times': [state['schedule_time'], *(f'{hour:02d}:00' for hour in DAILY_HOURS)],
            'next_attempt': booking_due.isoformat() if booking_due else None,
        }
        state['running'] = bool(self.task and not self.task.done())
        state['browser_mode'] = 'on_demand'
        state['browser_open'] = bool(self.context and self.page and not self.page.is_closed())
        return state

    def next_reservation(self, at):
        if self.state['status'] == 'login':
            return None
        return reservation_due_at(self.bookings, at, DAILY_COLLECTION_TIME)

    async def ensure_browser(self):
        if self.context and self.page and not self.page.is_closed():
            return
        await self.close_browser()
        if self.stop.is_set():
            raise RuntimeError('Browser cleanup requires service restart')
        try:
            self.playwright = await start_playwright()
            self.context = await self.playwright.chromium.launch_persistent_context(
                str(self.directory/'profile'), headless=False, chromium_sandbox=True,
                locale='zh-CN', timezone_id='Asia/Shanghai',
                viewport={'width': 1280, 'height': 900},
                args=['--disable-dev-shm-usage', '--start-maximized'])
            self.page = self.context.pages[0] if self.context.pages else await self.context.new_page()
            await self.page.expose_function('pkuProgress', self.progress)
            await self.page.expose_function('pkuQueryResult', self.query_result)
        except BaseException:
            await self.close_browser()
            raise

    async def close_browser(self):
        context, playwright = self.context, self.playwright
        self.context = self.page = self.playwright = None
        # Close the context first so Chromium flushes the existing private profile.
        # A failed cleanup exits the worker; systemd clears its process group.
        for resource, method in ((context, 'close'), (playwright, 'stop')):
            if resource is not None:
                try:
                    await asyncio.wait_for(getattr(resource, method)(), timeout=10)
                except Exception:
                    print('浏览器资源释放未完成，将重启采集服务清理进程。', flush=True)
                    self.stop.set()

    def start_collection(self, trigger='manual'):
        if self.task and not self.task.done():
            return
        at = now()
        if self.state.get('cycle_date') != at.date().isoformat():
            self.state.update(cycle_date=at.date().isoformat(), attempts=0,
                              cycle_started=at.isoformat(), full_day=False)
        # Manual retries after a successful day do not change the daily schedule.
        self.state.update(status='collecting', completed=0, total=30,
                          attempts=self.state.get('attempts', 0)+1,
                          last_attempt=at.isoformat(), trigger=trigger, full_day=False)
        self.save()
        self.task = asyncio.create_task(self.collect())

    async def progress(self, value):
        if type(value) is int and 0 <= value <= 30:
            self.state['completed'] = value
            self.save()

    def save_diagnostic(self):
        try:
            self.diagnostic_path.parent.mkdir(mode=0o700, exist_ok=True)
            pending = self.diagnostic_path.with_suffix('.pending')
            pending.write_text(json.dumps(self.diagnostic, ensure_ascii=False, indent=2))
            pending.chmod(0o600)
            pending.replace(self.diagnostic_path)
        except OSError:
            # An unavailable diagnostic directory must not prevent publication.
            self.state['diagnostics_error'] = '诊断记录写入失败'

    async def query_result(self, value):
        if self.diagnostic is None or len(self.diagnostic['queries']) >= MAX_QUERY_RECORDS:
            return
        record = safe_query_record(value)
        if record is None:
            return
        self.diagnostic['queries'].append(record)
        self.state['request_count'] = len(self.diagnostic['queries'])
        self.state['retry_count'] += int(record.get('request_attempt', 1) > 1)
        self.state['query_issues'] = [q for q in self.state['query_issues']
                                    if (q['date'], q['building']) != (record['date'], record['building'])]
        if record['outcome'] != 'ok':
            self.state['query_issues'].append(record)
        self.save_diagnostic()

    async def publish(self, snapshot, *, progress=None):
        """Retry the same validated snapshot without collecting it again."""
        if progress is None:
            progress = self.state
        for attempt in range(3):
            progress['upload_attempts'] = attempt + 1
            try:
                return await asyncio.to_thread(upload, snapshot, self.token_path)
            except UploadFailure as error:
                if not error.retryable or attempt == 2:
                    raise
                await asyncio.sleep((2, 5)[attempt])

    def start_reservations(self, trigger='manual'):
        at = now()
        # Reserve the slot before launching, so a restart cannot replay a burst.
        state = self.bookings
        state.update(status='collecting', last_attempt=at.isoformat(), trigger=trigger,
                     completed=0, total=0, upload_attempts=0)
        due = reservation_due_at({**state, 'enabled': True}, at, DAILY_COLLECTION_TIME)
        if due and due <= at:
            state['last_slot'] = due.isoformat()
        self.save()
        self.task = asyncio.create_task(self.collect_reservations())

    async def collect_reservations(self):
        state = self.bookings
        def progress(completed, total):
            state.update(completed=completed, total=total)
        kind = 'network'
        try:
            # Close Chromium before publishing. Portal and reservation tasks
            # share one lock and one profile, but keep independent results.
            try:
                await self.ensure_browser()
                snapshot = await asyncio.wait_for(
                    capture_reservations(self.page, now(), progress), timeout=240)
            finally:
                await self.close_browser()
            kind = 'upload'
            uploaded = await self.publish(snapshot, progress=state)
            days = snapshot['rooms'][0]['days']
            state.update(last_success=now().isoformat(), fetched_at=snapshot['fetched_at'],
                         upload_skipped=bool(uploaded.get('skipped')), days=len(days),
                         through=days[-1]['date'], slots=len(snapshot['slots']) * len(days) * len(snapshot['rooms']))
            kind = 'ready'
        except SpaceLoginRequired:
            kind = 'access'
        except SpaceAccessDenied:
            kind = 'denied'
        except SpaceRedirectIncomplete:
            kind = 'redirect'
        except UploadFailure:
            kind = 'upload'
        except (KeyError, TypeError, ValueError):
            kind = 'format'
        except Exception:
            # Authentication redirects and raw page errors must stay private.
            pass
        finally:
            state.update(status=kind, finished_at=now().isoformat())
            self.save()
            print(BOOKING_MESSAGES[kind], state['trigger'], '已读取', state['completed'], '间', flush=True)

    async def collect(self):
        try:
            await self.collect_batch()
        finally:
            await self.close_browser()

    async def collect_batch(self):
        kind = 'network'
        at = now()
        self.diagnostic = {'version': 2, 'started_at': at.isoformat(),
                           'trigger': self.state.get('trigger', 'manual'),
                           'attempt': self.state.get('attempts', 0),
                           'policy': dict(COLLECTION_POLICY),
                           'core_sha256': hashlib.sha256(self.core.encode()).hexdigest(),
                           'queries': []}
        self.diagnostic_path = self.directory/'diagnostics'/at.strftime('%Y-%m-%d_%H%M%S_%f.json')
        self.state['diagnostics_file'] = str(self.diagnostic_path.relative_to(self.directory))
        self.state['query_issues'] = []
        self.state.update(request_count=0, retry_count=0, upload_attempts=0, full_day=False)
        self.state.pop('diagnostics_error', None)
        self.save_diagnostic()
        try:
            # Manual login keeps its browser until this batch; all launches reuse
            # the same on-disk profile without exporting cookies or credentials.
            await self.ensure_browser()
            for attempt in range(3):
                self.state['navigation_attempts'] = attempt + 1
                try:
                    response = await self.page.goto(PORTAL, wait_until='domcontentloaded', timeout=15000)
                    break
                except Exception:
                    if attempt == 2:
                        raise
                    await asyncio.sleep((2, 5)[attempt])
            url = urlsplit(self.page.url)
            if (response and response.status in (401, 403)) or url.hostname != 'portal.pku.edu.cn' or not url.path.startswith('/publicQuery/'):
                kind = 'access'
                return
            expression = 'async () => {' + self.core + '''
              try { return {snapshot: await PKUCollector.collect(
                n => window.pkuProgress(n), q => window.pkuQueryResult(q), POLICY)}; }
              catch(e) { return {kind: e.kind || 'network'}; }
            }'''.replace('POLICY', json.dumps(COLLECTION_POLICY))
            result = await asyncio.wait_for(self.page.evaluate(expression), timeout=240)
            if 'snapshot' not in result:
                kind = result.get('kind', 'network')
                if kind not in ('access', 'format', 'network', 'pending'):
                    kind = 'network'
                return
            snapshot = result['snapshot']
            if not complete(snapshot):
                kind = 'format'
                return
            days = coverage(snapshot)
            if days['missing_dates']:
                kind = 'pending'
                return
            # Freshness and current Beijing date are checked again by the upload API.
            kind = 'upload'
            uploaded = await self.publish(snapshot)
            kind = 'ready'
            self.state.update(last_success=now().isoformat(), fetched_at=snapshot['fetched_at'],
                              full_day=True, completed=30, upload_skipped=bool(uploaded.get('skipped')),
                              **days)
            # Only an actual accepted upload proves the end-to-end deployment gate.
            if not uploaded.get('skipped'):
                self.state['verified_upload_date'] = now().date().isoformat()
        except asyncio.CancelledError:
            raise
        except Exception:
            # Never persist raw browser exceptions: they can contain authentication URLs.
            pass
        finally:
            self.state['status'] = kind
            latest = {(q['date'], q['building']): q for q in self.diagnostic['queries']}
            expected_dates = [(at.date() + timedelta(days=i)).isoformat() for i in range(3)]
            unresolved = []
            for day in expected_dates:
                for building in sorted(BUILDINGS):
                    record = latest.get((day, building))
                    if not record or record['outcome'] != 'ok':
                        unresolved.append(record or {'date': day, 'building': building,
                                                     'outcome': 'not_attempted'})
            missing = sorted({q['date'] for q in unresolved})
            if kind == 'ready':
                unresolved, missing = [], []
            self.state.update(unresolved_queries=unresolved,
                              attempt_missing_dates=missing,
                              attempt_available_dates=[d for d in expected_dates if d not in missing])
            self.diagnostic.update(finished_at=now().isoformat(), result=kind)
            self.diagnostic.update(upload_attempts=self.state['upload_attempts'],
                                   navigation_attempts=self.state.get('navigation_attempts', 0),
                                   retry_count=self.state['retry_count'],
                                   unresolved_queries=unresolved,
                                   available_dates=self.state['attempt_available_dates'],
                                   missing_dates=missing)
            if kind == 'ready':
                self.diagnostic.update(fetched_at=self.state['fetched_at'],
                                       available_dates=self.state['available_dates'],
                                       missing_dates=self.state['missing_dates'],
                                       upload_skipped=self.state['upload_skipped'])
            self.save_diagnostic()
            self.save()
            print(MESSAGES[kind], flush=True)

    async def command(self, action):
        async with self.lock:
            running = self.task and not self.task.done()
            if action == 'status':
                result = self.status()
                # The desktop helper may finish a manual sign-in only after the
                # normal room list appears. Never inspect the identity page.
                if self.bookings['status'] == 'login' and result['browser_open']:
                    ready = False
                    with contextlib.suppress(Exception):
                        if space_page(self.page.url) == 'space':
                            ready = await asyncio.wait_for(self.page.locator(PANEL).first.is_visible(), 2)
                    result['reservations']['room_list_visible'] = ready
                return result
            if action in ('enable-reservations', 'disable-reservations'):
                self.bookings['enabled'] = action == 'enable-reservations'
                self.save()
                return self.status()
            if self.bookings['status'] == 'login' and action != 'finish-reservations':
                return {'error': '请先使用 finish-reservations 结束北大空间登录'}
            if action in ('run-reservations', 'login-reservations', 'finish-reservations'):
                if running or self.state['status'] == 'login':
                    return {'error': '请等待当前采集或门户登录结束'}
                if action == 'finish-reservations' and self.bookings['status'] != 'login':
                    return {'error': '本次登录已结束，无需重复采集'}
                if action == 'login-reservations':
                    self.bookings.update(status='login', login_at=now().isoformat())
                    self.save()
                    try:
                        await self.ensure_browser()
                        await enter_space(self.page, interactive=True)
                    except Exception:
                        return {**self.status(), 'notice': '请在远程画面确认北大空间登录状态'}
                else:
                    self.start_reservations('login_recovery' if action == 'finish-reservations' else 'manual')
            elif action == 'login':
                if running:
                    return {'error': '正在采集，请等待本次结束后再打开登录画面'}
                self.state['status'] = 'login'
                self.save()
                # Stop any timed-out page script before handing control to the user.
                try:
                    await self.ensure_browser()
                    await self.page.goto(PORTAL, wait_until='domcontentloaded', timeout=45000)
                except Exception:
                    return {**self.status(), 'notice': '门户页面打开失败；已保持人工模式，可通过远程画面查看'}
            elif action in ('run', 'finish-login'):
                if running:
                    return {'error': '已有采集任务，无需重复运行'}
                if action == 'run' and self.state['status'] == 'login':
                    return {'error': '请先使用 finish-login 结束人工登录'}
                self.start_collection('login_recovery' if action == 'finish-login' else 'manual')
            elif action == 'enable':
                if self.state.get('verified_upload_date') != now().date().isoformat():
                    return {'error': '请先完成今天的一次真实采集及上传，再启用每日定时任务'}
                if running or self.state['status'] in ('login', 'access', 'format'):
                    return {'error': '请先完成登录及采集检查'}
                self.state['enabled'] = True
                self.save()
            elif action == 'disable':
                self.state['enabled'] = False
                self.save()
            else:
                return {'error': '未知命令'}
            return self.status()

    async def schedule(self, at):
        if self.task and not self.task.done():
            return
        if self.bookings['status'] == 'login':
            # Do not block tomorrow's portal capture if the viewer is abandoned.
            if at >= datetime.fromisoformat(self.bookings['login_at']) + timedelta(minutes=30):
                self.bookings['status'] = 'access'
                await self.close_browser()
                self.save()
            return
        due = due_at(self.state, at)
        booking_due = self.next_reservation(at)
        if due and at >= due:
            self.start_collection('scheduled')
        elif booking_due and at >= booking_due:
            self.start_reservations('scheduled')

    async def client(self, reader, writer):
        try:
            raw = await asyncio.wait_for(reader.readline(), timeout=5)
            action = json.loads(raw)['action']
            result = await self.command(action)
            writer.write((json.dumps(result, ensure_ascii=False)+'\n').encode())
            await writer.drain()
        except Exception:
            writer.write(b'{"error":"control request failed"}\n')
            with contextlib.suppress(Exception):
                await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    async def serve(self):
        self.socket_path.unlink(missing_ok=True)
        server = await asyncio.start_unix_server(self.client, path=str(self.socket_path), limit=4096)
        self.socket_path.chmod(0o600)
        # Preserve blocked/login state across restarts; otherwise recheck due work.
        if self.state['status'] == 'collecting':
            self.state['status'] = 'network'
        if self.bookings['status'] in ('collecting', 'login'):
            self.bookings['status'] = 'network' if self.bookings['status'] == 'collecting' else 'access'
        try:
            self.save()
            async with server:
                if self.state['status'] == 'login':
                    await self.command('login')
                while not self.stop.is_set():
                    async with self.lock:
                        await self.schedule(now())
                    try:
                        await asyncio.wait_for(self.stop.wait(), timeout=5)
                    except asyncio.TimeoutError:
                        pass
        finally:
            try:
                if self.task and not self.task.done():
                    self.task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await self.task
            finally:
                await self.close_browser()
                self.socket_path.unlink(missing_ok=True)


def control(path, action):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(55)
        client.connect(str(path))
        client.sendall((json.dumps({'action': action})+'\n').encode())
        with client.makefile('r') as stream:
            result = json.loads(stream.readline())
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if 'error' in result else 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['serve', 'status', 'run', 'login', 'finish-login', 'enable', 'disable',
        'run-reservations', 'enable-reservations', 'disable-reservations', 'login-reservations', 'finish-reservations'])
    parser.add_argument('--state-dir', type=Path, default=Path('/var/lib/pku-classrooms-collector'))
    parser.add_argument('--socket', type=Path, default=Path('/run/pku-classrooms-collector/control.sock'))
    parser.add_argument('--core', type=Path, default=Path(__file__).with_name('collector-core.js'))
    args = parser.parse_args()
    if args.action != 'serve':
        return control(args.socket, args.action)
    os.umask(0o077)
    args.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (args.state_dir/'worker.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        token = Path(os.environ['CREDENTIALS_DIRECTORY'])/'upload-token'
        worker = Worker(args.state_dir, args.socket, args.core, token)

        async def start():
            loop = asyncio.get_running_loop()
            for sig in (signal.SIGINT, signal.SIGTERM):
                loop.add_signal_handler(sig, worker.stop.set)
            await worker.serve()
        asyncio.run(start())
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        # No Playwright stack traces or authenticated URLs in logs.
        print('采集服务未完成操作（'+type(error).__name__+'）。请检查服务、浏览器依赖及状态文件。', file=sys.stderr)
        sys.exit(1)
