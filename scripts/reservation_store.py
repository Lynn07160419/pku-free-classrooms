"""A separate booking snapshot; never infer availability from portal courses.

The inventory remains marked as reservation-only when a capture is unavailable.
Raw bookings, people and login credentials do not belong in this data file.
"""
import copy
import json
import logging
import os
import re
import tempfile
from datetime import datetime, timedelta
from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo

BEIJING = ZoneInfo('Asia/Shanghai')
SPACE = 'https://bdkj.pku.edu.cn/space'


def released_dates(at):
    """Next week becomes bookable on Monday at 08:00 Beijing time."""
    local = at.astimezone(BEIJING)
    monday = local.date() - timedelta(days=local.weekday())
    length = 7 if local.weekday() == 0 and local.hour < 8 else 14
    return [(monday + timedelta(days=i)).isoformat() for i in range(length)]


def reservation_data(root, data_dir):
    catalog = Path(root) / 'config/reservation_rooms.json'
    if not catalog.exists():
        return None
    result = json.loads(catalog.read_text())
    path = Path(data_dir) / 'reservations/latest.json'
    try:
        if not path.exists():
            return result
        if path.stat().st_size > 1024 * 1024:
            raise ValueError('Reservation capture too large')
        captured = json.loads(path.read_text())
        return clean_reservations(result, captured)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        logging.warning('Reservation capture unavailable; showing inventory without availability')
        return result


def clean_reservations(result, captured):
    """Use only the configured room identity, capacity and rules and known live fields."""
    if not isinstance(captured, dict):
        raise ValueError('Invalid capture')
    fetched = datetime.fromisoformat(captured['fetched_at'])
    if fetched.tzinfo is None or captured['slots'] != result['slots']:
        raise ValueError('Invalid reservation timestamp or slots')
    expected = {(r['building'], r['room']) for r in result['rooms']}
    rows = captured['rooms']
    if len(rows) != len(expected) or {(r['building'], r['room']) for r in rows} != expected:
        raise ValueError('Incomplete reservation inventory')
    dates = None
    clean = copy.deepcopy(result)
    by_key = {(r['building'], r['room']): r for r in clean['rooms']}
    for row in rows:
        days = row['days']
        day_keys = [day['date'] for day in days]
        if not 1 <= len(days) <= 14 or len(set(day_keys)) != len(days):
            raise ValueError('Invalid reservation dates')
        if dates is not None and dates != day_keys:
            raise ValueError('Inconsistent reservation date coverage')
        dates = day_keys
        for day in days:
            datetime.strptime(day['date'], '%Y-%m-%d')
            if not re.fullmatch('[FRU]{' + str(len(result['slots'])) + '}', day['states']):
                raise ValueError('Incomplete reservation time slots')
        target = by_key[row['building'], row['room']]
        target['days'] = [{'date': d['date'], 'states': d['states']} for d in days]
        for key in ('door', 'screen', 'usage', 'booking_label'):
            value = row.get(key, '')
            if not isinstance(value, str) or len(value) > 80:
                raise ValueError('Invalid reservation metadata')
            target[key] = value
        heat = row.get('popularity')
        if type(heat) is not int or not 0 <= heat <= 100:
            raise ValueError('Invalid popularity')
        target['popularity'] = heat
    clean['fetched_at'] = captured['fetched_at']
    return clean


def save_reservations(root, data_dir, captured, now):
    """Validate and replace the entire batch under the caller's upload lock."""
    catalog = json.loads((Path(root) / 'config/reservation_rooms.json').read_text())
    clean = clean_reservations(catalog, captured)
    stamp = datetime.fromisoformat(clean['fetched_at'])
    if (captured.get('source') != SPACE or captured.get('timezone') != 'Asia/Shanghai'
            or not -60 <= (now - stamp).total_seconds() <= 600
            or stamp.astimezone(BEIJING).date() != now.astimezone(BEIJING).date()
            or released_dates(stamp) != released_dates(now)
            or [day['date'] for day in clean['rooms'][0]['days']] != released_dates(now)):
        raise ValueError('Unexpected reservation window')
    previous = reservation_data(root, data_dir)
    if previous['fetched_at'] and stamp <= datetime.fromisoformat(previous['fetched_at']):
        return False
    folder = Path(data_dir) / 'reservations'
    folder.mkdir(mode=0o750, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=folder, delete=False) as f:
        pending = Path(f.name)
        try:
            json.dump(clean, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
            os.replace(pending, folder / 'latest.json')
        finally:
            pending.unlink(missing_ok=True)
    return True


def with_reservations(snapshot, root, data_dir):
    return {**snapshot, 'reservations': reservation_data(root, data_dir)}


@lru_cache(maxsize=4)
def _stamp(root, data_dir, inode, modified):
    return (reservation_data(root, data_dir) or {}).get('fetched_at')


def reservation_stamp(root, data_dir):
    """Status polls only need a stat until the atomic replacement changes."""
    try:
        stat = (Path(data_dir) / 'reservations/latest.json').stat()
    except OSError:
        return None
    return _stamp(root, data_dir, stat.st_ino, stat.st_mtime_ns)
