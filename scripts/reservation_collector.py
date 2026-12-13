"""Read room availability through the server browser's normal PKU Space UI."""
import asyncio
import json
import re
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

from reservation_store import BEIJING, SPACE, clean_reservations, released_dates

PREVIEW = '.sp-btn-preview[data-room-name]'
MODAL = '#previewModal'
PANEL = '#spaceAccordion .sp-panel'
DAILY_HOURS = range(8, 24, 3)
CARD_LABELS = {
    'door': r'常开|常闭|开门|关门|已开|已关|开启|关闭|在线|离线|正常|异常|未安装',
    'screen': r'正常|异常|在线|离线|已开|已关|开启|关闭|未安装',
    'usage': r'(?:当前|正在)?(?:空闲|使用中|占用中|占用|使用|已预约|未使用|未开放)',
    'booking_label': r'(?:今日|今天)?(?:已约满|约满|可约|可预约|不可约|不可预约|暂无余量|暂无可约时段|(?:剩余|剩|可约|可预约|余)\d{1,2}(?:个)?(?:时段|节|段)?)',
}


def reservation_due_at(state, at, daily):
    """Catch up only the most recent slot today, even after a long outage."""
    if not state.get('enabled') or state.get('status') == 'login':
        return None
    local = at.astimezone(BEIJING)
    slots = [local.replace(hour=h, minute=m, second=0, microsecond=0)
             for h, m in [daily, *((hour, 0) for hour in DAILY_HOURS)]]
    elapsed = [slot for slot in slots if slot <= local]
    if elapsed and state.get('last_slot') != elapsed[-1].isoformat():
        return elapsed[-1]
    return next((slot for slot in slots if slot > local), slots[0] + timedelta(days=1))


class SpaceLoginRequired(Exception):
    pass


class SpaceAccessDenied(Exception):
    pass


class SpaceRedirectIncomplete(Exception):
    pass


def space_page(address):
    """Return only a fixed page category. Redirect URLs can contain private data."""
    url = urlsplit(address)
    if url.scheme != 'https' or url.hostname != 'bdkj.pku.edu.cn':
        return 'other'
    return {'/space': 'space', '/home': 'home', '/login': 'login'}.get(url.path.rstrip('/'), 'other')


async def visit_space(page):
    response = await page.goto(SPACE, wait_until='domcontentloaded', timeout=25000)
    if response and response.status == 401:
        raise SpaceLoginRequired
    if response and response.status == 403:
        raise SpaceAccessDenied
    if response and response.status >= 400:
        raise OSError('space unavailable')


async def check_space_page(page):
    kind = space_page(page.url)
    if kind == 'space':
        return
    # Only check whether a login form is visible. Never read form values.
    if kind == 'login' or await page.locator('input[type="password"]:visible').count():
        raise SpaceLoginRequired
    raise SpaceRedirectIncomplete


IAAA_HOST = 'iaaa.pku.edu.cn'
# Two lines: user name, then password. Owner root, group pku-collector, mode 640.
SIGN_IN_FILE = Path('/etc/pku-space-login/account')
# Holds the sign-in file's mtime after a rejected login, so a wrong password is
# tried once and not again until the file changes.
SIGN_IN_FAILED = Path('/var/lib/pku-classrooms-collector/space-login-failed')

SIGN_IN_FORM = """() => {
    const shown = n => !!n && n.offsetParent !== null;
    const user = document.querySelector('#user_name'), pass = document.querySelector('#password');
    const extra = [...document.querySelectorAll('input')].filter(i => shown(i)
        && !['user_name', 'password', 'logon_button', 'redilogon_button'].includes(i.id)
        && !['checkbox', 'hidden', 'button', 'submit'].includes(i.type)).map(i => i.id || i.name);
    return {form: shown(user) && shown(pass), filled: !!(user?.value && pass?.value), extra};
}"""


def saved_sign_in():
    try:
        stamp = str(SIGN_IN_FILE.stat().st_mtime_ns)
        if SIGN_IN_FAILED.exists() and SIGN_IN_FAILED.read_text().strip() == stamp:
            print('服务器保存的账号上次登录失败，等待更新账号密码', flush=True)
            return None
        lines = SIGN_IN_FILE.read_text(encoding='utf-8').split('\n')
    except FileNotFoundError:
        return None
    except OSError:
        print('无法读取服务器保存的账号', flush=True)
        return None
    if len(lines) < 2 or not lines[0].strip() or not lines[1]:
        print('服务器保存的账号不完整', flush=True)
        return None
    return lines[0].strip(), lines[1], stamp


async def resume_remembered_sign_in(page):
    """Sign in again on the PKU sign-in page without a person.

    Use the page's remembered account when it fills both boxes, otherwise the
    account saved on the server. Any captcha, SMS or one-time code stops here.
    """
    if urlsplit(page.url).hostname != IAAA_HOST:
        return
    form = await page.evaluate(SIGN_IN_FORM)
    if not form['form']:
        return
    if form['extra']:
        print('统一认证需要额外验证，需手动登录', flush=True)
        return
    stamp = None
    if form['filled']:
        print('统一认证已记住账号，自动点击登录', flush=True)
    else:
        saved = saved_sign_in()
        if not saved:
            print('统一认证未保留登录信息，需手动登录', flush=True)
            return
        user, password, stamp = saved
        print('使用服务器保存的账号自动登录', flush=True)
        await page.locator('#user_name').fill(user)
        await page.locator('#password').fill(password)
        if not await page.locator('#remember_check').is_checked():
            await page.locator('#remember_text').click(timeout=5000)
    await page.locator('#logon_button').click(timeout=10000)
    try:
        await page.wait_for_url(lambda dest: space_page(dest) in ('space', 'home'),
                                wait_until='domcontentloaded', timeout=25000)
    except Exception:
        if page.is_closed():
            raise
        after = await page.evaluate(SIGN_IN_FORM) if urlsplit(page.url).hostname == IAAA_HOST else None
        if after and after['extra']:
            print('统一认证需要额外验证，需手动登录', flush=True)
        elif after and stamp:
            SIGN_IN_FAILED.write_text(stamp)
            print('服务器保存的账号未能登录，已暂停自动登录直到更新账号密码', flush=True)
        else:
            print('自动登录后未返回北大空间', flush=True)
        return
    if stamp:
        SIGN_IN_FAILED.unlink(missing_ok=True)


async def enter_space(page, *, interactive=False):
    """Follow the normal sign-in link once. Resume a remembered sign-in, else leave it to the user."""
    await visit_space(page)
    initial = space_page(page.url)
    print('北大空间入口', initial, flush=True)
    if initial == 'login':
        link = page.locator('a.ph-login-btn[href="/oauth"]')
        if await link.count() != 1:
            raise SpaceLoginRequired
        await link.click(timeout=12000)
        if interactive:
            return
    if not interactive and initial in ('login', 'other'):
        try:
            await page.wait_for_url(lambda dest: space_page(dest) in ('space', 'home'),
                                    wait_until='domcontentloaded', timeout=18000)
        except Exception:
            if page.is_closed():
                raise
            # Classify the actual landing page below, including a late return to /home.
            print('北大空间跳转未按时完成', space_page(page.url), flush=True)
            await resume_remembered_sign_in(page)
    if space_page(page.url) == 'home':
        await visit_space(page)
    await check_space_page(page)


# Read only fields shown on the room card. No application records or user details.
CARD = r"""card => {
    const text = node => node?.textContent.trim().replace(/\s+/g, '') || '';
    const field = selector => text(card.querySelector(selector));
    const feature = name => [...card.querySelectorAll('.sp-features li')]
        .map(text).find(t => t.includes(name))?.match(/\d+/)?.[0];
    const device = name => text([...card.querySelectorAll('.sp-dev')]
        .find(d => text(d).startsWith(name))?.querySelector('.sp-dev-state'));
    return {room:field('.cr-room-name'), cap:feature('可容纳'), minimum_people:feature('至少'),
        floor:feature('层'), popularity:feature('热度'), door:device('门禁'), screen:device('屏幕'),
        usage:field('.sp-usage'), booking_label:field('.sp-free-tag')};
}"""

WEEK = r"""modal => ({
    heading: modal.querySelector('#previewModalLabel')?.textContent.trim(),
    month: modal.querySelector('.sp-preview-week-label')?.textContent.trim(),
    days: [...modal.querySelectorAll('.sp-pt-day-date')].map(n => n.textContent.trim()),
    rows: [...modal.querySelectorAll('tbody .sp-pt-time')].map(t => ({
        time: t.textContent.trim(),
        cells: [...t.parentElement.querySelectorAll('.sp-pt-cell')].map(cell => cell.className)
    }))
})"""


def parse_week(week, room, dates, slots):
    if (not re.fullmatch(re.escape(room) + r'\s*-\s*预约时间预览', week['heading'] or '')
            or not any(d[:4] in (week['month'] or '') for d in dates)
            or week['days'] != [d[5:] for d in dates] or len(week['rows']) != len(slots)):
        raise ValueError('Unexpected room or calendar')
    days = [{'date': d, 'states': ''} for d in dates]
    states = {frozenset(): 'F', frozenset(['is-occ']): 'R', frozenset(['is-unavail']): 'U'}
    for slot, row in zip(slots, week['rows']):
        if (row['time'].replace(' ', '') != slot['start'] + '-' + slot['end']
                or len(row['cells']) != len(dates)):
            raise ValueError('Incomplete calendar')
        for day, cell in zip(days, row['cells']):
            classes = frozenset(cell.split())
            state = states.get(classes - {'sp-pt-cell'})
            if not state or 'sp-pt-cell' not in classes:
                raise ValueError('Unknown slot state')
            day['states'] += state
    return days


def check_card(raw, expected):
    if raw['room'] != expected['room']:
        raise ValueError('Unexpected room')
    for key in ('floor', 'minimum_people', 'cap'):
        if raw.get(key) != str(expected[key]):
            raise ValueError('Room inventory changed')
    if not isinstance(raw.get('popularity'), str) or not raw['popularity'].isdigit():
        raise ValueError('Missing popularity')
    # Never publish free text (e.g. a reservation title) from a status label.
    # Availability always comes from the checked weekly grid.
    metadata = {}
    for key, pattern in CARD_LABELS.items():
        value = raw.get(key)
        metadata[key] = value if isinstance(value, str) and re.fullmatch(pattern, value) else '暂无信息'
    # The card uses “今日 5 个时段” for a non-empty day and “今日已约满” otherwise.
    label = raw.get('booking_label')
    count = re.fullmatch(r'今日([0-9]{1,2})个时段', label) if isinstance(label, str) else None
    if count:
        metadata['booking_label'] = f'今日 {count[1]} 个时段'
    return {**expected, **metadata, 'popularity': int(raw['popularity']), 'days': []}


async def open_panel(panel):
    """Wait for Bootstrap to finish opening or closing before checking visibility."""
    transition = panel.locator('.collapsing').first
    first_link = panel.locator(PREVIEW).first
    await transition.wait_for(state='detached', timeout=5000)
    if not await first_link.is_visible():
        await panel.locator('.sp-toggle').click(timeout=6000)
        await transition.wait_for(state='detached', timeout=5000)
    await first_link.wait_for(state='visible', timeout=6000)


async def read_room(page, card, expected, dates, slots):
    modal = page.locator(MODAL)
    preview = card.locator(PREVIEW)
    stage = 'card'
    try:
        room = check_card(await card.evaluate(CARD, timeout=8000), expected)
        stage = 'preview-button'
        await preview.wait_for(state='visible', timeout=8000)
        await preview.click(timeout=8000)
        stage = 'preview-dialog'
        await modal.wait_for(state='visible', timeout=8000)
        for offset in range(0, len(dates), 7):
            week = dates[offset:offset + 7]
            if offset:
                stage = 'next-week'
                await asyncio.sleep(0.6)
                await modal.locator('.sp-next-week').click(timeout=8000)
            # The modal is reused by the site. Wait for this room AND this week.
            stage = 'second-week-grid' if offset else 'first-week-grid'
            await page.wait_for_function("""([room, monday, rows]) => {
                const m = document.querySelector('#previewModal');
                return m?.querySelector('#previewModalLabel')?.textContent.trim().startsWith(room + ' ')
                    && m.querySelector('.sp-pt-day-date')?.textContent.trim() === monday
                    && m.querySelectorAll('tbody .sp-pt-time').length === rows
                    && m.querySelectorAll('tbody .sp-pt-cell').length === rows * 7;
            }""", arg=[room['room'], week[0][5:], len(slots)], timeout=10000)
            room['days'].extend(parse_week(await modal.evaluate(WEEK), room['room'], week, slots))
    except Exception as exc:
        # Raw browser errors can include account information and redirect URLs.
        print('预约预览未完成', expected['building'], expected['room'], stage, type(exc).__name__, flush=True)
        raise
    finally:
        if await modal.is_visible():
            try:
                await modal.locator('.modal-footer button').click(timeout=5000)
                await modal.wait_for(state='hidden', timeout=5000)
            except Exception:
                print('预约预览未完成', expected['building'], expected['room'], 'close', flush=True)
                raise
    return room


async def capture_reservations(page, started, progress):
    published = Path(__file__).with_name('reservation_rooms.json')
    catalog_path = published if published.exists() else Path(__file__).resolve().parents[1]/'config/reservation_rooms.json'
    catalog = json.loads(catalog_path.read_text())
    dates = released_dates(started)
    await enter_space(page)
    panels = page.locator(PANEL)
    try:
        await page.wait_for_load_state('load', timeout=20000)
        await panels.first.wait_for(state='visible', timeout=10000)
    except Exception:
        await check_space_page(page)
        raise
    buildings = list(dict.fromkeys(r['building'] for r in catalog['rooms']))
    if await panels.count() != len(buildings):
        raise ValueError('Building inventory changed')
    rooms = []
    for building in buildings:
        panel = panels.filter(has=page.locator('.sp-toggle-title', has_text=building))
        await open_panel(panel)
        expected_rooms = [r for r in catalog['rooms'] if r['building'] == building]
        if await panel.locator(PREVIEW).count() != len(expected_rooms):
            raise ValueError('Room inventory changed')
        for expected in expected_rooms:
            card = panel.locator('.sp-card[data-room-name="' + expected['room'] + '"]')
            for attempt in range(2):
                try:
                    await asyncio.sleep(0.6 if not attempt else 2)
                    if not await card.locator(PREVIEW).is_visible():
                        await open_panel(panel)
                    room = await read_room(page, card, expected, dates, catalog['slots'])
                    break
                except Exception:
                    await check_space_page(page)
                    if attempt:
                        raise
            rooms.append(room)
            progress(len(rooms), len(catalog['rooms']))
    clean = clean_reservations(catalog, {
        'fetched_at': started.astimezone(BEIJING).isoformat(timespec='seconds'),
        'slots': catalog['slots'], 'rooms': rooms,
    })
    # The upload validates the source URL. The public catalog uses only its name.
    return {**clean, 'kind': 'reservations', 'source': SPACE}
