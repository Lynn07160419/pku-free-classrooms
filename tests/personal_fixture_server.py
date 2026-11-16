"""Isolated browser-test server: synthetic public data, temporary personal DB, no collector."""
import argparse
import json
import sys
import tempfile
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import serve
from personal_api import PersonalAPI
from personal_calendar import BUILDINGS

parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=0);parser.add_argument('--image-import',action='store_true');args=parser.parse_args()
fixture=json.loads((ROOT/'tests/fixtures/2026-09-28_100728/snapshot.json').read_text())
fixture['fetched_at']='2026-11-05T12:00:00+08:00'
fixture['queries']=[]
for date in ['2026-11-05','2026-11-06','2026-11-07']:
    for building in BUILDINGS:
        rows=[{'room':str(n),'cap':40,**{f'c{i}':'' for i in range(1,13)}} for n in [101,102,103]]
        rows[1]['c6']='占用';rows[2]['c5']='占用'
        fixture['queries'].append({'date':date,'building':building,'rows':rows})
status={'status':'ready','mode':'mobile','fetched_at':fixture['fetched_at']}

class Handler(serve.Handler):
    def log_message(self,*args):pass
    def do_GET(self):
        if not self.local_host():return self.send_error(403)
        path=urlsplit(self.path).path
        if path=='/api/data':
            return self.reply(200,{'snapshot':fixture,'config':json.loads((ROOT/'config/opening_hours.json').read_text()),'research':[], 'collector':status,'sync_mode':'mobile'})
        if path=='/api/collector/status':return self.reply(200,status)
        return super().do_GET()

with tempfile.TemporaryDirectory(prefix='pku-personal-browser-') as tmp:
    server=ThreadingHTTPServer(('127.0.0.1',args.port),Handler)
    host=f'127.0.0.1:{server.server_port}'
    serve.PERSONAL[host]=PersonalAPI(Path(tmp)/'test.sqlite3','http://'+host,secure=False,
                                   image_import=args.image_import)
    print(json.dumps({'url':'http://'+host}),flush=True)
    server.serve_forever()
