"""Summarize site visits without storing request identifiers in the dashboard."""

import argparse
import fcntl
import gzip
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import tempfile
from collections import Counter, defaultdict
from contextlib import ExitStack, contextmanager
from datetime import date as calendar_date, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

from traffic_store import TrafficStore

TZ = ZoneInfo('Asia/Shanghai')
ENTRY_POINTS = {
    '/app.mjs': ('home', {'/', '/index.html'}),
    '/my/my.mjs': ('timetable', {'/my/', '/my/index.html'}),
}
LOG_NAME = re.compile(r'access\.log(?:\.\d+(?:\.gz)?)?')
LOG_LINE = re.compile(
    r'^(?P<address>\S+) \S+ \S+ \[(?P<stamp>[^\]]+)\] '
    r'"(?P<request>[^"]*)" (?P<status>\d{3}) \S+ '
    r'"(?P<referrer>[^"]*)" "(?P<agent>[^"]*)"'
)
AUTOMATED_AGENT = re.compile(
    r'bot\b|spider|crawler|headless|lighthouse|playwright|selenium|slurp|uptime',
    re.IGNORECASE,
)
ACTION_PATHS = {
    ('POST', '/api/me/courses'): 'course_add',
    ('PATCH', '/api/me/preferences'): 'preference_save',
    ('POST', '/api/auth/login'): 'login',
}
COURSE_PATH = re.compile(r'/api/me/courses/[a-f0-9]{32}')
ACTION_NAMES = ('course_add', 'course_edit', 'course_delete', 'preference_save', 'login')


def load_history(path):
    """Derived, private first-seen index; no changes to request logging."""
    try:
        state = json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {'version': 1, 'key': secrets.token_hex(32), 'first_seen': {}, 'since': None}
    if (not isinstance(state, dict) or state.get('version') != 1
            or not isinstance(state.get('key'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', state['key'])
            or not isinstance(state.get('first_seen'), dict)):
        raise ValueError('Invalid source history; refusing to reset first-seen dates')
    for key, date in state['first_seen'].items():
        if not re.fullmatch(r'[a-f0-9]{64}', key) or not isinstance(date, str):
            raise ValueError('Invalid first-seen record')
        if calendar_date.fromisoformat(date).isoformat() != date:
            raise ValueError('Invalid first-seen date')
    earliest = min(state['first_seen'].values(), default=None)
    if state.get('since') != earliest:
        raise ValueError('Invalid source-history start date')
    return state


def source_key(state, address, agent):
    return hmac.new(bytes.fromhex(state['key']), (address + '\0' + agent).encode(),
                    hashlib.sha256).hexdigest()


def report_dates(today):
    return [(today - timedelta(days=offset)).isoformat() for offset in range(7, -1, -1)]


@contextmanager
def open_logs(paths):
    """Pin files before reading, so a concurrent rename does not read one twice."""
    with ExitStack() as stack:
        streams, seen = [], set()
        names = {p.name for p in paths}
        for path in paths:
            # logrotate may briefly keep both access.log.N and its compressed copy.
            if path.suffix == '.gz' and path.with_suffix('').name in names:
                continue
            raw = stack.enter_context(path.open('rb'))
            stat = os.fstat(raw.fileno())
            identity = (stat.st_dev, stat.st_ino)
            if identity in seen:
                continue
            seen.add(identity)
            data = gzip.GzipFile(fileobj=raw) if path.suffix == '.gz' else raw
            streams.append(stack.enter_context(io.TextIOWrapper(data, encoding='utf-8', errors='replace')))
        yield streams


def collect_traffic(log_directory, host, now, history=None, store=None):
    now = now.astimezone(TZ)
    dates = report_dates(now.date())
    history = history if history is not None else {
        'version': 1, 'key': secrets.token_hex(32), 'first_seen': {}, 'since': None,
    }
    observed = set()
    counts = defaultdict(Counter)
    sources = defaultdict(set)
    source_opens = defaultdict(Counter)
    source_pages = defaultdict(lambda: defaultdict(set))
    pages = defaultdict(Counter)
    hours = defaultdict(Counter)
    actions = defaultdict(Counter)
    events = {}
    logs = sorted(path for path in log_directory.iterdir() if LOG_NAME.fullmatch(path.name))
    if not logs and store is None:
        raise FileNotFoundError('No nginx access logs')

    with open_logs(logs) as streams:
        for log in streams:
            for line in log:
                match = LOG_LINE.match(line)
                if not match:
                    continue
                try:
                    stamp = datetime.strptime(match['stamp'], '%d/%b/%Y:%H:%M:%S %z').astimezone(TZ)
                except ValueError:
                    continue
                date = stamp.date().isoformat()
                if stamp >= now:
                    continue
                if date in dates:
                    observed.add(date)

                request = match['request'].split()
                if len(request) != 3:
                    continue
                method, target, _ = request
                target = target.split('?', 1)[0]
                status = int(match['status'])
                agent = match['agent']
                if not agent.startswith('Mozilla/') or AUTOMATED_AGENT.search(agent):
                    continue
                try:
                    referrer = urlsplit(match['referrer'])
                    if referrer.scheme != 'https' or referrer.netloc not in (host, host + ':443'):
                        continue
                except ValueError:
                    continue

                if date in dates and 200 <= status < 300:
                    action = ACTION_PATHS.get((method, target))
                    if COURSE_PATH.fullmatch(target):
                        action = {'PATCH': 'course_edit', 'DELETE': 'course_delete'}.get(method)
                    if action and referrer.path in ('/my/', '/my/index.html', '/admin/', '/admin/index.html'):
                        actions[date][action] += 1

                entry = ENTRY_POINTS.get(target)
                if method != 'GET' or not entry or not (200 <= status < 300 or status == 304):
                    continue
                page, referrer_paths = entry
                if referrer.path not in referrer_paths:
                    continue
                key = source_key(history, match['address'], agent)
                previous = history['first_seen'].get(key)
                history['first_seen'][key] = min(previous, date) if previous else date
                history['since'] = min(history['since'], date) if history.get('since') else date
                view = ('range' if parse_qs(referrer.query).get('mode') == ['range'] else 'now')
                event_key = hmac.new(bytes.fromhex(history['key']), line.rstrip('\r\n').encode(),
                                     hashlib.sha256).hexdigest()
                event = events.setdefault(event_key, {
                    'day': date, 'happened': stamp.isoformat(timespec='seconds'),
                    'source': key, 'page': page, 'view': view, 'hour': stamp.hour, 'count': 0,
                })
                event['count'] += 1

    for event in events.values():
        date, key, page, count = (event[k] for k in ('day', 'source', 'page', 'count'))
        if date not in dates:
            continue
        counts[date][page] += count
        sources[date].add(key)
        source_opens[date][key] += count
        source_pages[date][key].add(page)
        pages[date][page if page == 'timetable' else event['view']] += count
        hours[date][event['hour']] += count

    days = {
        date: {
            'home': counts[date]['home'],
            'timetable': counts[date]['timetable'],
            'openings': sum(counts[date].values()),
            'sources': len(sources[date]),
            'new_sources': sum(history['first_seen'][key] == date for key in sources[date]),
            'returning_sources': sum(history['first_seen'][key] < date for key in sources[date]),
            'repeat_sources': sum(value > 1 for value in source_opens[date].values()),
            'both_pages_sources': sum(len(value) > 1 for value in source_pages[date].values()),
            'pages': {name: pages[date][name] for name in ('now', 'range', 'timetable')},
            'hours': [hours[date][hour] for hour in range(24)],
            'actions': {name: actions[date][name] for name in ACTION_NAMES},
        }
        for date in dates if date in observed or date == dates[-1]
    }
    week = None
    complete_dates = dates[:-1]
    if observed.issuperset(complete_dates):
        week = {
            'openings': sum(sum(counts[date].values()) for date in complete_dates),
            'sources': len(set().union(*(sources[date] for date in complete_dates))),
        }
    result = {
        'version': 3,
        'date': dates[-1],
        'as_of': now.isoformat(timespec='seconds'),
        'source_history_since': history.get('since'),
        'days': days,
        'week': week,
    }
    if store is not None:
        store.save_sources(history)
        store.save_openings(events)
        result['totals'] = store.totals()
    return result


def dashboard(db, traffic_path, timestamp):
    today = datetime.fromtimestamp(timestamp, TZ).date()
    dates = report_dates(today)
    registrations = dict(db.execute(
        "SELECT date(created, 'unixepoch', '+8 hours'), count(*) FROM users GROUP BY 1"
    ))
    try:
        traffic = json.loads(traffic_path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        traffic = None
    totals = traffic.get('totals') if isinstance(traffic, dict) else None
    if not isinstance(traffic, dict) or traffic.get('date') != dates[-1]:
        traffic = None
    course_total, course_accounts = db.execute(
        'SELECT count(*), count(DISTINCT user_id) FROM courses'
    ).fetchone()
    recurring = 0
    for payload, in db.execute('SELECT payload FROM courses'):
        try:
            course = json.loads(payload)
            recurrence = course.get('recurrence', {}) if isinstance(course, dict) else {}
            recurring += isinstance(recurrence, dict) and recurrence.get('freq') in ('daily', 'weekly', 'monthly', 'yearly')
        except (TypeError, ValueError):
            continue
    return {
        'date': dates[-1],
        'accounts': sum(registrations.values()),
        'registrations': {date: registrations.get(date, 0) for date in dates},
        'traffic': traffic,
        'totals': totals,
        'usage': {
            'course_accounts': course_accounts,
            'courses': course_total,
            'recurring_courses': recurring,
        },
    }


def write_snapshot(path, traffic):
    stream = tempfile.NamedTemporaryFile(
        mode='w', encoding='utf-8', dir=path.parent, delete=False,
    )
    temporary = Path(stream.name)
    try:
        with stream:
            json.dump(traffic, stream, ensure_ascii=False)
            stream.write('\n')
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def refresh_traffic(log_directory, host, now, output, history_path=None, store_path=None,
                    seed_snapshots=()):
    output = Path(output)
    history_path = history_path or output.with_name('admin-source-history.json')
    store_path = store_path or output.with_name('admin-statistics.sqlite3')
    # Keep the ledger and both published snapshots in order across concurrent runs.
    lock = os.open(str(store_path) + '.lock', os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            previous = json.loads(output.read_text(encoding='utf-8'))
        except FileNotFoundError:
            previous = None
        with TrafficStore(store_path, lambda: load_history(history_path), now,
                          [*seed_snapshots, previous]) as store:
            history = store.history()
            traffic = collect_traffic(log_directory, host, now, history, store)
        # A failed snapshot write is recoverable: the next run reads the committed
        # ledger, and re-reading the same requests never increments them again.
        write_snapshot(Path(history_path), history)
        write_snapshot(output, traffic)
        return traffic
    finally:
        os.close(lock)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--logs', type=Path, default=Path('/var/log/nginx'))
    parser.add_argument('--host', default='39.96.206.228')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--history', type=Path)
    parser.add_argument('--store', type=Path)
    parser.add_argument('--seed-openings', type=Path,
                        help='JSON list of dated historical snapshots; imported only on first initialization')
    args = parser.parse_args()
    seeds = json.loads(args.seed_openings.read_text()) if args.seed_openings else []
    refresh_traffic(args.logs, args.host, datetime.now(TZ), args.output,
                    args.history, args.store, seeds)


if __name__ == '__main__':
    main()
