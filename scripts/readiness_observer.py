"""One dated, read-only observation of when three public classroom days are ready.

Uses an isolated ordinary browser, never the collector profile or upload API.
Only sanitized evidence is persisted; successful rows live in memory for one scan.
"""
import argparse
import asyncio
import fcntl
import hashlib
import json
import os
import re
from datetime import date, datetime, time, timedelta
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from zoneinfo import ZoneInfo

from snapshot_store import complete

TZ = ZoneInfo('Asia/Shanghai')
BUILDINGS = ['一教', '二教', '三教', '四教', '理教', '文史', '哲学', '地学', '国关', '政管']
DAYS = ['今天', '明天', '后天']
BASE = 'https://portal.pku.edu.cn/publicQuery/'
SOCKET = '/run/pku-classrooms-collector/control.sock'
TERMINAL = {'confirmed', 'cutoff', 'access', 'format', 'budget_exhausted'}


def now():
    return datetime.now(TZ)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(',', ':')).encode()).hexdigest()


def rows_outcome(data):
    if not isinstance(data, dict) or data.get('success') is not True:
        return 'format', []
    rows = data.get('rows')
    if not isinstance(rows, list) or type(data.get('results')) is not int or data['results'] != len(rows):
        return 'format', []
    if not rows:
        return 'empty', []
    try:
        valid = (len(rows) <= 500 and len({r['room'] for r in rows}) == len(rows)
                 and all(isinstance(r['room'], str) and 0 < len(r['room']) <= 32
                         and str(r['cap']).isdigit()
                         and all(r.get(f'c{i}') in ('', '占用') for i in range(1, 13)) for r in rows))
        return ('ok', rows) if valid else ('format', [])
    except (KeyError, TypeError):
        return 'format', []


def parse_template(text):
    buildings = set(re.findall(r"changeBuilding\(\$event,'([^']+)'", text))
    periods = [{'period': i + 1, 'start': a, 'end': b} for i, (a, b) in enumerate(
        re.findall(r'第[^<]*?节(\d{2}:\d{2})—(\d{2}:\d{2})', text))]
    if buildings != set(BUILDINGS) or len(periods) != 12:
        return None
    # Use the publication validator, including ordering and valid clock values.
    sample = {'room': 'test', 'cap': '1', **{f'c{i}': '' for i in range(1, 13)}}
    snapshot = {'schema_version': 2, 'fetched_at': '2026-11-07T00:00:00+08:00',
                'periods': periods, 'queries': [dict(date='2026-11-07', building=b,
                                                   rows=[sample]) for b in BUILDINGS]}
    return periods if complete(snapshot) else None


class StopObservation(Exception):
    pass


class Observer:
    def __init__(self, directory, target, clock=now, sleep=asyncio.sleep):
        self.directory = Path(directory)
        self.target = target
        self.midnight = datetime.combine(target, time(), TZ)
        self.start = self.midnight - timedelta(minutes=5)
        self.deadline = self.midnight + timedelta(hours=12)
        self.clock, self.sleep = clock, sleep
        self.path = self.directory / 'result.json'
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        if self.path.is_symlink():
            raise ValueError('state symlink')
        if self.path.exists():
            self.state = json.loads(self.path.read_text())
            if self.state.get('target_date') != target.isoformat() or self.state.get('schema_version') != 1:
                raise ValueError('state mismatch')
        else:
            self.state = dict(schema_version=1, target_date=target.isoformat(),
                              expected_dates=[(target + timedelta(days=i)).isoformat() for i in range(3)],
                              scheduled_start=self.start.isoformat(), deadline=self.deadline.isoformat(),
                              mode='read_only_isolated_browser', publishes=False,
                              interval_seconds=60, confirmation_seconds=300, max_requests=1000,
                              result='waiting', request_count=0, sentinel=[2, '一教'],
                              observations=[], scans=[], sessions=[])

    def save(self):
        self.state['updated_at'] = self.clock().isoformat()
        pending = self.path.with_suffix('.pending')
        with open(pending, 'w', encoding='utf-8') as stream:
            json.dump(self.state, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        pending.chmod(0o600)
        pending.replace(self.path)

    def finish(self, result):
        self.state.update(result=result, finished_at=self.clock().isoformat())
        self.save()

    def guard(self):
        if self.state['result'] in TERMINAL:
            raise StopObservation()
        if self.clock() >= self.deadline:
            self.finish('cutoff')
            raise StopObservation()
        if self.state['request_count'] >= self.state['max_requests']:
            self.finish('budget_exhausted')
            raise StopObservation()

    async def wait_until(self, at):
        while self.clock() < at:
            self.guard()
            await self.sleep(min(60, (at - self.clock()).total_seconds()))

    async def request(self, browser, offset=None, building=None, phase='probe'):
        self.guard()
        started = self.clock()
        if phase != 'baseline' and started < self.midnight:
            raise ValueError('target request before midnight')
        entry = dict(sequence=self.state['request_count'] + 1, phase=phase,
                     started_at=started.isoformat(), outcome='interrupted')
        if offset is not None:
            entry.update(day=DAYS[offset], date=(started.date() + timedelta(days=offset)).isoformat(),
                         building=building)
        self.state['request_count'] += 1
        self.state['observations'].append(entry)
        self.save()  # A crash must leave an interrupted request, not a silent gap.
        if offset is None:
            record, value = await browser.template()
        else:
            record, value = await browser.query(offset, building)
        entry.update(record, finished_at=self.clock().isoformat(),
                     elapsed_ms=round((self.clock() - started).total_seconds() * 1000))
        if self.clock().date() != started.date():
            entry['outcome'], value = 'date_changed', None
        if phase != 'baseline' and entry['outcome'] == 'empty':
            self.state['last_empty_at'] = entry['finished_at']
        self.save()
        if entry['outcome'] in ('access', 'format'):
            self.finish(entry['outcome'])
            raise StopObservation()
        return entry, value

    async def scan(self, browser, phase):
        started = self.clock().isoformat()
        first_sequence = self.state['request_count'] + 1
        queries = []
        # Always read all 30 anew. Never combine yesterday/earlier probe rows.
        for offset in (2, 0, 1):
            for building in BUILDINGS:
                entry, rows = await self.request(browser, offset, building, phase)
                if entry['outcome'] != 'ok':
                    self.state['sentinel'] = [offset, building]
                    scan = dict(phase=phase, started_at=started, finished_at=self.clock().isoformat(),
                                complete=False, first_sequence=first_sequence,
                                last_sequence=self.state['request_count'], failed_outcome=entry['outcome'],
                                failed_date=entry['date'], failed_building=building)
                    self.state['scans'].append(scan)
                    self.state['retry_after_seconds'] = entry.get('retry_after_seconds', 0)
                    self.save()
                    return None
                queries.append(dict(date=entry['date'], building=building, rows=rows))
                await self.sleep(1)
        snapshot = dict(schema_version=1, fetched_at=started, periods=self.state['periods'], queries=queries)
        self.guard()
        valid = (complete(snapshot) and len(queries) == 30
                 and sorted({q['date'] for q in queries}) == self.state['expected_dates'])
        scan = dict(phase=phase, started_at=started, finished_at=self.clock().isoformat(),
                    complete=valid, first_sequence=first_sequence, last_sequence=self.state['request_count'],
                    dates=self.state['expected_dates'], query_count=len(queries),
                    rooms_by_date={d: sum(len(q['rows']) for q in queries if q['date'] == d)
                                   for d in self.state['expected_dates']},
                    snapshot_sha256=digest(snapshot))
        self.state['scans'].append(scan)
        self.save()
        if not valid:
            self.finish('format')
            raise StopObservation()
        return scan

    def defer(self, seconds):
        self.state['next_probe_at'] = (self.clock() + timedelta(seconds=seconds)).isoformat()
        self.save()

    async def cycle(self, browser):
        self.guard()
        candidate = self.state.get('confirmation_candidate')
        if candidate:
            await self.wait_until(datetime.fromisoformat(candidate['finished_at']) + timedelta(seconds=300))
            scan = await self.scan(browser, 'confirmation')
            if scan:
                self.state['confirmed_pair'] = [candidate, scan]
                self.finish('confirmed')
                return
            self.state.pop('confirmation_candidate', None)
            self.state['confirmation_failures'] = self.state.get('confirmation_failures', 0) + 1
            self.defer(max(60, self.state.pop('retry_after_seconds', 0)))
            return
        entry, _ = await self.request(browser, *self.state['sentinel'])
        if entry['outcome'] == 'ok':
            await self.sleep(1)
            scan = await self.scan(browser, 'full_scan')
            if scan:
                scan['last_empty_before_scan'] = self.state.get('last_empty_at')
                self.state.setdefault('first_complete', dict(scan))
                self.state['confirmation_candidate'] = dict(scan)
                self.defer(300)
                return
        delay = max(60, entry.get('retry_after_seconds', 0), self.state.pop('retry_after_seconds', 0))
        self.defer(delay)

    async def run(self, browser, collector_status):
        try:
            self.guard()
            self.state['sessions'].append(dict(started_at=self.clock().isoformat(),
                                               previous_update=self.state.get('updated_at')))
            self.save()
            await self.wait_until(self.start)
            if self.clock() < self.midnight and not self.state.get('baseline_done'):
                await self.request(browser, 2, '一教', 'baseline')
                self.state['baseline_done'] = True
                self.save()
            await self.wait_until(self.midnight)
            # The formal scheduler polls every five seconds; allow it to take the first turn.
            await self.wait_until(self.midnight + timedelta(seconds=10))
            self.state['result'] = 'observing'
            self.save()
            while self.state['result'] not in TERMINAL:
                self.guard()
                await self.wait_until(datetime.fromisoformat(self.state.get('next_probe_at', self.clock().isoformat())))
                # Let the formal midnight batch finish, without touching its page or profile.
                status = await collector_status()
                if status != 'idle':
                    self.state.setdefault('deferrals', []).append(dict(at=self.clock().isoformat(), reason=status))
                    self.defer(60)
                    continue
                if not self.state.get('periods'):
                    entry, periods = await self.request(browser, phase='template')
                    if entry['outcome'] != 'ok':
                        self.defer(max(60, entry.get('retry_after_seconds', 0)))
                        continue
                    self.state['periods'] = periods
                    self.save()
                await self.cycle(browser)
        except StopObservation:
            pass


async def collector_status():
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_unix_connection(SOCKET), 2)
        try:
            writer.write(b'{"action":"status"}\n')
            await writer.drain()
            data = json.loads(await asyncio.wait_for(reader.readline(), 2))
            if data.get('status') == 'login':
                return 'collector_login'
            return 'collector_running' if data.get('running') else 'idle'
        finally:
            writer.close()
            await writer.wait_closed()
    except Exception:
        return 'collector_status_unavailable'


class PublicBrowser:
    def __init__(self, page):
        self.page = page

    async def get(self, path, as_json=True):
        response = None
        def remember_response(value):
            nonlocal response
            if value.request.is_navigation_request() and value.frame == self.page.main_frame:
                response = value
        self.page.on('response', remember_response)
        try:
            try:
                response = await self.page.goto(BASE + path, wait_until='commit', timeout=15000)
            except Exception:
                # Chromium may reject navigation for an empty 403/429 body, after headers arrived.
                # Keep that HTTP evidence instead of mislabelling it as a transport failure.
                if response is None or response.status < 400:
                    raise
            if response is None:
                return dict(outcome='network', transport_error='no_response'), None
            code = response.status
            record = dict(http_status=code)
            url = urlsplit(response.url)
            if code in (401, 403) or url.hostname != 'portal.pku.edu.cn' or not url.path.startswith('/publicQuery/'):
                return dict(record, outcome='access'), None
            if code == 429:
                retry = response.headers.get('retry-after', '')
                return dict(record, outcome='rate_limited', retry_after_seconds=max(300, min(int(retry), 3600))
                            if retry.isdigit() else 300), None
            if code != 200:
                return dict(record, outcome='network', transport_error='http_error'), None
            if as_json and 'json' not in response.headers.get('content-type', '').lower():
                return dict(record, outcome='access', transport_error='non_json_response'), None
            value = await asyncio.wait_for(response.json() if as_json else response.text(), 10)
            return dict(record, outcome='ok'), value
        except Exception as exc:
            if 'TargetClosed' in type(exc).__name__:
                raise
            if isinstance(exc, json.JSONDecodeError):
                return dict(outcome='format', http_status=response.status if response else None), None
            error = 'timeout' if 'Timeout' in type(exc).__name__ else 'request_failed'
            return dict(outcome='network', transport_error=error,
                        http_status=response.status if response else None), None
        finally:
            self.page.remove_listener('response', remember_response)

    async def query(self, offset, building):
        record, value = await self.get('classroomQuery/retrClassRoomFree.do?' +
                                      urlencode(dict(buildingName=building, time=DAYS[offset])))
        if record['outcome'] != 'ok':
            return record, None
        outcome, rows = rows_outcome(value)
        record.update(outcome=outcome, row_count=len(rows), valid_12_periods=outcome == 'ok')
        if outcome == 'ok':
            record['rows_sha256'] = digest(rows)
        return record, rows

    async def template(self):
        record, value = await self.get('app/view/freeClassroom/freeClassroom.html?_v=20240918', False)
        if record['outcome'] != 'ok':
            return record, None
        periods = parse_template(value)
        record.update(outcome='ok' if periods else 'format', template_sha256=digest(value))
        return record, periods


async def main_async(args):
    from playwright.async_api import async_playwright
    observer = Observer(args.state_dir, date.fromisoformat(args.target_date))
    if not args.smoke:
        try:
            observer.guard()
        except StopObservation:
            return
        await observer.wait_until(observer.start)
    async with async_playwright() as playwright:
        if args.smoke:
            print('{"stage":"launch"}', flush=True)
        browser = await playwright.chromium.launch(executable_path=playwright.chromium.executable_path,
                                                   headless=True, chromium_sandbox=True,
                                                   args=['--disable-dev-shm-usage'], timeout=30000)
        try:
            if args.smoke:
                print('{"stage":"context"}', flush=True)
            context = await browser.new_context(locale='zh-CN', timezone_id='Asia/Shanghai',
                                                extra_http_headers={'Cache-Control': 'no-cache'})
            # No image/script/favicon subrequests; this observer only reads the two documents.
            async def documents_only(route):
                if route.request.is_navigation_request() and route.request.method == 'GET':
                    await route.continue_()
                else:
                    await route.abort()
            await context.route('**/*', documents_only)
            page = await context.new_page()
            # Disable the browser cache without changing the upstream API or production context.
            cdp = await context.new_cdp_session(page)
            await cdp.send('Network.enable')
            await cdp.send('Network.setCacheDisabled', {'cacheDisabled': True})
            adapter = PublicBrowser(page)
            if args.smoke:
                print('{"stage":"template"}', flush=True)
                template, _ = await adapter.template()
                await asyncio.sleep(1)
                print('{"stage":"query"}', flush=True)
                query, _ = await adapter.query(0, '一教')
                print(json.dumps(dict(at=now().isoformat(), mode='smoke_no_publication',
                                      collector=await collector_status(), template=template, query=query),
                                 ensure_ascii=False))
                if template['outcome'] != 'ok' or query['outcome'] != 'ok':
                    raise RuntimeError('smoke_failed')
            else:
                await observer.run(adapter, collector_status)
        finally:
            await asyncio.wait_for(browser.close(), 10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target-date', required=True)
    parser.add_argument('--state-dir', required=True, type=Path)
    parser.add_argument('--smoke', action='store_true', help='Two read-only checks now; no overnight state changes')
    args = parser.parse_args()
    os.umask(0o077)
    args.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(args.state_dir / 'observer.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            asyncio.run(main_async(args))
        except Exception as exc:
            # Exceptions may contain response bodies or authentication URLs: never print them.
            print(json.dumps(dict(result='observer_error', error_type=type(exc).__name__, at=now().isoformat())))
            raise SystemExit(1)


if __name__ == '__main__':
    main()
