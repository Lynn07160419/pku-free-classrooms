"""Real browser + local upload API. All portal requests use fixtures, never production."""
import asyncio
import json
import sys
import tempfile
import threading
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from wsgiref.simple_server import make_server, WSGIRequestHandler

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import server_collector
from mobile_server import MobileAPI
from snapshot_store import latest_complete
from playwright.async_api import async_playwright


class QuietHandler(WSGIRequestHandler):
    def log_message(self, *args):
        pass


async def main():
    fixture = ROOT/'tests/fixtures/2026-09-28_103104'
    rows = json.loads((fixture/'snapshot.json').read_text())['queries']
    template = (fixture/'source-view.html').read_text()
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder)
        token = base/'token'
        token.write_text('test-only-upload-key-'+'x'*32)
        api = MobileAPI(ROOT, base/'data', token.read_text())
        http = make_server('127.0.0.1',0,api,handler_class=QuietHandler)
        thread = threading.Thread(target=http.serve_forever,daemon=True)
        thread.start()
        server_collector.UPLOAD = f'http://127.0.0.1:{http.server_port}/api/mobile/upload'
        worker = server_collector.Worker(base,base/'control',ROOT/'extension/collector-core.js',token)
        mode = 'full'
        calls = []

        async def respond(route):
            url = urlsplit(route.request.url)
            calls.append(url.path)
            if url.hostname != 'portal.pku.edu.cn':
                return await route.abort()
            if url.path.endswith('freeClassroom.html'):
                return await route.fulfill(body=template,content_type='text/html')
            if url.path.endswith('retrClassRoomFree.do'):
                if mode == 'access':
                    return await route.fulfill(status=403,body='login required')
                query = parse_qs(url.query)
                data = next(q['rows'] for q in rows if q['building']==query['buildingName'][0] and q['day']==query['time'][0])
                if mode == 'partial' and query['time']==['后天']:
                    data=[]
                return await route.fulfill(json={'success':True,'results':len(data),'rows':data})
            return await route.fulfill(body='<html><title>Fixture portal</title></html>',content_type='text/html')

        try:
            async with async_playwright() as p:
                context = await p.chromium.launch_persistent_context(str(base/'profile'),channel='chrome',headless=True,chromium_sandbox=True)
                try:
                    await context.route('**/*',respond)
                    await context.add_init_script('const realTimer=setTimeout; window.setTimeout=(f,ms,...args)=>realTimer(f,ms===1000?1:ms,...args);')
                    worker.page=context.pages[0]
                    await worker.page.expose_function('pkuProgress',worker.progress)
                    await worker.collect()
                    assert worker.state['status']=='ready',worker.status()
                    assert len(latest_complete(base/'data')['queries'])==30
                    assert worker.state['completed']==30
                    assert len([u for u in calls if u.endswith('retrClassRoomFree.do')])==30
                    await context.add_cookies([{'name':'fixture-session','value':'retained','url':'https://portal.pku.edu.cn','expires':server_collector.now().timestamp()+3600}])
                    mode='partial'
                    await worker.collect()
                    assert worker.state['status']=='partial',worker.status()
                    previous=latest_complete(base/'data')
                    assert len(previous['queries'])==20
                    mode='access'
                    await worker.collect()
                    assert worker.state['status']=='access',worker.status()
                    assert latest_complete(base/'data')==previous
                    assert (await context.cookies())[0]['value']=='retained'
                finally:
                    await context.close()
                restored = await p.chromium.launch_persistent_context(str(base/'profile'),channel='chrome',headless=True,chromium_sandbox=True)
                try:
                    assert any(c['name']=='fixture-session' and c['value']=='retained' for c in await restored.cookies())
                finally:
                    await restored.close()
            print('PASS: real browser -> shared collector -> authenticated API -> persisted data; partial days, access failure and profile reuse')
        finally:
            http.shutdown()
            http.server_close()
            thread.join()


asyncio.run(main())
