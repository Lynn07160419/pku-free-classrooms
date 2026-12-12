import asyncio
import copy
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from server_collector import TZ, Worker

ROOT = Path(__file__).resolve().parents[1]


class BrowserLifecycleTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.worker = Worker(self.root, self.root/'socket',
                             ROOT/'extension/collector-core.js', self.root/'token')
        self.at = datetime(2026, 9, 28, 12, tzinfo=TZ)
        self.worker.state.update(enabled=True, status='ready', cycle_date='2026-09-28',
                                 attempts=1, last_success='previous')
        snapshot = json.loads((ROOT/'tests/fixtures/2026-09-28_100728/snapshot.json').read_text())
        snapshot['schema_version'] = 2
        self.result = {'snapshot': snapshot}
        self.browsers = []
        self.launch_failure = False
        self.close_failure = False
        self.query_started = asyncio.Event()
        self.hold_query = None
        self.start = self.enter_context(patch('server_collector.start_playwright',
                                             new=AsyncMock(side_effect=self.make_driver)))
        self.publish = self.enter_context(patch('server_collector.upload', return_value={'ok': True}))
        self.enter_context(patch('server_collector.now', return_value=self.at))
        self.logs = io.StringIO()
        self.enter_context(redirect_stdout(self.logs))

    def enter_context(self, manager):
        # Ubuntu 22.04 uses Python 3.10, before TestCase.enterContext was added.
        value = manager.__enter__()
        self.addCleanup(manager.__exit__, None, None, None)
        return value

    def make_driver(self):
        async def evaluate(_expression):
            self.query_started.set()
            if self.hold_query is not None:
                await self.hold_query.wait()
            return copy.deepcopy(self.result)

        page = SimpleNamespace(
            url='https://portal.pku.edu.cn/publicQuery/#/freeClassroom',
            goto=AsyncMock(return_value=SimpleNamespace(status=200)),
            is_closed=Mock(return_value=False), expose_function=AsyncMock(),
            evaluate=AsyncMock(side_effect=evaluate))

        async def close():
            if self.close_failure:
                raise TimeoutError('private-authentication-url')
            page.is_closed.return_value = True

        context = SimpleNamespace(pages=[page], close=AsyncMock(side_effect=close))

        async def launch(*_args, **_kwargs):
            if self.launch_failure:
                raise RuntimeError('private-authentication-url')
            return context

        driver = SimpleNamespace(
            chromium=SimpleNamespace(launch_persistent_context=AsyncMock(side_effect=launch)),
            stop=AsyncMock())
        self.browsers.append((driver, context, page))
        return driver

    async def wait_until(self, predicate):
        async def wait():
            while not predicate():
                await asyncio.sleep(0.005)
        await asyncio.wait_for(wait(), timeout=2)

    def assert_browser_released(self):
        self.assertIsNone(self.worker.context)
        self.assertIsNone(self.worker.page)
        self.assertIsNone(self.worker.playwright)
        self.assertFalse(self.worker.status()['browser_open'])
        driver, context, _page = self.browsers[-1]
        context.close.assert_awaited_once()
        driver.stop.assert_awaited_once()

    async def test_idle_service_and_status_start_no_browser_or_driver(self):
        server = asyncio.create_task(self.worker.serve())
        try:
            await self.wait_until(self.worker.socket_path.exists)
            reader, writer = await asyncio.open_unix_connection(str(self.worker.socket_path))
            writer.write(b'{"action":"status"}\n')
            await writer.drain()
            status = json.loads(await reader.readline())
            writer.close()
            await writer.wait_closed()
            self.assertEqual(status['browser_mode'], 'on_demand')
            self.assertFalse(status['browser_open'])
            self.assertEqual(status['next_attempt'], '2026-09-29T02:10:00+08:00')
            self.start.assert_not_awaited()
            self.assertFalse(server.done())
        finally:
            self.worker.stop.set()
            await asyncio.wait_for(server, timeout=2)

    async def test_two_batches_reopen_the_same_profile_and_release_both_drivers(self):
        profile = self.root/'profile'
        profile.mkdir()
        (profile/'marker').write_text('existing-profile')
        for _ in range(2):
            result = await self.worker.command('run')
            self.assertTrue(result['running'])
            await self.worker.task
            self.assertEqual(self.worker.state['status'], 'ready')
            self.assert_browser_released()
            self.assertFalse(self.worker.stop.is_set())
        self.assertEqual(self.start.await_count, 2)
        self.assertEqual(self.publish.call_count, 2)
        for driver, _context, _page in self.browsers:
            self.assertEqual(driver.chromium.launch_persistent_context.call_args.args,
                             (str(profile),))
        self.assertEqual((profile/'marker').read_text(), 'existing-profile')

    async def test_manual_login_keeps_browser_until_finish_login_batch(self):
        login = await self.worker.command('login')
        self.assertTrue(login['browser_open'])
        self.assertIsNone(login['next_attempt'])
        self.assertIn('error', await self.worker.command('run'))
        self.browsers[0][1].close.assert_not_awaited()
        await self.worker.command('finish-login')
        await self.worker.task
        self.start.assert_awaited_once()
        self.assertEqual(self.worker.state['status'], 'ready')
        self.assertEqual(self.worker.state['trigger'], 'login_recovery')
        self.assertEqual(self.worker.status()['next_attempt'], '2026-09-29T02:10:00+08:00')
        self.assert_browser_released()

    async def test_scheduler_opens_collects_and_closes_when_daily_batch_is_due(self):
        self.worker.state['cycle_date'] = '2026-09-27'
        collect = self.worker.collect

        async def finish():
            try:
                await collect()
            finally:
                self.worker.stop.set()

        self.worker.collect = finish
        await asyncio.wait_for(self.worker.serve(), timeout=2)
        self.assertEqual(self.worker.state['trigger'], 'scheduled')
        self.assertEqual(self.worker.state['status'], 'ready')
        self.publish.assert_called_once()
        self.assertEqual(self.worker.status()['next_attempt'], '2026-09-29T02:10:00+08:00')
        self.assert_browser_released()

    async def test_failed_batches_close_browser_without_publishing_or_losing_last_success(self):
        for kind in ('access', 'format', 'network', 'pending'):
            with self.subTest(kind=kind):
                self.result = {'kind': kind}
                await self.worker.collect()
                self.assertEqual(self.worker.state['status'], kind)
                self.assertEqual(self.worker.state['last_success'], 'previous')
                self.assert_browser_released()
                self.assertFalse(self.worker.stop.is_set())
        self.publish.assert_not_called()

    async def test_cancelled_batch_closes_browser_and_rejects_competing_commands(self):
        self.hold_query = asyncio.Event()
        await self.worker.command('run')
        await asyncio.wait_for(self.query_started.wait(), timeout=2)
        self.assertIn('error', await self.worker.command('run'))
        self.assertIn('error', await self.worker.command('login'))
        self.start.assert_awaited_once()
        self.worker.task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await self.worker.task
        self.assert_browser_released()
        self.publish.assert_not_called()
        self.assertEqual(self.worker.state['last_success'], 'previous')

    async def test_launch_failure_stops_driver_and_redacts_error(self):
        self.launch_failure = True
        await self.worker.collect()
        self.assertEqual(self.worker.state['status'], 'network')
        self.browsers[0][0].stop.assert_awaited_once()
        self.assertIsNone(self.worker.playwright)
        self.assertIsNone(self.worker.context)
        self.publish.assert_not_called()
        self.assertNotIn('private-authentication-url', self.logs.getvalue()+self.worker.path.read_text())

    async def test_cleanup_failure_stops_driver_and_requests_process_group_restart(self):
        self.close_failure = True
        await self.worker.collect()
        self.assert_browser_released()
        self.assertTrue(self.worker.stop.is_set())
        self.assertNotIn('private-authentication-url', self.logs.getvalue())

    async def test_restart_during_manual_login_reopens_browser_and_shutdown_closes_it(self):
        self.worker.state['status'] = 'login'
        server = asyncio.create_task(self.worker.serve())
        try:
            await self.wait_until(lambda: self.worker.status()['browser_open'])
            self.assertEqual(self.worker.state['status'], 'login')
            self.publish.assert_not_called()
        finally:
            self.worker.stop.set()
            await asyncio.wait_for(server, timeout=2)
        self.assert_browser_released()


if __name__ == '__main__':
    unittest.main()
