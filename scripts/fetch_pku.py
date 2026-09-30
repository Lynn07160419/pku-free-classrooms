"""Download the three-day public classroom snapshot using Python's standard library."""
import csv
import json
import re
import time
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen
from urllib.error import HTTPError
from zoneinfo import ZoneInfo
from opening_hours import CONFIG, enrich
from snapshot_store import save_snapshot

ROOT = Path(__file__).resolve().parents[1]
BASE = 'https://portal.pku.edu.cn/publicQuery/'
TZ = ZoneInfo('Asia/Shanghai')


def get(path):
    with urlopen(BASE + path, timeout=30) as response:
        return response.read().decode('utf-8'), response.headers.get('Date')


def main():
    started = datetime.now(TZ)
    output = ROOT / 'data' / started.strftime('%Y-%m-%d_%H%M%S')
    output.mkdir(parents=True, exist_ok=True)
    template, _ = get('app/view/freeClassroom/freeClassroom.html?_v=20240918')
    controller, _ = get('app/controller/freeClassroom/FreeClassroomController.js?_v=20240918')
    (output / 'source-view.html').write_text(template, encoding='utf-8')
    (output / 'source-controller.js').write_text(controller, encoding='utf-8')
    buildings = list(dict.fromkeys(re.findall(r"changeBuilding\(\$event,'([^']+)'", template)))
    slots = [{'period': i + 1, 'start': a, 'end': b} for i, (a, b) in enumerate(
        re.findall(r'第[^<]*?节(\d{2}:\d{2})—(\d{2}:\d{2})', template))]
    assert len(buildings) == 10 and len(slots) == 12
    snapshot = {'source': BASE + '#/freeClassroom', 'fetched_at': started.isoformat(),
                'timezone': 'Asia/Shanghai', 'date_basis': 'Fetch date in Asia/Shanghai; API returns relative day labels only.',
                'periods': slots, 'queries': [], 'errors': []}
    flat = []
    rejected = False
    for offset, day in enumerate(['今天', '明天', '后天']):
        date = (started.date() + timedelta(days=offset)).isoformat()
        for building in buildings:
            try:
                assert datetime.now(TZ).date() == started.date(), 'Date changed during fetch'
                body, server_date = get('classroomQuery/retrClassRoomFree.do?' + urlencode({'buildingName': building, 'time': day}))
                (output / f'{date}_{building}_raw.json').write_text(body, encoding='utf-8')
                payload = json.loads(body)
                assert payload.get('success') is True, payload
                rows = payload['rows']
                assert payload['results'] == len(rows)
                assert len({r['room'] for r in rows}) == len(rows)
                for row in rows:
                    assert all(row[f'c{i}'] in ('', '占用') for i in range(1, 13)), row
                    flat.append({'date': date, 'day': day, 'building': building, 'room': row['room'],
                                 'capacity': row['cap'], **{f'period_{i}': '占用' if row[f'c{i}'] == '占用' else '未占用' for i in range(1, 13)}})
                snapshot['queries'].append({'date': date, 'day': day, 'building': building,
                    'fetched_at': datetime.now(TZ).isoformat(), 'server_date_header': server_date, 'rows': rows})
                print(f'{date} {building}: {len(rows)} rooms', flush=True)
            except Exception as exc:
                snapshot['errors'].append({'date': date, 'building': building, 'error': str(exc)})
                if isinstance(exc, HTTPError) and exc.code == 403:
                    rejected = True
                    break
            time.sleep(0.15)
        if rejected:
            break
    if not save_snapshot(output, snapshot):
        print(json.dumps({'output': str(output), 'errors': snapshot['errors']}, ensure_ascii=False))
        raise SystemExit(1)
    config = json.loads(CONFIG.read_text(encoding='utf-8'))
    (output / 'availability.json').write_text(json.dumps(enrich(snapshot, config), ensure_ascii=False, indent=2), encoding='utf-8')
    if flat:
        with (output / 'classrooms.csv').open('w', encoding='utf-8-sig', newline='') as file:
            writer = csv.DictWriter(file, fieldnames=list(flat[0]))
            writer.writeheader()
            writer.writerows(flat)
    print(json.dumps({'output': str(output), 'queries': len(snapshot['queries']), 'room_day_records': len(flat), 'errors': snapshot['errors']}, ensure_ascii=False))
    if snapshot['errors']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
