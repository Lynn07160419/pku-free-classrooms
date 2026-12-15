"""Exercise the collector, upload and an open classroom page with isolated fixtures."""
import asyncio
import io
import json
import os
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from mobile_server import MobileAPI
from reservation_collector import capture_reservations
from reservation_store import SPACE, BEIJING, released_dates

CATALOG = json.loads((ROOT/'config/reservation_rooms.json').read_text())
NOW = datetime(2026, 12, 12, 9, tzinfo=BEIJING)


def preview():
    """The next week is filled asynchronously. Read neither separators nor stale rows."""
    rooms = CATALOG['rooms']
    sections = []
    for building in dict.fromkeys(room['building'] for room in rooms):
        cards = ''.join(f"""
          <div class="sp-card" data-room-name="{r['room']}">
            <span class="cr-room-name">{r['room']}</span><span class="sp-free-tag">今日 5 个时段</span>
            <ul class="sp-features"><li>{r['floor']}层</li><li>可容纳 {r['cap']} 人</li>
              <li>至少 {r['minimum_people']} 人起约</li><li>热度 17%</li></ul>
            <span class="sp-dev">门禁<b class="sp-dev-state">常开</b></span>
            <span class="sp-dev">屏幕<b class="sp-dev-state">正常</b></span>
            <span class="sp-usage">当前空闲</span>
            <button class="sp-btn-preview" data-room-name="{r['room']}" onclick="show('{r['room']}',0)">预览</button>
          </div>""" for r in rooms if r['building'] == building)
        # The first building may already be open while aria-expanded still lags.
        sections.append(f"""<section class="sp-panel"><button class="sp-toggle" aria-expanded="false"
            data-toggles="0" onclick="changePanel(this)"><span class="sp-toggle-title">{building}</span></button>
            <div {'hidden' if sections else ''}>{cards}</div></section>""")
    return """<!doctype html><meta charset="utf-8"><div id="spaceAccordion">""" + ''.join(sections) + """
       </div><dialog id="previewModal"><h5 id="previewModalLabel"></h5>
       <b class="sp-preview-week-label">2026年12月</b>
       <button class="sp-next-week" onclick="show(activeRoom,7)">下一周</button>
       <table></table><div class="modal-footer"><button onclick="this.closest('dialog').close()">关闭</button></div></dialog>
       <script>
       const days=""" + json.dumps(released_dates(NOW)) + """,slots=""" + json.dumps(CATALOG['slots']) + """;
       const modal=document.querySelector('dialog');let activeRoom;
       function changePanel(button) {
         const body=button.nextElementSibling;
         button.dataset.toggles=Number(button.dataset.toggles)+1;
         body.className='collapsing';
         body.hidden=!body.hidden;
         setTimeout(()=>{
           body.className='collapse';
           button.setAttribute('aria-expanded', String(!body.hidden));
         },50);
         // A late page initialization can collapse a just-opened building.
         if(button===document.querySelectorAll('.sp-toggle')[1] && button.dataset.toggles==='1'){
           setTimeout(()=>{body.hidden=true;button.setAttribute('aria-expanded','false');},220);
         }
       }
       function show(room,i) {
         activeRoom=room;
         if (!modal.open) modal.showModal();
         modal.querySelector('h5').textContent=room+' - 预约时间预览';
         setTimeout(()=>{
           const week=days.slice(i,i+7);
           modal.querySelector('table').innerHTML='<thead><tr>'+week.map(d=>'<th class="sp-pt-day-date">'+d.slice(5)+'</th>').join('')+'</tr></thead><tbody>'+
             slots.map((s,j)=>'<tr><td class="sp-pt-time">'+s.start+'-'+s.end+'</td>'+week.map((_,k)=>
               '<td class="sp-pt-cell'+(j===1?' is-unavail':i&&k===6?' is-occ':'')+'"></td>').join('')+'</tr>').join('<tr class="sp-pt-sep"><td></td></tr>')+'</tbody>';
         },25);
       }</script>"""


async def check(browser, folder):
    at = NOW
    token = 'x'*32
    api = MobileAPI(ROOT, folder, token, now=lambda: at)
    def request(path, payload=None):
        raw = json.dumps(payload).encode()
        env = {'PATH_INFO':path, 'REQUEST_METHOD':'POST' if payload else 'GET',
               'CONTENT_LENGTH':str(len(raw)), 'wsgi.input':io.BytesIO(raw)}
        if payload:
            env['HTTP_AUTHORIZATION'] = 'Bearer ' + token
        statuses = []
        data = b''.join(api(env,lambda status,_:statuses.append(status)))
        assert statuses == ['200 OK'], (path,statuses)
        return json.loads(data)
    portal = json.loads((ROOT/'tests/fixtures/2026-09-28_100728/snapshot.json').read_text())
    portal['fetched_at'] = at.isoformat()
    for q in portal['queries']:
        q['date'] = (at.date()+timedelta(days=('今天','明天','后天').index(q['day']))).isoformat()
    request('/api/mobile/upload',portal)
    context = await browser.new_context(viewport={'width':390,'height':844})
    async def respond(route):
        url = urlsplit(route.request.url)
        if route.request.url == SPACE:
            return await route.fulfill(body=preview(), content_type='text/html')
        if url.hostname != 'example.test':
            return await route.abort()
        if url.path in ('/api/data','/api/collector/status'):
            return await route.fulfill(json=request(url.path))
        asset = ROOT/'site/dist'/(url.path.lstrip('/') or 'index.html')
        if asset.is_file() and asset.parent == ROOT/'site/dist':
            return await route.fulfill(path=asset,content_type='text/javascript' if asset.suffix=='.mjs' else None)
        return await route.fulfill(status=404, json={})
    await context.route('**/*', respond)
    source = await context.new_page()
    snapshot = await capture_reservations(source, at, lambda completed,total: None)
    assert await source.locator('.sp-toggle').evaluate_all('(buttons)=>buttons.map(b=>b.dataset.toggles)') == ['0','2','1']
    assert len(snapshot['rooms']) == 25 and all(r['days'][-1]['states']=='RU'+'R'*11 for r in snapshot['rooms'])
    request('/api/mobile/upload',snapshot)
    print('Published 25 rooms, 14 days, 4550 states to fixture API',flush=True)
    await source.close()
    page = await context.new_page()
    page.on('pageerror', lambda err: print('Fixture page error',str(err)[:100]))
    await page.clock.set_fixed_time(NOW)
    await page.add_init_script("localStorage.setItem('xushi-guide:done','seen')")
    await page.goto('https://example.test/')
    await page.wait_for_selector('#room-list',timeout=6000)
    await page.locator('#room-kind').select_option('reservation',force=True)
    await page.locator('#date').select_option('2026-12-20',force=True)
    await page.locator('.reservation-badge').first.click(timeout=4000)
    dialog = page.locator('.reservation-dialog')
    assert await dialog.locator('select').input_value() == '2026-12-20'
    times = [f"{slot['start']}–{slot['end']}" for slot in CATALOG['slots']]
    assert await dialog.locator('.reservation-group h3').all_text_contents() == ['上午','下午','晚上']
    assert await dialog.locator('.reservation-slot span').all_text_contents() == times
    labels = dialog.locator('.reservation-slot strong')
    assert await labels.all_text_contents() == ['已预约','不可预约'] + ['已预约']*11
    assert '采集' not in await dialog.inner_text()
    assert await dialog.locator('.reservation-equipment').count() == 0
    await dialog.locator('select').select_option('2026-12-19')
    assert await labels.all_text_contents() == ['可预约','不可预约'] + ['可预约']*11
    await dialog.locator('select').select_option('2026-12-20')
    book = dialog.locator('.reservation-book')
    assert await book.get_attribute('href') == 'https://bdkj.pku.edu.cn/space'
    assert await book.get_attribute('target') == '_blank'
    assert await book.get_attribute('rel') == 'noopener noreferrer'
    await dialog.locator('.reservation-rules summary').click()
    assert await dialog.locator('.reservation-rules li').count() == len(CATALOG['rules'])
    assert await dialog.locator('a, [role="link"]').count() == 1
    at += timedelta(hours=3)
    snapshot['fetched_at'] = at.isoformat()
    for row in snapshot['rooms']:
        row['days'][-1]['states'] = 'F'*13
        # On a date covered by both sources, only 504 is free for the entire day in 四教.
        if row['building'] == '四教' and row['room'] == '504':
            next(day for day in row['days'] if day['date'] == '2026-12-14')['states'] = 'F'*13
    request('/api/mobile/upload',snapshot)
    await page.evaluate("window.dispatchEvent(new Event('pageshow'))")
    await dialog.locator('.reservation-slot[data-state=F]').first.wait_for(timeout=5000)
    assert await dialog.locator('.reservation-slot span').all_text_contents() == times
    assert await labels.all_text_contents() == ['可预约']*13
    assert await dialog.locator('select').input_value() == '2026-12-20'
    assert await dialog.locator('.reservation-rules[open]').count() == 1
    assert '12:00' in await page.locator('#reservation-note').inner_text()
    assert await page.locator('#room-kind').input_value() == 'reservation'
    assert await page.locator('#date').input_value() == '2026-12-20'
    assert request('/api/data')['snapshot']['fetched_at'] == NOW.isoformat()
    await dialog.locator('[data-close-reservation]').click()
    await page.set_viewport_size({'width':1440,'height':900})
    views = await page.locator('.result-views').bounding_box()
    kind = await page.locator('.room-type-filter .web-trigger').bounding_box()
    assert views['y'] == kind['y'] and views['height'] == kind['height']
    print('Replaced just bookings, open list and detail received update and preserved selection')
    # The two-period limit applies at booking time, never to availability searches.
    await page.locator('#range-mode').click()
    await page.locator('#room-kind').select_option('all',force=True)
    await page.locator('#date').select_option('2026-12-14',force=True)
    await page.locator('#start').fill('08:00',force=True)
    await page.locator('#end').fill('22:30',force=True)
    await page.locator('#building-selector summary').click()
    await page.locator('[data-choose="四教"]').click()
    await page.locator('#building-selector summary').click()
    await page.locator('#only-free').check()
    assert await page.locator('#building-count').inner_text() == '1 间可预约'
    assert await page.locator('[data-reservation="四教-504"]').count() == 1
    assert '没有全程空闲' not in await page.locator('#plans').inner_text()
    await page.locator('[data-reservation="四教-504"]').click()
    assert '单次最多 2 节' in await dialog.locator('.reservation-intro').inner_text()
    assert await dialog.locator('a, [role="link"]').count() == 1
    assert await page.locator('[href*="bdkj.pku.edu.cn"]').count() == 1
    print('Full-day booking matches count alongside walk-in rooms with a separate booking rule')
    await context.close()


async def main():
    with tempfile.TemporaryDirectory() as folder:
        async with async_playwright() as driver:
            browser = await driver.chromium.launch(channel=os.getenv('PKU_BROWSER_CHANNEL', 'chromium'), headless=True, chromium_sandbox=True)
            try:
                await check(browser,Path(folder))
            finally:
                await browser.close()


if __name__ == '__main__':
    asyncio.run(main())
