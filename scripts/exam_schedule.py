"""Reviewed finals overlay. Never turn an exam or a missing class feed into a free room."""
import hashlib
import json
import os
import re
import unicodedata
from datetime import date
from pathlib import Path

from snapshot_store import latest_complete

ROOT = Path(__file__).resolve().parents[1]
SCHEDULE = json.loads((ROOT / 'config/exam_schedule.json').read_text(encoding='utf-8'))
TERM = SCHEDULE['start']
VERSION = hashlib.sha256(json.dumps(SCHEDULE, sort_keys=True).encode()).hexdigest()[:16]
BASE = frozenset(tuple(event) for source in SCHEDULE['sources'] for event in source['events'])
RESERVED = {r['building'] + r['room'] for r in
            json.loads((ROOT / 'config/reservation_rooms.json').read_text(encoding='utf-8'))['rooms']}
LINE = re.compile(
    r'(\d{4}-\d{2}-\d{2})[\s,]+(\d{1,2}:[0-5]\d)(?:\s*[-–—~]\s*|[\s,]+)'
    r'(\d{1,2}:[0-5]\d)[\s,]+([一二三四理]教?|文史|地学|哲学|政管|国关)\s*([Cc]?\d{3})')


def normalize(text, catalog):
    """Four columns copied from a spreadsheet. Reject ambiguous or partial imports."""
    if not isinstance(text, str) or len(text) > 24000:
        raise ValueError('请粘贴日期、开始时间、结束时间和教室，最多 400 行')
    rows = set()
    for number, line in enumerate(text.splitlines(), 1):
        line = unicodedata.normalize('NFKC', line).strip().lstrip('\ufeff')
        if not line or (number == 1 and re.fullmatch(r'日期[\s,]+开始(?:时间)?[\s,]+结束(?:时间)?[\s,]+教室', line)):
            continue
        match = LINE.fullmatch(line)
        if not match:
            raise ValueError(f'第 {number} 行格式有误，请按示例填写四列')
        day, start, end, building, room = match.groups()
        start, end = start.zfill(5), end.zfill(5)
        key = building + ('教' if len(building) == 1 else '') + room.upper()
        try:
            date.fromisoformat(day)
        except ValueError:
            raise ValueError(f'第 {number} 行日期无效') from None
        if not TERM <= day <= SCHEDULE['end'] or not '07:00' <= start < end <= '23:00':
            raise ValueError(f'第 {number} 行需在本次考试周内，时间范围为 07:00–23:00')
        if key not in catalog or key in RESERVED:
            raise ValueError(f'第 {number} 行的{key}不在普通教室名单中')
        rows.add((day, start, end, key))
    if len(rows) > 400:
        raise ValueError('补录最多 400 条，请检查是否多选了数据')
    if text.strip() and not rows:
        raise ValueError('请在表头下填入考场时段')
    return sorted(rows - BASE)


def supplemental(db):
    row = db.execute('SELECT revision,events FROM exam_supplements WHERE term=?', (TERM,)).fetchone()
    return (row[0], json.loads(row[1])) if row else (0, [])


def admin_report(db, folder):
    revision, rows = supplemental(db)
    try:
        checks = json.loads((folder / 'exam-source-status.json').read_text())
        if checks.get('version') != VERSION:
            checks = {}
    except (ValueError, OSError):
        checks = {}
    return {'revision': revision, 'events': rows, 'term': [TERM, SCHEDULE['end']],
            'verified': len(BASE), 'checks': checks}


class StaleSchedule(Exception):
    pass


def change_supplement(db, text, revision):
    current, before = supplemental(db)
    if type(revision) is not int or revision != current:
        raise StaleSchedule('考场补录已更新，请刷新后再修改')
    try:
        snapshot = latest_complete(Path(os.getenv('CLASSROOM_DATA_DIR', ROOT / 'data')))
    except ValueError:
        raise ValueError('暂时无法核对教室名单，请稍后重试') from None
    catalog = {q['building'] + str(r['room']) for q in snapshot['queries'] for r in q['rows']}
    rows = normalize(text, catalog)
    db.execute('''INSERT INTO exam_supplements(term,revision,events) VALUES(?,?,?)
        ON CONFLICT(term) DO UPDATE SET revision=excluded.revision,events=excluded.events''',
               (TERM, current + 1, json.dumps(rows, ensure_ascii=False)))
    return {'term': TERM, 'before': before, 'after': rows}


def version(supplement):
    return f'{VERSION}-{supplement[0]}'


def with_exams(snapshot, supplement=(0, ())):
    # A booking date can carry exam times before the portal publishes classes.
    # Never extend the class feed or fill gaps in either source's calendar.
    dates = {q['date'] for q in snapshot['queries']}
    for room in (snapshot.get('reservations') or {}).get('rooms', ()):
        dates.update(day['date'] for day in room.get('days', ()))
    dates = {day for day in dates if TERM <= day <= SCHEDULE['end']}
    if not dates:
        return snapshot
    events = sorted(row for row in BASE.union(map(tuple, supplement[1])) if row[0] in dates)
    return {**snapshot, 'exams': {
        'events': events, 'warnings': [x for x in SCHEDULE['warnings'] if x[0] in dates]}}
