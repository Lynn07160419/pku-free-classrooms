"""Combine building access hours with classroom schedules, preserving unknowns."""
import argparse
import json
from datetime import date
from pathlib import Path

CONFIG = Path(__file__).resolve().parents[1] / 'config' / 'opening_hours.json'


def minutes(value):
    hour, minute = map(int, value.split(':'))
    if not (0 <= hour <= 24 and 0 <= minute < 60 and (hour < 24 or minute == 0)):
        raise ValueError(f'Invalid time: {value}')
    return hour * 60 + minute


def clock(value):
    return f'{value // 60:02d}:{value % 60:02d}'


def resolve_hours(config, building, day):
    date.fromisoformat(day)
    matches = [x for x in config['overrides'] if building in x['buildings']
               and x['start_date'] <= day <= x['end_date']]
    if len(matches) > 1:
        raise ValueError(f'Conflicting opening-hour overrides: {building} {day}')
    if matches:
        selected = matches[0]
        return {'kind': 'override', 'hours': selected.get('hours'), 'source': selected['source']}
    hours = config['buildings'].get(building)
    return {'kind': 'baseline' if hours else 'unknown', 'hours': hours,
            'source': hours.get('source', config['source']) if hours else None}


def timeline(row, periods, opening):
    """Half-open intervals; gaps have unknown room status even in an open building."""
    hours = opening['hours']
    bounds = {0, 1440}
    if hours:
        start, end = minutes(hours['open']), minutes(hours['close'])
        if start >= end:
            raise ValueError('Opening hours must be a same-day nonempty interval')
        bounds.update((start, end))
    slots = [(minutes(p['start']), minutes(p['end']), row.get(f"c{p['period']}")) for p in periods]
    for a, b, _ in slots:
        bounds.update((a, b))
    result = []
    points = sorted(bounds)
    for a, b in zip(points, points[1:]):
        building_state = ('open' if start <= a < end else 'closed') if hours else (
            'closed' if opening['kind'] == 'override' else 'unknown')
        states = [v for x, y, v in slots if x <= a < y]
        classroom = ('occupied' if '占用' in states else 'free' if states and all(v == '' for v in states) else 'unknown')
        availability = ('closed' if building_state == 'closed' else 'occupied' if classroom == 'occupied'
                        else 'free_by_schedule' if building_state == 'open' and classroom == 'free' else 'unknown')
        item = {'start': clock(a), 'end': clock(b), 'building_status': building_state,
                'classroom_status': classroom, 'availability': availability}
        if result and all(result[-1][k] == item[k] for k in ('building_status', 'classroom_status', 'availability')):
            result[-1]['end'] = item['end']
        else:
            result.append(item)
    return result


def enrich(snapshot, config):
    output = {'source': snapshot['source'], 'fetched_at': snapshot['fetched_at'],
              'timezone': config['timezone'], 'opening_hours_policy': config,
              'note': 'free_by_schedule仅表示开放基线内的已列节次未占用；课间及课表外占用状态未知。',
              'errors': snapshot.get('errors', []), 'queries': []}
    for query in snapshot['queries']:
        opening = resolve_hours(config, query['building'], query['date'])
        output['queries'].append({**query, 'opening': opening,
            'rows': [{**row, 'timeline': timeline(row, snapshot['periods'], opening)} for row in query['rows']]})
    return output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('snapshot', type=Path)
    parser.add_argument('--config', type=Path, default=CONFIG)
    args = parser.parse_args()
    output = args.snapshot.with_name('availability.json')
    output.write_text(json.dumps(enrich(json.loads(args.snapshot.read_text()),
        json.loads(args.config.read_text())), ensure_ascii=False, indent=2), encoding='utf-8')
    print(output)


if __name__ == '__main__':
    main()
