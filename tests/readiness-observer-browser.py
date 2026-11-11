"""Exercise the real browser adapter with intercepted fixtures; no upstream calls."""
import asyncio
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from readiness_observer import PublicBrowser
from playwright.async_api import async_playwright


async def main():
    template = (ROOT / 'tests/fixtures/2026-09-28_100728/source-view.html').read_text()
    row = {'room': '101', 'cap': '25', **{f'c{i}': '' for i in range(1, 13)}}
    mode = 'ok'
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel='chrome', headless=True)
        try:
            context = await browser.new_context()
            calls = []
            async def route_handler(route):
                calls.append(route.request.method)
                if 'freeClassroom.html' in route.request.url:
                    return await route.fulfill(body=template, content_type='text/html')
                if mode == 'network':
                    return await route.abort('timedout')
                if mode == 'rate_limited':
                    return await route.fulfill(status=429, headers={'Retry-After': '600'})
                if mode == 'access':
                    return await route.fulfill(status=403)
                if mode == 'html':
                    return await route.fulfill(body='<html>login</html>', content_type='text/html')
                rows = [row] if mode == 'ok' else []
                if mode == 'format':
                    rows = [{**row, 'c12': 'bad'}]
                return await route.fulfill(json={'success': True, 'results': len(rows), 'rows': rows})
            await context.route('**/*', route_handler)
            adapter = PublicBrowser(await context.new_page())
            entry, periods = await adapter.template()
            assert entry['outcome'] == 'ok' and len(periods) == 12
            for mode, expected in [('ok', 'ok'), ('empty', 'empty'), ('format', 'format'),
                                   ('rate_limited', 'rate_limited'), ('access', 'access'),
                                   ('html', 'access'), ('network', 'network')]:
                entry, rows = await adapter.query(2, '一教')
                assert entry['outcome'] == expected, (mode, entry)
                assert 'room' not in json.dumps(entry) and 'Cookie' not in json.dumps(entry)
                if mode == 'rate_limited':
                    assert entry['retry_after_seconds'] == 600
            assert set(calls) == {'GET'}
            print('readiness browser fixture: 8 checks passed; GET only, no raw rows in evidence')
        finally:
            await browser.close()


asyncio.run(main())
