import copy
import io
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch
from urllib.error import HTTPError

from server_collector import COLLECTION_POLICY, TZ, UploadFailure, Worker, due_at, safe_query_record, upload
from build_server_collector import build, FILES

ROOT = Path(__file__).resolve().parents[1]


class CalendarTests(unittest.TestCase):
    def setUp(self):
        self.at = datetime(2026, 11, 4, tzinfo=TZ)
        self.state = {'enabled': True, 'status': 'network', 'cycle_date': '2026-11-04',
                      'cycle_started': self.at.isoformat(), 'attempts': 1}

    def test_finished_batch_never_schedules_another_run_on_the_same_day(self):
        for attempts in (1,2,3,4):
            self.state['attempts'] = attempts
            for minute in (0,5,15,30,129,130,131,480):
                self.assertEqual(due_at(self.state,self.at+timedelta(minutes=minute)),
                                 (self.at+timedelta(days=1)).replace(hour=2,minute=10))

    def test_success_waits_until_tomorrow_and_restart_catches_up(self):
        self.state['full_day'] = True
        self.assertEqual(due_at(self.state, self.at+timedelta(hours=12)),
                         (self.at+timedelta(days=1)).replace(hour=2,minute=10))
        later = self.at+timedelta(days=3, hours=9)
        self.assertEqual(due_at(self.state, later), later.replace(hour=2,minute=10))

    def test_new_day_waits_until_0210_then_becomes_due(self):
        day=self.at+timedelta(days=1)
        planned=day.replace(hour=2,minute=10)
        for at in (day,planned-timedelta(seconds=1),planned,planned+timedelta(seconds=5)):
            due=due_at(self.state,at)
            self.assertEqual(due,planned)
            self.assertEqual(at>=due,at>=planned)

    def test_schedule_uses_beijing_day_even_when_clock_is_utc(self):
        at=datetime(2026,11,4,16,30,tzinfo=timezone.utc)
        self.assertEqual(due_at(self.state,at),datetime(2026,11,5,2,10,tzinfo=TZ))

    def test_disabled_and_manual_attention_never_autoretry(self):
        for status in ['access','format','login']:
            self.state['status'] = status
            self.assertIsNone(due_at(self.state, self.at+timedelta(days=2)))
        self.state.update(status='ready',enabled=False)
        self.assertIsNone(due_at(self.state, self.at))

    def test_delayed_first_batch_runs_once_without_an_additional_time_slot(self):
        self.state['cycle_started'] = self.at.replace(hour=8).isoformat()
        self.assertEqual(due_at(self.state,self.at.replace(hour=8)),
                         (self.at+timedelta(days=1)).replace(hour=2,minute=10))
        self.state['attempts']=0
        self.assertEqual(due_at(self.state,self.at.replace(hour=8)),self.at.replace(hour=2,minute=10))


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.worker = Worker(self.root,self.root/'socket',ROOT/'extension/collector-core.js',self.root/'token')
        self.at = datetime(2026,9,28,12,tzinfo=TZ)
        self.snapshot = json.loads((ROOT/'tests/fixtures/2026-09-28_100728/snapshot.json').read_text())
        self.snapshot['schema_version'] = 2
        self.page = AsyncMock()
        self.page.url = 'https://portal.pku.edu.cn/publicQuery/#/freeClassroom'
        response = type('Response',(),{'status':200})()
        self.page.goto.return_value = response
        self.page.evaluate.return_value = {'snapshot':self.snapshot}
        self.worker.page = self.page
        # Batch validation is tested here; real lifecycle behavior has separate tests.
        self.worker.ensure_browser = AsyncMock()
        self.worker.close_browser = AsyncMock()

    def tearDown(self):
        self.tmp.cleanup()

    def test_status_reports_daily_time_and_next_attempt(self):
        self.worker.state.update(enabled=True,status='ready',cycle_date='2026-09-28',attempts=1)
        with patch('server_collector.now',return_value=self.at):
            status=self.worker.status()
        self.assertEqual(status['schedule'],'daily_single_batch')
        self.assertEqual(status['schedule_time'],'02:10')
        self.assertEqual(status['schedule_timezone'],'Asia/Shanghai')
        self.assertEqual(status['next_attempt'],'2026-09-29T02:10:00+08:00')

    async def test_success_requires_real_upload_to_enable(self):
        with patch('server_collector.now',return_value=self.at):
            self.assertIn('error',await self.worker.command('enable'))
            with patch('server_collector.upload',return_value={'ok':True}):
                await self.worker.collect()
            self.assertEqual(self.worker.state['status'],'ready')
            self.assertTrue((await self.worker.command('enable'))['enabled'])
        restored = Worker(self.root,self.root/'socket',ROOT/'extension/collector-core.js',self.root/'token')
        self.assertTrue(restored.state['enabled'])
        self.assertEqual(restored.path.stat().st_mode & 0o777,0o600)

    async def test_older_capture_does_not_prove_successful_publication(self):
        with patch('server_collector.upload',return_value={'skipped':True}):
            await self.worker.collect()
        self.assertNotIn('verified_upload_date',self.worker.state)
        self.assertIn('error',await self.worker.command('enable'))

    async def test_incomplete_batch_keeps_previous_snapshot_and_does_not_upload(self):
        self.snapshot['queries'] = self.snapshot['queries'][:20]
        self.worker.state.update(last_success='previous',fetched_at='previous')
        with patch('server_collector.upload',return_value={'ok':True}) as publish:
            await self.worker.collect()
        self.assertEqual(self.worker.state['status'],'pending')
        self.assertFalse(self.worker.state['full_day'])
        self.assertEqual(self.worker.state['last_success'],'previous')
        self.assertEqual(self.worker.state['fetched_at'],'previous')
        publish.assert_not_called()

    async def test_upload_retries_reuse_the_validated_snapshot(self):
        with patch('server_collector.upload',side_effect=[UploadFailure(True),{'ok':True}]) as publish, \
             patch('server_collector.asyncio.sleep',new=AsyncMock()):
            await self.worker.collect()
        self.assertEqual(self.worker.state['status'],'ready')
        self.assertEqual(publish.call_count,2)
        self.page.evaluate.assert_awaited_once()
        self.assertIs(publish.call_args_list[0].args[0],publish.call_args_list[1].args[0])

    async def test_upload_authentication_failure_is_not_retried(self):
        with patch('server_collector.upload',side_effect=UploadFailure(False)) as publish:
            await self.worker.collect()
        self.assertEqual(self.worker.state['status'],'upload')
        publish.assert_called_once()

    async def test_upload_retries_are_bounded_and_preserve_previous_success(self):
        self.worker.state['last_success']='previous'
        with patch('server_collector.upload',side_effect=UploadFailure(True)) as publish, \
             patch('server_collector.asyncio.sleep',new=AsyncMock()):
            await self.worker.collect()
        self.assertEqual(self.worker.state['status'],'upload')
        self.assertEqual(self.worker.state['last_success'],'previous')
        self.assertEqual(publish.call_count,3)
        self.page.evaluate.assert_awaited_once()

    async def test_temporary_portal_navigation_error_is_retried_within_the_batch(self):
        response=type('Response',(),{'status':200})()
        self.page.goto.side_effect=[RuntimeError('temporary navigation failure'),response]
        with patch('server_collector.upload',return_value={'ok':True}), \
             patch('server_collector.asyncio.sleep',new=AsyncMock()):
            await self.worker.collect()
        self.assertEqual(self.worker.state['status'],'ready')
        self.assertEqual(self.page.goto.await_count,2)
        self.page.evaluate.assert_awaited_once()

    async def test_bad_snapshot_preserves_previous_success(self):
        self.worker.state['last_success']='old'
        self.snapshot['queries'].pop()
        with patch('server_collector.upload') as publish:
            await self.worker.collect()
        publish.assert_not_called()
        self.assertEqual(self.worker.state['status'],'format')
        self.assertEqual(self.worker.state['last_success'],'old')

    async def test_login_redirect_does_not_run_collector_or_leak_url(self):
        self.page.url='https://iaaa.pku.edu.cn/login?secret=test-session'
        await self.worker.collect()
        self.page.evaluate.assert_not_called()
        self.assertEqual(self.worker.state['status'],'access')
        self.assertNotIn('test-session',self.worker.path.read_text())

    async def test_upload_error_is_bounded_and_redacted(self):
        with patch('server_collector.upload',side_effect=RuntimeError('sensitive-upload-token')):
            await self.worker.collect()
        self.assertEqual(self.worker.state['status'],'upload')
        self.assertNotIn('sensitive',self.worker.path.read_text())

    async def test_query_evidence_is_private_and_not_sent_with_snapshot(self):
        async def evaluate(_expression):
            await self.worker.query_result({'date':'2026-09-30','day':'后天','building':'一教',
                'requested_at':'2026-09-28T12:00:00+08:00','outcome':'empty','http_status':200,
                'row_count':0,'reported_results':0,'elapsed_ms':81,
                'response_date':'2026-09-28T04:00:00Z',
                'url':'https://portal.pku.edu.cn/?secret=private-value','cookie':'private-value'})
            return {'snapshot':self.snapshot}
        self.page.evaluate.side_effect=evaluate
        with patch('server_collector.upload',return_value={'ok':True}) as publish:
            await self.worker.collect()
        evidence=self.root/self.worker.state['diagnostics_file']
        saved=json.loads(evidence.read_text())
        self.assertEqual(saved['queries'][0]['outcome'],'empty')
        self.assertEqual(saved['queries'][0]['http_status'],200)
        self.assertEqual(saved['queries'][0]['row_count'],0)
        self.assertNotIn('private-value',evidence.read_text()+self.worker.path.read_text())
        self.assertEqual(evidence.stat().st_mode & 0o777,0o600)
        self.assertEqual(evidence.parent.stat().st_mode & 0o777,0o700)
        self.assertNotIn('diagnostics_file',publish.call_args.args[0])
        self.assertEqual(self.worker.state['query_issues'][0]['building'],'一教')
        self.page.evaluate.side_effect=None
        with patch('server_collector.upload',return_value={'ok':True}):
            await self.worker.collect()
        self.assertTrue(evidence.exists())
        self.assertNotEqual(self.root/self.worker.state['diagnostics_file'],evidence)
        self.assertEqual(self.worker.state['query_issues'],[])

    async def test_diagnostic_disk_failure_does_not_stop_upload(self):
        (self.root/'diagnostics').write_text('A file blocks the diagnostic directory')
        with patch('server_collector.upload',return_value={'ok':True}) as publish:
            await self.worker.collect()
        publish.assert_called_once()
        self.assertEqual(self.worker.state['status'],'ready')
        self.assertEqual(self.worker.state['diagnostics_error'],'诊断记录写入失败')

    async def test_recovery_clears_current_issue_but_retains_all_request_evidence(self):
        async def evaluate(_expression):
            for attempt in range(1,COLLECTION_POLICY['maxAttempts']+1):
                for query in self.snapshot['queries']:
                    await self.worker.query_result({'date':query['date'],'day':query['day'],
                        'building':query['building'],'requested_at':'2026-09-28T12:00:00+08:00',
                        'outcome':'ok' if attempt==4 else 'empty','http_status':200,
                        'row_count':25 if attempt==4 else 0,'request_attempt':attempt})
            return {'snapshot':self.snapshot}
        self.page.evaluate.side_effect=evaluate
        with patch('server_collector.upload',return_value={'ok':True}):
            await self.worker.collect()
        log=json.loads((self.root/self.worker.state['diagnostics_file']).read_text())
        self.assertEqual(len(log['queries']),120)
        self.assertEqual(self.worker.state['request_count'],120)
        self.assertEqual(self.worker.state['retry_count'],90)
        self.assertEqual(self.worker.state['query_issues'],[])
        self.assertEqual(self.worker.state['unresolved_queries'],[])

    async def test_scheduled_and_manual_runs_are_distinguishable(self):
        with patch.object(self.worker,'collect',new=AsyncMock()):
            self.worker.start_collection('scheduled')
            await self.worker.task
            self.assertEqual(self.worker.state['trigger'],'scheduled')
            await self.worker.command('run')
            await self.worker.task
            self.assertEqual(self.worker.state['trigger'],'manual')

    async def test_login_excludes_scheduled_and_manual_collection(self):
        self.worker.state['enabled']=True
        await self.worker.command('login')
        self.assertIsNone(due_at(self.worker.state,self.at))
        self.assertIn('error',await self.worker.command('run'))

    async def test_failed_navigation_still_allows_remote_login_view(self):
        self.page.goto.side_effect=RuntimeError('private-login-url')
        result=await self.worker.command('login')
        self.assertNotIn('error',result)
        self.assertEqual(result['status'],'login')
        self.assertNotIn('private-login-url',json.dumps(result))


class UploadAndPackageTests(unittest.TestCase):
    def test_only_transient_upload_errors_are_retryable(self):
        with tempfile.TemporaryDirectory() as folder:
            token=Path(folder)/'token'
            token.write_text('test-key')
            for status,retryable in [(401,False),(403,False),(400,False),(429,True),(503,True)]:
                with self.subTest(status=status):
                    error=HTTPError('http://127.0.0.1:8792',status,'failure',{},io.BytesIO(b'{}'))
                    with patch('server_collector.build_opener') as opener:
                        opener.return_value.open.side_effect=error
                        with self.assertRaises(UploadFailure) as raised:
                            upload({},token)
                        self.assertEqual(raised.exception.retryable,retryable)

    def test_query_diagnostics_reject_private_identifiers_and_raw_errors(self):
        record={'date':'2026-11-07','day':'后天','building':'一教',
                'requested_at':'2026-11-05T00:00:00+08:00','outcome':'network',
                'transport_error':'sensitive error URL','http_status':'private-value',
                'response_date':'private-value','row_count':True,'token':'private-value'}
        clean=safe_query_record(record)
        self.assertEqual(clean['outcome'],'network')
        self.assertNotIn('private',json.dumps(clean))
        self.assertNotIn('row_count',clean)
        for value in [None,[],{'building':[]},{**record,'building':'private-value'},
                      {**record,'requested_at':'not-a-date'}]:
            self.assertIsNone(safe_query_record(value))

    def test_upload_409_newer_is_non_destructive(self):
        with tempfile.TemporaryDirectory() as folder:
            token = Path(folder)/'token'
            token.write_text('secret-test-token')
            error = HTTPError('http://127.0.0.1:8792',409,'Conflict',{},io.BytesIO(b'{"already_newer":true}'))
            with patch('server_collector.build_opener') as opener:
                opener.return_value.open.side_effect = error
                self.assertTrue(upload({},token)['skipped'])
                request = opener.return_value.open.call_args.args[0]
                self.assertEqual(request.full_url,'http://127.0.0.1:8792/api/mobile/upload')

    def test_package_has_only_whitelisted_source(self):
        import tarfile
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder)/'collector.tar.gz'
            build(dest)
            with tarfile.open(dest) as archive:
                self.assertEqual(set(archive.getnames()),{'pku-server-collector/'+p for p in FILES})
                for name,source in FILES.items():
                    self.assertEqual(archive.extractfile('pku-server-collector/'+name).read(),(ROOT/source).read_bytes())


if __name__ == '__main__':
    unittest.main()
