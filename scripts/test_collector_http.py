import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from http.server import ThreadingHTTPServer
import serve
from collector import Collector

class BridgeHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory()
        cls.previous=serve.COLLECTOR
        cls.c=Collector(Path(cls.tmp.name))
        serve.COLLECTOR=cls.c
        cls.server=ThreadingHTTPServer(('127.0.0.1',0),serve.Handler)
        cls.url=f'http://127.0.0.1:{cls.server.server_port}'
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown();cls.server.server_close();cls.thread.join()
        serve.COLLECTOR=cls.previous;cls.tmp.cleanup()

    def request(self,path,body=None,headers=None):
        r=Request(self.url+path,data=json.dumps(body).encode() if body is not None else None,headers=headers or {})
        try:
            with urlopen(r) as response:return response.status,json.load(response)
        except HTTPError as e:return e.code,json.load(e) if e.headers.get('Content-Type','').startswith('application/json') else None

    def test_external_origin_cannot_trigger_refresh(self):
        self.assertEqual(self.request('/api/refresh',{}, {'Origin':'https://example.org'})[0],403)

    def test_collector_requires_local_token(self):
        self.assertEqual(self.request('/api/collector/claim',{})[0],403)
        self.assertEqual(self.request('/api/collector/progress',{'completed':1})[0],403)
        code,body=self.request('/api/collector/claim',{}, {'Authorization':'Bearer '+self.c.token})
        self.assertEqual(code,200);self.assertIn('job',body)

    def test_status_never_discloses_token_or_job_id(self):
        code,body=self.request('/api/collector/status')
        self.assertEqual(code,200);self.assertNotIn(self.c.token,json.dumps(body));self.assertNotIn('job',body)

    def test_host_validation_blocks_rebinding(self):
        self.assertEqual(self.request('/api/collector/status',headers={'Host':'example.org'})[0],403)

if __name__=='__main__':unittest.main()
