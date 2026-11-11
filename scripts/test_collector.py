import copy
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from collector import Collector, INTERVAL, COOLDOWN, LEASE, TZ
from snapshot_store import latest_complete

FIXTURE = Path(__file__).resolve().parents[1] / 'tests/fixtures/2026-09-28_100728/snapshot.json'

class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.at = datetime(2026,9,28,20,tzinfo=TZ).timestamp()
        self.c = Collector(self.root, now=lambda:self.at)
        self.snapshot = json.loads(FIXTURE.read_text())
        self.snapshot['fetched_at'] = datetime.fromtimestamp(self.at,TZ).isoformat()

    def tearDown(self): self.temp.cleanup()

    def succeed(self):
        job = self.c.claim()['job']
        self.snapshot['fetched_at'] = datetime.fromtimestamp(self.at,TZ).isoformat()
        return self.c.finish(job['id'], copy.deepcopy(self.snapshot))

    def test_success_thirty_minute_schedule_and_cooldown(self):
        self.assertEqual(self.c.request()[0],503)
        status = self.succeed()
        self.assertEqual(status['next_attempt'],self.at+INTERVAL)
        self.assertEqual(self.c.request()[0],429)
        self.assertIsNone(self.c.claim()['job'])
        self.assertEqual(len(latest_complete(self.root/'data')['queries']),30)
        self.at += INTERVAL
        self.assertIsNotNone(self.c.claim()['job'])

    def test_blocked_requires_explicit_retry(self):
        job=self.c.claim()['job']
        self.c.finish(job['id'],error={'kind':'access'})
        self.at+=86400
        self.assertIsNone(self.c.claim()['job'])
        self.assertEqual(self.c.request()[0],202)
        self.assertIsNotNone(self.c.claim()['job'])

    def test_network_backoff_and_failure_preserves_success(self):
        self.succeed()
        original=latest_complete(self.root/'data')
        self.at+=INTERVAL
        for delay in (300,900,1800,1800):
            job=self.c.claim()['job']
            self.c.finish(job['id'],error={'kind':'network'})
            self.assertEqual(self.c.status()['next_attempt'],self.at+delay)
            self.assertEqual(latest_complete(self.root/'data'),original)
            self.at+=delay

    def test_missing_upstream_day_retries_without_replacing_saved_data(self):
        self.succeed()
        original = latest_complete(self.root/'data')
        self.at += INTERVAL
        job = self.c.claim()['job']
        result = self.c.finish(job['id'], error={'kind': 'pending'})
        self.assertEqual(result['status'], 'retry')
        self.assertIn('暂未提供', result['message'])
        self.assertEqual(latest_complete(self.root/'data'), original)
        self.assertIsNone(self.c.claim()['job'])
        self.at += 300
        self.assertIsNotNone(self.c.claim()['job'])

    def test_complete_days_are_saved_and_missing_day_is_retried_soon(self):
        self.snapshot['schema_version'] = 2
        self.snapshot['queries'] = self.snapshot['queries'][:20]
        status = self.succeed()
        self.assertEqual(status['status'], 'ready')
        self.assertEqual(len(status['available_dates']), 2)
        self.assertEqual(len(status['missing_dates']), 1)
        self.assertEqual(status['next_attempt'], self.at+300)
        self.assertEqual(len(latest_complete(self.root/'data')['queries']), 20)

    def test_expired_job_restart_and_no_double_claim(self):
        job=self.c.claim()['job']
        self.assertIsNone(self.c.claim()['job'])
        self.at+=LEASE+1
        with self.assertRaises(ValueError): self.c.finish(job['id'],self.snapshot)
        self.assertEqual(self.c.status()['status'],'retry')
        self.at+=300
        self.assertIsNotNone(self.c.claim()['job'])
        restarted=Collector(self.root,now=lambda:self.at)
        self.assertEqual(restarted.token,self.c.token)
        self.assertIsNotNone(restarted.claim()['job'])

    def test_midnight_and_invalid_data_never_published(self):
        self.at=datetime(2026,9,28,23,50,tzinfo=TZ).timestamp()
        self.assertEqual(self.succeed()['next_attempt'],datetime(2026,9,29,0,0,5,tzinfo=TZ).timestamp())
        self.at+=INTERVAL
        job=self.c.claim()['job']
        with self.assertRaises(ValueError): self.c.finish(job['id'],self.snapshot)
        self.assertEqual(latest_complete(self.root/'data')['fetched_at'][:10],'2026-09-28')
        self.at+=300
        job=self.c.claim()['job']
        with self.assertRaises(ValueError): self.c.finish(job['id'],None)

    def test_progress_is_monotonic_bound_to_job_and_never_publishes(self):
        self.succeed()
        original = latest_complete(self.root/'data')
        self.at += INTERVAL
        job = self.c.claim()['job']
        self.assertEqual(self.c.status()['completed'], 0)
        for invalid in (-1, 31, True, '5', None, 1.5):
            with self.assertRaises(ValueError): self.c.progress(job['id'], invalid)
        with self.assertRaises(ValueError): self.c.progress('stale', 5)
        self.assertEqual(self.c.progress(job['id'], 12)['completed'], 12)
        self.assertEqual(self.c.progress(job['id'], 3)['completed'], 12)
        self.assertEqual(self.c.progress(job['id'], 30)['status'], 'collecting')
        self.assertEqual(latest_complete(self.root/'data'), original)
        self.c.finish(job['id'], error={'kind':'network'})
        with self.assertRaises(ValueError): self.c.progress(job['id'], 30)
        self.assertEqual(latest_complete(self.root/'data'), original)

    def test_local_wait_wakes_on_request_without_next_alarm(self):
        import concurrent.futures
        import time
        self.succeed()
        self.at += 600
        self.c.claim()  # Reconnect the extension heartbeat; scheduled job is not due.
        with concurrent.futures.ThreadPoolExecutor() as pool:
            waiting = pool.submit(self.c.wait_claim, 2)
            time.sleep(0.05)
            self.assertFalse(waiting.done())
            self.assertEqual(self.c.request()[0], 202)
            result = waiting.result(timeout=0.5)
        self.assertIsNotNone(result['job'])
        self.assertIsNone(self.c.claim()['job'])

    def test_idle_and_blocked_waits_end_without_portal_work(self):
        self.succeed()
        self.assertIsNone(self.c.wait_claim(0.01)['job'])
        self.at += INTERVAL
        job = self.c.claim()['job']
        self.c.finish(job['id'], error={'kind':'access'})
        self.assertIsNone(self.c.wait_claim(0.01)['job'])

    def test_bridge_auth_and_whitelist(self):
        self.assertFalse(self.c.authorized(None))
        self.assertFalse(self.c.authorized('Bearer bad'))
        self.assertTrue(self.c.authorized('Bearer '+self.c.token))
        self.snapshot['cookies']='must not persist'
        self.snapshot['queries'][0]['session']='must not persist'
        self.succeed()
        text=json.dumps(latest_complete(self.root/'data'))
        self.assertNotIn('must not persist',text)

if __name__=='__main__': unittest.main()
