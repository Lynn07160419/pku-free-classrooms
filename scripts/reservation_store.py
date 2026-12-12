"""A separate booking snapshot; never infer availability from portal courses.

The inventory remains marked as reservation-only when a capture is unavailable.
Raw bookings, people and login credentials do not belong in this data file.
"""
import copy
import json
import logging
import re
from datetime import datetime
from pathlib import Path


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
    except (OSError, ValueError, KeyError, TypeError):
        logging.warning('Reservation capture unavailable; showing inventory without availability')
        return result


def with_reservations(snapshot, root, data_dir):
    return {**snapshot, 'reservations': reservation_data(root, data_dir)}
