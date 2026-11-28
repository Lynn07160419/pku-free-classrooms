import gzip
import json
import shutil
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from admin_stats import TZ, dashboard, refresh_traffic
from backup_personal import backup

NOW = datetime(2026, 11, 28, 12, tzinfo=TZ)


def line(at=None, address='203.0.113.1', page='/app.mjs', referrer='https://example.test/',
         agent='Mozilla/5.0', status=200):
    at = at or NOW - timedelta(minutes=1)
    return (f'{address} - - [{at:%d/%b/%Y:%H:%M:%S %z}] '
            f'"GET {page} HTTP/1.1" {status} 100 "{referrer}" "{agent}"\n')


class DurableTrafficTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.logs = self.root / 'logs'
        self.logs.mkdir()
        self.output = self.root / 'admin-traffic.json'
        self.store = self.root / 'admin-statistics.sqlite3'
        self.log = self.logs / 'access.log'

    def run_stats(self, now=NOW, **kwargs):
        return refresh_traffic(self.logs, 'example.test', now, self.output, **kwargs)

    def test_repeat_scan_identical_requests_rotation_and_compression(self):
        self.log.write_text(line() * 2)
        self.assertEqual(self.run_stats()['totals']['openings'], 2)
        self.assertEqual(self.run_stats()['totals']['openings'], 2)
        self.log.rename(self.logs / 'access.log.1')
        with gzip.open(self.logs / 'access.log.1.gz', 'wt') as f:
            f.write(line() * 2)  # duplicate copy during compression
        self.log.write_text(line(NOW - timedelta(seconds=10)))
        report = self.run_stats()
        self.assertEqual(report['totals']['openings'], 3)
        self.assertEqual(report['days']['2026-11-28']['openings'], 3)
        self.assertEqual(report['totals']['sources'], 1)
        (self.logs / 'access.log.1').unlink()
        self.assertEqual(self.run_stats()['totals']['openings'], 3)

    def test_deleted_logs_keep_totals_and_new_same_day_requests_add(self):
        self.log.write_text(line() * 4)
        self.run_stats()
        self.log.unlink()
        result = self.run_stats()
        self.assertEqual(result['totals']['openings'], 4)
        self.assertEqual(result['totals']['sources'], 1)
        self.log.write_text(line(NOW - timedelta(seconds=10), address='203.0.113.2'))
        result = self.run_stats()
        self.assertEqual(result['totals']['openings'], 5)
        self.assertEqual(result['totals']['sources'], 2)
        self.log.unlink()
        self.assertEqual(self.run_stats(NOW + timedelta(days=30))['totals'], result['totals'])

    def test_same_second_repeated_request_is_not_collapsed(self):
        self.log.write_text(line() * 2)
        self.run_stats()
        with self.log.open('a') as f:
            f.write(line())
        self.assertEqual(self.run_stats()['totals']['openings'], 3)
        self.log.rename(self.logs / 'access.log.1')
        self.log.write_text(line())
        self.assertEqual(self.run_stats()['totals']['openings'], 4)

    def test_legacy_sources_and_historical_prefix_import_once(self):
        legacy = {'version': 1, 'key': 'a' * 64,
                  'first_seen': {'b' * 64: '2026-10-30'}, 'since': '2026-10-30'}
        (self.root / 'admin-source-history.json').write_text(json.dumps(legacy))
        cutoff = NOW - timedelta(minutes=2)
        seeds = [{'as_of': cutoff.isoformat(), 'days': {'2026-11-28': {'openings': 10}}}]
        self.log.write_text(line(cutoff - timedelta(seconds=1)) * 3 + line(cutoff) * 2)
        first = self.run_stats(seed_snapshots=seeds)
        self.assertEqual(first['totals']['openings'], 12)  # max(10, 3) + 2
        self.assertEqual(first['totals']['sources'], 2)
        self.assertTrue(first['totals']['openings_lower_bound'])
        self.assertEqual(self.run_stats(seed_snapshots=seeds)['totals'], first['totals'])
        self.log.write_text(line(cutoff - timedelta(seconds=1)) * 11 + line(cutoff) * 2)
        self.assertEqual(self.run_stats()['totals']['openings'], 13)

    def test_previous_snapshot_keeps_counts_when_initial_logs_are_partial(self):
        self.output.write_text(json.dumps({'as_of': (NOW - timedelta(minutes=2)).isoformat(),
                                          'days': {'2026-11-28': {'home': 7, 'timetable': 3}}}))
        self.log.write_text(line())
        self.assertEqual(self.run_stats()['totals']['openings'], 11)

    def test_filters_and_beijing_midnight(self):
        at = datetime(2026, 11, 27, 23, 59, tzinfo=TZ)
        self.log.write_text(line(at) + line(at + timedelta(minutes=1))
                           + line(agent='Mozilla/5.0 HeadlessChrome')
                           + line(status=404) + line(referrer='https://other.test/')
                           + line(page='/my/my.mjs', referrer='https://example.test/my/')
                           + line(NOW + timedelta(seconds=1)))
        result = self.run_stats()
        self.assertEqual(result['totals']['openings'], 3)
        self.assertEqual(result['days']['2026-11-27']['openings'], 1)
        self.assertEqual(result['days']['2026-11-28']['openings'], 2)
        serialized = self.store.read_bytes()
        self.assertNotIn(b'203.0.113.1', serialized)
        self.assertNotIn(b'Mozilla', serialized)

    def test_failure_rolls_back_and_snapshot_failure_does_not_double_count(self):
        self.log.write_text(line())
        self.run_stats()
        broken = self.logs / 'access.log.1.gz'
        broken.write_bytes(b'broken gzip')
        with self.assertRaises(gzip.BadGzipFile):
            self.run_stats()
        broken.unlink()
        self.log.write_text(line() * 2)
        with patch('admin_stats.write_snapshot', side_effect=OSError('disk unavailable')):
            with self.assertRaises(OSError):
                self.run_stats()
        self.assertEqual(self.run_stats()['totals']['openings'], 2)

    def test_concurrent_refresh_is_idempotent(self):
        self.log.write_text(line() * 3)
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda _: self.run_stats(), range(3)))
        self.assertEqual([r['totals']['openings'] for r in results], [3, 3, 3])

    def test_backup_restores_totals_without_logs_or_legacy_file(self):
        self.log.write_text(line() * 3)
        expected = self.run_stats()['totals']
        directory = self.root / 'backups'
        saved = backup(self.store, directory, prefix='traffic')
        self.store.unlink()
        self.log.unlink()
        (self.root / 'admin-source-history.json').unlink()
        self.output.unlink()
        shutil.copy2(saved, self.store)
        self.assertEqual(self.run_stats()['totals'], expected)
        self.assertEqual(self.store.stat().st_mode & 0o777, 0o600)

    def test_corrupt_history_fails_without_resetting_identity(self):
        (self.root / 'admin-source-history.json').write_text('{bad')
        self.log.write_text(line())
        with self.assertRaises(ValueError):
            self.run_stats()
        with sqlite3.connect(self.store) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 0)

    def test_traffic_backup_retention_does_not_delete_personal_backups(self):
        self.log.write_text(line())
        self.run_stats()
        directory = self.root / 'backups'
        personal = backup(self.store, directory)
        first = backup(self.store, directory, keep=1, prefix='traffic')
        latest = backup(self.store, directory, keep=1, prefix='traffic')
        self.assertTrue(personal.is_file())
        self.assertFalse(first.exists())
        self.assertTrue(latest.is_file())

    def test_cumulative_cards_remain_available_at_midnight(self):
        self.log.write_text(line())
        result = self.run_stats()
        with sqlite3.connect(':memory:') as db:
            db.executescript('CREATE TABLE users(created INTEGER); CREATE TABLE courses(user_id TEXT, payload TEXT);')
            data = dashboard(db, self.output, (NOW + timedelta(days=1)).timestamp())
        self.assertIsNone(data['traffic'])
        self.assertEqual(data['totals'], result['totals'])


if __name__ == '__main__':
    unittest.main()
