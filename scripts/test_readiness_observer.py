import asyncio
import copy
import json
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path

from readiness_observer import Observer, StopObservation, TZ, parse_template, rows_outcome

FIXTURE = Path(__file__).resolve().parents[1] / 'tests/fixtures/2026-09-28_100728'
PERIODS = parse_template((FIXTURE / 'source-view.html').read_text())
ROW = {'room': '101', 'cap': '25', **{f'c{i}': '' for i in range(1, 13)}}


class Clock:
    def __init__(self, value='2026-11-07T00:00:00+08:00'):
        self.value = datetime.fromisoformat(value)

    def now(self):
        return self.value

    async def sleep(self, seconds):
        self.value += timedelta(seconds=seconds)


class Browser:
    def __init__(self, clock):
        self.clock = clock
        self.outcomes = {}
        self.calls = []

    async def template(self):
        return {'outcome': 'ok'}, PERIODS

    async def query(self, offset, building):
        self.calls.append((self.clock.now(), offset, building))
        outcome = self.outcomes.get((offset, building), 'ok')
        return {'outcome': outcome, 'http_status': 200}, [copy.deepcopy(ROW)] if outcome == 'ok' else []


async def idle():
    return 'idle'


class ObserverTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.clock = Clock()
        self.observer = Observer(self.folder.name, date(2026, 11, 7), self.clock.now, self.clock.sleep)
        self.observer.state['periods'] = PERIODS
        self.browser = Browser(self.clock)

    def test_schema(self):
        self.assertEqual(len(PERIODS), 12)
        self.assertIsNone(parse_template('login'))
        self.assertEqual(rows_outcome({'success': True, 'results': 0, 'rows': []})[0], 'empty')
        for value in ({'success': True, 'results': 1, 'rows': []}, {'success': False},
                      {'success': True, 'results': 2, 'rows': [ROW, ROW]},
                      {'success': True, 'results': 1, 'rows': [{**ROW, 'c12': 'unknown'}]},
                      {'success': True, 'results': 1, 'rows': [{**ROW, 'cap': None}]}):
            self.assertEqual(rows_outcome(value)[0], 'format')

    async def test_pre_midnight_baseline_does_not_count_as_target(self):
        self.clock.value = datetime(2026, 11, 6, 23, 54, tzinfo=TZ)
        await self.observer.run(self.browser, idle)
        observations = self.observer.state['observations']
        self.assertEqual(observations[0]['phase'], 'baseline')
        self.assertEqual(observations[0]['date'], '2026-11-08')
        self.assertTrue(all(x['started_at'] >= '2026-11-07' for x in observations[1:]))
        self.assertEqual(self.observer.state['result'], 'confirmed')

    async def test_complete_needs_two_fresh_30_group_scans(self):
        await self.observer.run(self.browser, idle)
        state = self.observer.state
        self.assertEqual(state['result'], 'confirmed')
        self.assertEqual(len(self.browser.calls), 61)
        first, second = state['confirmed_pair']
        self.assertEqual(first['query_count'], 30)
        self.assertEqual(second['query_count'], 30)
        self.assertGreaterEqual(datetime.fromisoformat(second['started_at']) -
                                datetime.fromisoformat(first['finished_at']), timedelta(minutes=5))
        self.assertEqual(first['dates'], ['2026-11-07', '2026-11-08', '2026-11-09'])
        self.assertNotIn('"rows":', self.observer.path.read_text())

    async def test_only_missing_group_probed_and_full_scan_still_required(self):
        self.browser.outcomes[(2, '一教')] = 'empty'
        await self.observer.cycle(self.browser)
        self.assertEqual(len(self.browser.calls), 1)
        self.assertNotIn('first_complete', self.observer.state)
        last_empty = self.observer.state['last_empty_at']
        self.browser.outcomes.clear()
        self.browser.outcomes[(1, '政管')] = 'empty'
        await self.clock.sleep(60)
        await self.observer.cycle(self.browser)
        self.assertEqual(self.observer.state['sentinel'], [1, '政管'])
        self.assertNotIn('first_complete', self.observer.state)
        self.browser.calls.clear()
        await self.observer.cycle(self.browser)
        self.assertEqual(len(self.browser.calls), 1)
        self.assertGreater(self.observer.state['last_empty_at'], last_empty)

    async def test_network_not_equivalent_to_empty(self):
        self.browser.outcomes[(2, '一教')] = 'network'
        await self.observer.cycle(self.browser)
        self.assertNotIn('last_empty_at', self.observer.state)
        self.assertNotIn('first_complete', self.observer.state)
        self.assertEqual(self.observer.state['observations'][0]['outcome'], 'network')

    async def test_rate_limit_waits_before_next_probe(self):
        async def limited(*args):
            return {'outcome': 'rate_limited', 'http_status': 429, 'retry_after_seconds': 600}, None
        self.browser.query = limited
        await self.observer.cycle(self.browser)
        self.assertEqual(datetime.fromisoformat(self.observer.state['next_probe_at']) - self.clock.now(),
                         timedelta(minutes=10))
        self.assertNotIn('last_empty_at', self.observer.state)

    async def test_failed_confirmation_retains_first_but_not_confirmed(self):
        await self.observer.cycle(self.browser)
        first = copy.deepcopy(self.observer.state['first_complete'])
        self.browser.outcomes[(0, '二教')] = 'empty'
        await self.observer.cycle(self.browser)
        self.assertEqual(self.observer.state['first_complete'], first)
        self.assertNotIn('confirmation_candidate', self.observer.state)
        self.assertNotIn('confirmed_pair', self.observer.state)
        self.assertEqual(self.observer.state['confirmation_failures'], 1)

    async def test_resume_preserves_confirmation_and_no_duplicate_after_finish(self):
        await self.observer.cycle(self.browser)
        resumed = Observer(self.folder.name, date(2026, 11, 7), self.clock.now, self.clock.sleep)
        await resumed.run(self.browser, idle)
        self.assertEqual(resumed.state['result'], 'confirmed')
        count = len(self.browser.calls)
        await resumed.run(self.browser, idle)
        self.assertEqual(len(self.browser.calls), count)

    async def test_busy_production_defers_without_queries(self):
        states = ['collector_running', 'collector_status_unavailable', 'idle']
        async def busy():
            return states.pop(0) if states else 'idle'
        await self.observer.run(self.browser, busy)
        self.assertGreaterEqual(self.browser.calls[0][0], datetime(2026, 11, 7, 0, 2, tzinfo=TZ))
        self.assertEqual(len(self.observer.state['deferrals']), 2)

    async def test_deadline_no_late_queries(self):
        self.clock.value = datetime(2026, 11, 7, 12, 1, tzinfo=TZ)
        await self.observer.run(self.browser, idle)
        self.assertEqual(self.observer.state['result'], 'cutoff')
        self.assertEqual(len(self.browser.calls), 0)

    async def test_request_budget(self):
        self.observer.state['max_requests'] = 2
        await self.observer.run(self.browser, idle)
        self.assertEqual(self.observer.state['result'], 'budget_exhausted')
        self.assertEqual(len(self.browser.calls), 2)

    async def test_access_stops_without_retry(self):
        self.browser.outcomes[(2, '一教')] = 'access'
        await self.observer.run(self.browser, idle)
        self.assertEqual(self.observer.state['result'], 'access')
        self.assertEqual(len(self.browser.calls), 1)

    async def test_no_stale_absolute_dates_across_midnight(self):
        self.clock.value = datetime(2026, 11, 6, 23, 59, 59, tzinfo=TZ)
        original = self.browser.query
        async def crossing(offset, building):
            await self.clock.sleep(2)
            return await original(offset, building)
        self.browser.query = crossing
        entry, value = await self.observer.request(self.browser, 2, '一教', 'baseline')
        self.assertEqual(entry['outcome'], 'date_changed')
        self.assertIsNone(value)

    async def test_pre_midnight_target_refused(self):
        self.clock.value -= timedelta(minutes=1)
        with self.assertRaises(ValueError):
            await self.observer.request(self.browser, 2, '一教')
        self.assertEqual(len(self.browser.calls), 0)

    def test_restart_wrong_date_refused(self):
        self.observer.save()
        with self.assertRaises(ValueError):
            Observer(self.folder.name, date(2026, 11, 8))


if __name__ == '__main__':
    unittest.main()
