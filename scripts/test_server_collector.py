import copy
import io
import json
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch
from urllib.error import HTTPError

from server_collector import TZ, Worker, due_at, safe_query_record, upload
from build_server_collector import build, FILES

ROOT = Path(__file__).resolve().parents[1]


class CalendarTests(unittest.TestCase):
    def setUp(self):
        self.at = datetime(2026, 11, 4, tzinfo=TZ)
        self.state = {'enabled': True, 'status': 'network', 'cycle_date': '2026-11-04',
                      'cycle_started': self.at.isoformat(), 'attempts': 1}

    def test_midnight_and_bounded_retries(self):
        for attempts, minute in [(1,5),(2,15),(3,30)]:
            self.state['attempts'] = attempts
            self.assertEqual(due_at(self.state, self.at), self.at+timedelta(minutes=minute))
        self.state['attempts'] = 4
        self.assertEqual(due_at(self.state, self.at), self.at+timedelta(days=1))

    def test_success_waits_until_tomorrow_and_restart_catches_up(self):
        self.state['full_day'] = True
        self.assertEqual(due_at(self.state, self.at+timedelta(hours=12)), self.at+timedelta(days=1))
        later = self.at+timedelta(days=3, hours=9)
        self.assertEqual(due_at(self.state, later), later.replace(hour=0))

    def test_disabled_and_manual_attention_never_autoretry(self):
        for status in ['access','format','login']:
            self.state['status'] = status
            self.assertIsNone(due_at(self.state, self.at+timedelta(days=2)))
        self.state.update(status='ready',enabled=False)
        self.assertIsNone(due_at(self.state, self.at))

    def test_delayed_first_attempt_retries_are_spaced(self):
        self.state['cycle_started'] = self.at.replace(hour=8).isoformat()
        self.assertEqual(due_at(self.state, self.at.replace(hour=8)), self.at.replace(hour=8,minute=5))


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

    def tearDown(self):
        self.tmp.cleanup()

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

    async def test_partial_dates_upload_without_fabricating_missing_day(self):
        self.snapshot['queries'] = self.snapshot['queries'][:20]
        with patch('server_collector.upload',return_value={'ok':True}) as publish:
            await self.worker.collect()
        self.assertEqual(self.worker.state['status'],'partial')
        self.assertEqual(len(self.worker.state['available_dates']),2)
        self.assertFalse(self.worker.state['full_day'])
        self.assertEqual(len(publish.call_args.args[0]['queries']),20)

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
