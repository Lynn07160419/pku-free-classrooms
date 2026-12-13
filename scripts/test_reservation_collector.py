import asyncio
import copy
import io
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from reservation_collector import (
    SpaceAccessDenied, SpaceLoginRequired, SpaceRedirectIncomplete,
    check_card, enter_space, parse_week, reservation_due_at,
)
from reservation_store import SPACE, released_dates
from server_collector import DAILY_COLLECTION_TIME, TZ, Worker

ROOT = Path(__file__).resolve().parents[1]
MONDAY = datetime(2026, 12, 14, tzinfo=TZ)


class ReservationDates(unittest.TestCase):
    def test_card_uses_known_status_labels_without_publishing_free_text(self):
        expected = dict(room='301', cap=5, floor=3, minimum_people=3)
        card = dict(room='301', cap='5', floor='3', minimum_people='3', popularity='18',
                    door='常开', screen='正常', usage='当前空闲', booking_label='今日已约满')
        result = check_card(card, expected)
        for field in ('door','screen','usage','booking_label'):
            self.assertEqual(result[field],card[field])
        for n in (5, 11):
            card.update(booking_label=f'今日{n}个时段')
            self.assertEqual(check_card(card, expected)['booking_label'], f'今日 {n} 个时段')
        card.update(booking_label='今日5个时段：非状态内容')
        self.assertEqual(check_card(card, expected)['booking_label'], '暂无信息')
        card.update(usage='使用中：不应公开的活动名', booking_label='今日剩余3个时段')
        result = check_card(card, expected)
        self.assertEqual(result['usage'], '暂无信息')
        self.assertEqual(result['booking_label'], '今日剩余3个时段')
        self.assertNotIn('活动名', str(result))
        for changed in (dict(popularity=None),dict(cap='15'),dict(room='302')):
            with self.assertRaises(ValueError):
                check_card({**card, **changed}, expected)

    def test_persistent_slots_beijing_catch_up_and_midnight(self):
        state = {'enabled': True}
        for h, m in [(2, 10), (8, 0), (11, 0), (14, 0), (17, 0), (20, 0), (23, 0)]:
            slot = MONDAY.replace(hour=h, minute=m)
            for step in (-1, 0, 50):
                at = (slot + timedelta(seconds=step)).astimezone(timezone.utc)
                self.assertEqual(reservation_due_at(state, at, DAILY_COLLECTION_TIME), slot)
            state['last_slot'] = slot.isoformat()
        self.assertEqual(reservation_due_at(state, slot, DAILY_COLLECTION_TIME),
                         MONDAY + timedelta(days=1, hours=2, minutes=10))
        reboot = MONDAY + timedelta(days=3, hours=19, minutes=30)
        self.assertEqual(reservation_due_at(state, reboot, DAILY_COLLECTION_TIME),
                         reboot.replace(hour=17, minute=0))
        self.assertIsNone(reservation_due_at({'enabled': False}, reboot, DAILY_COLLECTION_TIME))

    def test_release_boundary_and_new_year(self):
        self.assertEqual(released_dates(MONDAY - timedelta(minutes=1))[-1], '2026-12-20')
        self.assertEqual(released_dates(MONDAY.replace(hour=7, minute=59))[-1], '2026-12-20')
        self.assertEqual(released_dates(MONDAY.replace(hour=8).astimezone(timezone.utc))[-1], '2026-12-27')
        self.assertEqual(released_dates(MONDAY + timedelta(days=15))[-1], '2027-01-10')

    def test_week_is_transposed_without_treating_missing_states_as_free(self):
        dates = released_dates(MONDAY + timedelta(days=14))
        slots = [{'start':'08:00', 'end':'08:50'}, {'start':'09:00', 'end':'09:50'}]
        cells = ['sp-pt-cell'] * 5 + ['sp-pt-cell is-occ', 'sp-pt-cell is-unavail']
        week = dict(heading='514 - 预约时间预览', month='2026年12月', days=[d[5:] for d in dates],
                    rows=[dict(time='08:00-08:50', cells=cells),dict(time='09:00-09:50', cells=cells[::-1])])
        result = parse_week(week, '514', dates, slots)
        self.assertEqual(result[-2], {'date':'2027-01-02', 'states':'RF'})
        self.assertEqual(result[0]['states'], 'FU')
        with self.assertRaises(ValueError):
            parse_week(week, '516', dates, slots)
        for edit in (lambda x: x['days'].reverse(), lambda x: x['rows'].pop(),
                     lambda x: x['rows'][0]['cells'].pop(),
                     lambda x: x['rows'][0]['cells'].__setitem__(0, 'sp-pt-cell loading')):
            wrong = copy.deepcopy(week)
            edit(wrong)
            with self.assertRaises(ValueError):
                parse_week(wrong, '514', dates, slots)


class SpaceEntryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.page = Mock(url=SPACE)
        self.page.is_closed.return_value = False
        self.page.goto = AsyncMock(return_value=Mock(status=200))
        self.page.wait_for_url = AsyncMock(side_effect=TimeoutError('private-url'))
        self.link = Mock(count=AsyncMock(return_value=1), click=AsyncMock())
        self.prompt = Mock(count=AsyncMock(return_value=0))
        self.page.locator.side_effect = lambda selector: self.link if selector.startswith('a.') else self.prompt

    async def test_direct_entry_does_not_start_sign_in(self):
        await enter_space(self.page)
        self.page.goto.assert_awaited_once()
        self.link.click.assert_not_awaited()

    async def test_redirect_timeout_is_not_proof_that_login_expired(self):
        self.page.url = 'https://example.test/redirect?state=private-value'
        with redirect_stdout(io.StringIO()) as output, self.assertRaises(SpaceRedirectIncomplete):
            await enter_space(self.page)
        self.assertNotIn('private', output.getvalue())
        self.assertNotIn('example.test', output.getvalue())
        self.page.goto.assert_awaited_once()

    async def test_login_form_requires_user_input_and_is_never_retried(self):
        self.page.url = SPACE.replace('/space', '/login')
        async def request_login(**kwargs):
            self.page.url = 'https://example.test/sign-in'
        self.link.click.side_effect = request_login
        self.prompt.count.return_value = 1
        with self.assertRaises(SpaceLoginRequired):
            await enter_space(self.page)
        self.link.click.assert_awaited_once()
        self.page.goto.assert_awaited_once()

    async def test_interactive_login_hands_control_to_the_user(self):
        self.page.url = SPACE.replace('/space', '/login')
        await enter_space(self.page, interactive=True)
        self.link.click.assert_awaited_once()
        self.page.wait_for_url.assert_not_awaited()
        self.prompt.count.assert_not_awaited()

    async def test_home_redirect_stops_if_the_room_list_is_unreachable(self):
        self.page.url = SPACE.replace('/space', '/home')
        with self.assertRaises(SpaceRedirectIncomplete):
            await enter_space(self.page)
        self.assertEqual(self.page.goto.await_count, 2)
        self.link.click.assert_not_awaited()

    async def test_late_home_page_opens_space_once(self):
        self.page.url = SPACE.replace('/space', '/login')
        async def late_home(*args, **kwargs):
            self.page.url = SPACE.replace('/space', '/home/')
            raise TimeoutError()
        async def visit(*args, **kwargs):
            if self.page.goto.await_count == 2:
                self.page.url = SPACE
            return Mock(status=200)
        self.page.goto.side_effect = visit
        self.page.wait_for_url.side_effect = late_home
        await enter_space(self.page)
        self.assertEqual(self.page.goto.await_count, 2)
        self.link.click.assert_awaited_once()

    async def test_http_statuses_distinguish_authentication_denial_and_outage(self):
        for code, error in [(401, SpaceLoginRequired), (403, SpaceAccessDenied), (503, OSError)]:
            with self.subTest(code=code), self.assertRaises(error):
                self.page.goto.return_value = Mock(status=code)
                await enter_space(self.page)
        self.link.click.assert_not_awaited()


class BookingWorkerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        self.args = (base, base/'sock', ROOT/'extension/collector-core.js', base/'token')
        self.worker = Worker(*self.args)
        self.worker.state.update(enabled=True, status='ready', last_success='portal')
        self.worker.bookings.update(enabled=True, last_success='old')
        self.worker.ensure_browser = AsyncMock()
        self.worker.close_browser = AsyncMock()
        self.worker.publish = AsyncMock(return_value={'ok': True})
        self.at = MONDAY.replace(hour=2,minute=10)
        clock = patch('server_collector.now',return_value=self.at)
        clock.start()
        self.addCleanup(clock.stop)

    async def test_serial_portal_then_reservations_without_changing_daily_counts(self):
        worker = self.worker
        blocker = asyncio.Event()
        worker.collect = blocker.wait
        await worker.schedule(self.at)
        first = worker.task
        await worker.schedule(self.at)
        self.assertIs(first, worker.task)
        self.assertIn('error', await worker.command('run-reservations'))
        blocker.set()
        await first
        worker.state['status'] = 'pending'
        sample = dict(fetched_at=self.at.isoformat(), rooms=[{'days':[{'date':'2026-12-20'}]}], slots=[{}])
        with patch('server_collector.capture_reservations', return_value=sample):
            await worker.schedule(self.at)
            await worker.task
        self.assertEqual(worker.bookings['status'], 'ready')
        self.assertEqual(worker.state['status'], 'pending')
        self.assertEqual(worker.state['attempts'], 1)
        self.assertEqual(worker.state['last_success'], 'portal')
        worker.close_browser.assert_awaited_once()
        worker.publish.assert_awaited_once()
        restored = Worker(*self.args)
        await restored.schedule(self.at)
        self.assertIsNone(restored.task)
        self.assertEqual(restored.status()['reservations']['next_attempt'], MONDAY.replace(hour=8).isoformat())

    async def test_expired_login_preserves_previous_data_and_next_portal_run(self):
        with patch('server_collector.capture_reservations', side_effect=SpaceLoginRequired('private-url')):
            await self.worker.command('run-reservations')
            await self.worker.task
        state = self.worker.status()
        self.assertEqual(state['reservations']['status'], 'access')
        self.assertEqual(state['reservations']['last_success'], 'old')
        self.assertEqual(state['next_attempt'], self.at.isoformat())
        self.assertFalse(state['running'])
        self.assertNotIn('private-url', self.worker.path.read_text())
        self.worker.publish.assert_not_awaited()
        self.worker.close_browser.assert_awaited_once()

    async def test_entry_failures_have_distinct_messages_and_preserve_the_next_slot(self):
        for failure, status in [(SpaceRedirectIncomplete, 'redirect'), (SpaceAccessDenied, 'denied')]:
            with self.subTest(status=status), patch('server_collector.capture_reservations',
                                                   side_effect=failure('private-url')):
                await self.worker.command('run-reservations')
                await self.worker.task
                booking = self.worker.status()['reservations']
                self.assertEqual(booking['status'], status)
                self.assertNotIn('重新登录', booking['message'])
                self.assertEqual(booking['last_success'], 'old')
                self.assertEqual(booking['next_attempt'], MONDAY.replace(hour=8).isoformat())
                self.assertNotIn('private-url', self.worker.path.read_text())
        self.worker.publish.assert_not_awaited()

    async def test_abandoned_booking_login_releases_browser_and_resumes_scheduling(self):
        with patch('server_collector.enter_space', new=AsyncMock()):
            await self.worker.command('login-reservations')
        self.assertIn('error', await self.worker.command('run'))
        await self.worker.schedule(self.at + timedelta(minutes=31))
        self.assertEqual(self.worker.bookings['status'], 'access')
        self.assertIsNotNone(self.worker.status()['next_attempt'])
        self.worker.close_browser.assert_awaited_once()
        self.assertIn('error', await self.worker.command('finish-reservations'))
        self.assertIsNone(self.worker.task)

    async def test_manual_sign_in_only_reports_a_visible_room_list(self):
        worker = self.worker
        worker.context = Mock()
        worker.page = page = Mock(url='https://example.test/login?state=private-value')
        page.is_closed.return_value = False
        self.assertNotIn('room_list_visible', (await worker.command('status'))['reservations'])
        with patch('server_collector.enter_space', new=AsyncMock()):
            await worker.command('login-reservations')
        for address in (page.url, SPACE.replace('/space','/login'), SPACE.replace('/space','/home')):
            page.url = address
            state = await worker.command('status')
            self.assertNotIn('private-value', str(state))
            self.assertFalse(state['reservations']['room_list_visible'])
        page.locator.assert_not_called()
        page.url = SPACE
        panel = page.locator.return_value.first
        panel.is_visible = AsyncMock(side_effect=[RuntimeError('navigating'), False, True])
        for expected in (False, False, True):
            state = await worker.command('status')
            self.assertEqual(state['reservations']['room_list_visible'], expected)
        self.assertNotIn('room_list_visible', worker.bookings)
        self.assertIsNone(worker.task)
        sample = dict(fetched_at=self.at.isoformat(), rooms=[{'days':[{'date':'2026-12-20'}]}], slots=[{}])
        with patch('server_collector.capture_reservations',return_value=sample):
            await worker.command('finish-reservations')
            await worker.task
        self.assertEqual(worker.bookings['trigger'], 'login_recovery')
        self.assertEqual(worker.bookings['status'], 'ready')
        self.assertIn('error', await worker.command('finish-reservations'))
        worker.publish.assert_awaited_once()
