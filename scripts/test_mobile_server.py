import copy
import io
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from mobile_server import MobileAPI, TZ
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

if __name__=='__main__':unittest.main()
