import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import fetch_pku
from snapshot_store import complete, coverage, latest_complete, save_snapshot

FIXTURE = Path(__file__).resolve().parents[1] / 'tests/fixtures/2026-09-28_100728'


class SnapshotRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.snapshot = json.loads((FIXTURE / 'snapshot.json').read_text())

    def test_skip_failed_partial_and_corrupt_newer_snapshots(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            good = root / '01'
            good.mkdir()
            self.assertTrue(save_snapshot(good, self.snapshot))
            for name, snapshot in [('02', {**self.snapshot, 'queries': [], 'errors': ['403']}),
                                   ('03', {**self.snapshot, 'queries': self.snapshot['queries'][:-1]})]:
                folder = root / name
                folder.mkdir()
                # Older versions wrongly published failed downloads under this name.
                (folder / 'snapshot.json').write_text(json.dumps(snapshot))
            broken = root / '04'
            broken.mkdir()
            (broken / 'snapshot.json').write_text('{')
            self.assertEqual(latest_complete(root), self.snapshot)

    def test_reject_duplicate_missing_and_invalid_data(self):
        for mutation in ('duplicate', 'missing_period', 'empty'):
            snapshot = copy.deepcopy(self.snapshot)
            if mutation == 'duplicate':
                snapshot['queries'][-1] = snapshot['queries'][0]
            elif mutation == 'missing_period':
                del snapshot['queries'][0]['rows'][0]['c1']
            else:
                snapshot['queries'][0]['rows'] = []
            self.assertFalse(complete(snapshot))

    def test_v2_publishes_whole_days_but_never_partial_buildings(self):
        for days in [1, 2, 3]:
            snapshot = copy.deepcopy(self.snapshot)
            snapshot['schema_version'] = 2
            dates = sorted({q['date'] for q in snapshot['queries']})[:days]
            snapshot['queries'] = [q for q in snapshot['queries'] if q['date'] in dates]
            self.assertTrue(complete(snapshot))
            self.assertEqual(coverage(snapshot)['available_dates'], dates)
            self.assertEqual(len(coverage(snapshot)['missing_dates']), 3-days)
            broken = copy.deepcopy(snapshot)
            broken['queries'].pop()
            self.assertFalse(complete(broken))
        snapshot['queries'] = []
        self.assertFalse(complete(snapshot))

    def test_v2_rejects_out_of_window_dates_and_empty_or_duplicate_buildings(self):
        for mutation in ['date', 'empty', 'duplicate']:
            snapshot = copy.deepcopy(self.snapshot)
            snapshot['schema_version'] = 2
            snapshot['queries'] = snapshot['queries'][:10]
            if mutation == 'date':
                for q in snapshot['queries']:q['date'] = '2026-10-05'
            elif mutation == 'empty':snapshot['queries'][0]['rows'] = []
            else:snapshot['queries'][-1] = snapshot['queries'][0]
            self.assertFalse(complete(snapshot))

    def test_fetch_403_stops_and_does_not_publish_empty_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            good = root / 'data/2000-01-01_000000'
            good.mkdir(parents=True)
            save_snapshot(good, self.snapshot)
            responses = [((FIXTURE / 'source-view.html').read_text(), None),
                         ((FIXTURE / 'source-controller.js').read_text(), None),
                         HTTPError('https://example.test', 403, 'Forbidden', {}, None)]
            with patch.object(fetch_pku, 'ROOT', root), patch.object(fetch_pku, 'get', side_effect=responses) as get:
                with self.assertRaises(SystemExit) as result:
                    fetch_pku.main()
            self.assertEqual(result.exception.code, 1)
            self.assertEqual(get.call_count, 3)
            self.assertEqual(len(list((root / 'data').glob('*/snapshot.failed.json'))), 1)
            self.assertEqual(latest_complete(root / 'data'), self.snapshot)


if __name__ == '__main__':
    unittest.main()
