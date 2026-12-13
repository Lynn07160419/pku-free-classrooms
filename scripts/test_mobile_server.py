import copy
import io
import json
import tempfile
import unittest
from unittest.mock import patch
from datetime import datetime, timedelta
from pathlib import Path
from mobile_server import MobileAPI, TZ
from reservation_store import SPACE, released_dates
from snapshot_store import latest_complete

ROOT = Path(__file__).resolve().parents[1]

class MobileAPITests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.at=datetime(2026,9,28,12,tzinfo=TZ)
        self.api=MobileAPI(ROOT,Path(self.temp.name),'test-token-'+'a'*32,now=lambda:self.at)
        self.snapshot=json.loads((ROOT/'tests/fixtures/2026-09-28_100728/snapshot.json').read_text())
        self.snapshot['fetched_at']=self.at.isoformat()
    def tearDown(self):self.temp.cleanup()
    def request(self,path,body=None,auth=True):
        payload=json.dumps(body).encode() if body is not None else b''
        env={'PATH_INFO':path,'REQUEST_METHOD':'POST' if body is not None else 'GET',
             'CONTENT_LENGTH':str(len(payload)),'wsgi.input':io.BytesIO(payload)}
        if auth:env['HTTP_AUTHORIZATION']='Bearer '+self.api.token
        status=[]
        response=b''.join(self.api(env,lambda s,h:status.append(s)))
        return int(status[0].split()[0]),json.loads(response)
    def test_authenticated_upload_and_public_read(self):
        self.assertEqual(self.request('/api/mobile/upload',self.snapshot,False)[0],401)
        self.assertEqual(self.request('/api/mobile/upload',self.snapshot)[0],200)
        code,data=self.request('/api/data',auth=False)
        self.assertEqual(code,200);self.assertEqual(data['sync_mode'],'mobile')
        self.assertEqual(len(data['snapshot']['queries']),30)
        self.assertNotIn(self.api.token,json.dumps(data))

    def test_personal_database_failure_does_not_break_public_query(self):
        import mobile_server
        self.request('/api/mobile/upload',self.snapshot)
        def call(path):
            status=[]
            result=mobile_server.application({'PATH_INFO':path,'REQUEST_METHOD':'GET'},lambda s,h:status.append(s))
            return int(status[0].split()[0]),json.loads(b''.join(result))
        with patch.object(mobile_server,'_app',self.api), patch.object(mobile_server,'_personal',None), patch.object(mobile_server,'PersonalAPI') as factory:
            factory.handles.side_effect=lambda p:p.startswith('/api/auth/')
            factory.side_effect=OSError('synthetic unavailable database')
            self.assertEqual(call('/api/auth/session')[0],503)
            self.assertEqual(call('/api/data')[0],200)

    def test_complete_days_publish_immediately_then_missing_day_is_added(self):
        self.snapshot['schema_version'] = 2
        partial = copy.deepcopy(self.snapshot)
        dates = sorted({q['date'] for q in partial['queries']})
        partial['queries'] = [q for q in partial['queries'] if q['date'] != dates[-1]]
        self.assertEqual(self.request('/api/mobile/upload',partial)[0],200)
        code, data = self.request('/api/data',auth=False)
        self.assertEqual(code,200)
        self.assertEqual(len(data['snapshot']['queries']),20)
        self.assertEqual(data['collector']['missing_dates'],[dates[-1]])
        # Independent readers receive the same new snapshot without authentication.
        other = MobileAPI(ROOT,Path(self.temp.name),self.api.token,now=lambda:self.at)
        self.assertEqual(other.status()['fetched_at'],partial['fetched_at'])
        self.at += timedelta(minutes=1)
        self.snapshot['fetched_at'] = self.at.isoformat()
        self.assertEqual(self.request('/api/mobile/upload',self.snapshot)[0],200)
        self.assertEqual(self.request('/api/collector/status')[1]['missing_dates'],[])
        self.assertEqual(self.request('/api/mobile/upload',partial)[0],409)

    def test_a_missing_building_never_replaces_a_good_partial_day_snapshot(self):
        self.snapshot['schema_version'] = 2
        self.snapshot['queries'] = self.snapshot['queries'][:10]
        self.assertEqual(self.request('/api/mobile/upload',self.snapshot)[0],200)
        bad = copy.deepcopy(self.snapshot)
        bad['queries'].pop()
        self.assertEqual(self.request('/api/mobile/upload',bad)[0],400)
        self.assertEqual(len(self.request('/api/data')[1]['snapshot']['queries']),10)
    def test_partial_and_old_upload_preserve_snapshot(self):
        self.request('/api/mobile/upload',self.snapshot)
        original=latest_complete(Path(self.temp.name))
        partial=copy.deepcopy(self.snapshot);partial['queries'].pop()
        self.assertEqual(self.request('/api/mobile/upload',partial)[0],400)
        code,reply=self.request('/api/mobile/upload',self.snapshot)
        self.assertEqual(code,409);self.assertTrue(reply['already_newer'])
        self.assertEqual(latest_complete(Path(self.temp.name)),original)
    def test_only_whitelisted_data_is_saved(self):
        self.snapshot['cookies']='never-store'
        self.snapshot['queries'][0]['rows'][0]['password']='never-store'
        self.request('/api/mobile/upload',self.snapshot)
        self.assertNotIn('never-store',json.dumps(latest_complete(Path(self.temp.name))))
    def test_invalid_date_and_empty_server(self):
        self.assertEqual(self.request('/api/data')[0],503)
        self.snapshot['fetched_at']='2026-09-28T10:00:00+08:00'
        self.assertEqual(self.request('/api/mobile/upload',self.snapshot)[0],400)
    def test_local_collector_endpoints_not_exposed(self):
        self.assertEqual(self.request('/api/collector/claim',{})[0],405)
        self.assertEqual(self.request('/api/refresh',{})[0],405)
        self.assertEqual(self.request('/.runtime/collector-token')[0],404)

    def test_booking_sync_is_atomic_separate_and_visible_on_the_existing_poll(self):
        path = '/api/mobile/upload'
        self.assertEqual(self.request(path,self.snapshot)[0],200)
        capture = json.loads((ROOT/'config/reservation_rooms.json').read_text())
        capture.update(kind='reservations',source=SPACE,fetched_at=self.at.isoformat())
        for r in capture['rooms']:
            r.update(days=[{'date':d,'states':'RUF'+'F'*10} for d in released_dates(self.at)],
                     popularity=10, extra_field='private-data')
        self.assertEqual(self.request(path,capture,auth=False)[0],401)
        self.assertEqual(self.request(path,capture)[0],200)
        status = self.request('/api/collector/status')[1]
        self.assertEqual(status['reservation_fetched_at'],self.at.isoformat())
        self.assertEqual(self.request(path,capture)[0],409)
        self.at += timedelta(minutes=2)
        capture['fetched_at'] = self.at.isoformat()
        capture['rooms'][0]['days'][1]['states'] = 'R'*13
        target = self.api.data_dir/'reservations/latest.json'
        before = target.read_bytes()
        with patch('reservation_store.os.replace',side_effect=OSError('disk full')):
            self.assertEqual(self.request(path,capture)[0],503)
        for change in (lambda rooms:rooms.pop(),lambda rooms:[r['days'].pop() for r in rooms],
                       lambda rooms:[r['days'][0].update(date='2024-01-01') for r in rooms]):
            bad = copy.deepcopy(capture)
            change(bad['rooms'])
            self.assertEqual(self.request(path,bad)[0],400)
        self.assertEqual(target.read_bytes(),before)
        self.assertEqual(self.request(path,capture)[0],200)
        updated = self.request('/api/collector/status')[1]
        self.assertEqual(updated['fetched_at'],status['fetched_at'])
        self.assertEqual(updated['reservation_fetched_at'],self.at.isoformat())
        saved = self.request('/api/data')[1]['snapshot']
        self.assertEqual(saved['reservations']['source'], '北大空间')
        self.assertNotIn(SPACE, json.dumps(saved))
        self.assertEqual(saved['reservations']['rooms'][0]['days'][1]['states'],'R'*13)
        self.assertEqual(len(saved['queries']),30)
        self.assertNotIn(b'private-data',target.read_bytes())
        self.snapshot['fetched_at'] = self.at.isoformat()
        self.assertEqual(self.request(path,self.snapshot)[0],200)
        self.assertEqual(self.request('/api/data')[1]['snapshot']['reservations'],saved['reservations'])

if __name__=='__main__':unittest.main()
