import copy
import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from reservation_store import reservation_data, with_reservations

ROOT = Path(__file__).resolve().parents[1]


class ReservationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.data = Path(self.temp.name)
        self.path = self.data / 'reservations/latest.json'
        self.path.parent.mkdir()
        self.capture = json.loads((ROOT / 'config/reservation_rooms.json').read_text())
        self.capture['fetched_at'] = '2026-12-12T22:12:53+08:00'
        for r in self.capture['rooms']:
            r.update(days=[{'date':'2026-12-12','states':'F'*13}], popularity=10,
                     door='关门', screen='正常', usage='当前空闲', booking_label='可预约')

    def tearDown(self):
        self.temp.cleanup()

    def write(self):
        self.path.write_text(json.dumps(self.capture))

    def test_complete_snapshot_is_joined_without_changing_portal(self):
        self.capture['rooms'][0]['cookies'] = 'must-not-publish'
        self.write()
        original = {'periods': [], 'queries': []}
        result = with_reservations(original, ROOT, self.data)
        self.assertEqual(len(result['reservations']['rooms']),25)
        self.assertEqual(result['queries'], original['queries'])
        self.assertNotIn('reservations', original)
        self.assertNotIn('must-not-publish', json.dumps(result))

    def test_missing_or_malformed_capture_preserves_inventory_without_availability(self):
        for content in (None, '{broken'):
            if content is not None:
                self.path.write_text(content)
            result = reservation_data(ROOT,self.data)
            self.assertEqual(len(result['rooms']),25)
            self.assertIsNone(result['fetched_at'])
            self.assertTrue(all(not r['days'] for r in result['rooms']))

    def test_capture_permission_failure_does_not_break_classroom_query(self):
        exists = Path.exists
        def checked_exists(path):
            if path == self.path:
                raise PermissionError('synthetic unreadable capture')
            return exists(path)
        with patch.object(Path, 'exists', checked_exists):
            result = reservation_data(ROOT,self.data)
        self.assertEqual(len(result['rooms']),25)
        self.assertTrue(all(not r['days'] for r in result['rooms']))

    def test_partial_duplicate_unknown_slot_and_inconsistent_dates_reject_whole_batch(self):
        original = copy.deepcopy(self.capture)
        for change in (
            lambda p:p['rooms'].pop(),
            lambda p:p['rooms'].__setitem__(1,copy.deepcopy(p['rooms'][0])),
            lambda p:p['rooms'][0]['days'][0].update(states='?'*13),
            lambda p:p['rooms'][0]['days'][0].update(date='2026-12-13'),
        ):
            self.capture = copy.deepcopy(original);change(self.capture);self.write()
            result = reservation_data(ROOT,self.data)
            self.assertTrue(all(not r['days'] for r in result['rooms']))
            self.assertIsNone(result['fetched_at'])


if __name__ == '__main__':
    unittest.main()
