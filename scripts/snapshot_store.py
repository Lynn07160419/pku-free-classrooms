"""Only complete three-day downloads may become the active classroom snapshot."""
import json
from datetime import date, timedelta


def complete(snapshot):
    try:
        if not isinstance(snapshot, dict):
            return False
        if snapshot.get('errors') or len(snapshot['periods']) != 12:
            return False
        periods = snapshot['periods']
        if {p['period'] for p in periods} != set(range(1, 13)):
            return False
        previous_end = '00:00'
        for p in periods:
            for key in ('start', 'end'):
                hour, minute = map(int, p[key].split(':'))
                if p[key] != f'{hour:02d}:{minute:02d}' or not (0 <= hour < 24 and 0 <= minute < 60):
                    return False
            if not previous_end <= p['start'] < p['end']:
                return False
            previous_end = p['end']
        first = date.fromisoformat(snapshot['fetched_at'][:10])
        dates = {(first + timedelta(days=i)).isoformat() for i in range(3)}
        queries = snapshot['queries']
        buildings = {q['building'] for q in queries}
        expected = {(day, building) for day in dates for building in buildings}
        actual = {(q['date'], q['building']) for q in queries}
        return (buildings == {'一教', '二教', '三教', '四教', '理教', '文史', '哲学', '地学', '国关', '政管'} and len(queries) == 30 and actual == expected
                and all(0 < len(q['rows']) <= 500 and len({r['room'] for r in q['rows']}) == len(q['rows']) and all(
                    isinstance(row['room'], str) and 0 < len(row['room']) <= 32
                    and str(row['cap']).isdigit()
                    and all(row.get(f'c{i}') in ('', '占用') for i in range(1, 13))
                    for row in q['rows']) for q in queries))
    except (KeyError, TypeError, ValueError, AttributeError):
        return False


def latest_complete(directory):
    for path in sorted(directory.glob('*/snapshot.json'), reverse=True):
        try:
            snapshot = json.loads(path.read_text(encoding='utf-8'))
            if complete(snapshot):
                return snapshot
        except (OSError, ValueError):
            continue
    raise ValueError('尚无完整课表数据，请更新课表。')


def save_snapshot(directory, snapshot):
    ready = complete(snapshot)
    target = 'snapshot.json' if ready else 'snapshot.failed.json'
    pending = directory / 'snapshot.pending.json'
    pending.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding='utf-8')
    pending.replace(directory / target)
    return ready
