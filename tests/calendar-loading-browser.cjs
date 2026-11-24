// Exercise the initial timetable paint with independently delayed inputs.
// All API calls are mocked, including on the deployed static site.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const snapshot = require('./fixtures/2026-09-28_100728/snapshot.json');
const config = require('../config/opening_hours.json');

const base = process.env.PKU_SITE_URL || 'http://127.0.0.1:8873';
const dates = [...new Set(snapshot.queries.map(query => query.date))].sort();
for (const query of snapshot.queries) query.date = '2026-11-' + (10 + dates.indexOf(query.date));
const profile = {user:{username:'loading_check',revision:1},csrf:'mock',preferences:{proximity:'balanced',study_choices:{}}};
const event = {id:'real-course',version:1,date:'2026-11-10',original_date:'2026-11-10',start_date:'2026-11-10',start_time:'18:40',end_time:'20:30',title:'真实课程',building:'三教',place:'三教',room:'302',recurrence:{freq:'weekly',interval:1,weekdays:[1],end:'forever'}};

function holdResponse() {
  let release;
  const pending = new Promise(resolve => release = resolve);
  return {pending, release};
}

function requestFor(page, path) {
  return page.waitForRequest(request => new URL(request.url()).pathname === path, {timeout:5000});
}

async function checkLoading(browser, width) {
  const context = await browser.newContext({viewport:{width,height:844}});
  await context.addInitScript(() => {
    localStorage.setItem('xushi-guide:done','seen');
    localStorage.setItem('xushi:view:timetable:mobile','day');
    window.loadingWasVisible = false;
    new MutationObserver(() => {
      const loading = document.querySelector('#calendar-loading');
      if (loading && !loading.hidden) window.loadingWasVisible = true;
    }).observe(document, {subtree:true, childList:true, attributes:true, attributeFilter:['hidden']});
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const now = new Date('2026-11-10T16:00:00+08:00');
  await page.clock.install({time:now});
  let courseHold, roomHold, courseReads = 0, roomReads = 0;
  let failCalendar = false, failSession = false, signedIn = true, events = [event], revision = 1;
  await context.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const session = {...profile,user:signedIn?{...profile.user,revision}:null};
    let json, status = 200;
    if (path === '/api/access/status') json = {enabled:false};
    else if (path === '/api/auth/session') {
      if (failSession) {
        status = 503;
        json = {error:'登录状态读取失败'};
      } else json = session;
    } else if (path === '/api/me/calendar') {
      courseReads++;
      await courseHold?.pending;
      if (failCalendar) {
        status = 503;
        json = {error:'课程读取失败，请重试'};
      } else json = {...session,courses:events,events};
    } else if (path === '/api/data') {
      roomReads++;
      await roomHold?.pending;
      json = {snapshot,config};
    } else if (path === '/api/collector/status') json = {fetched_at:snapshot.fetched_at};
    else throw Error('Unexpected API ' + path);
    await route.fulfill({status,json}).catch(() => {});
  });
  const timetable = page.locator('#timetable');
  const calendar = page.locator('#calendar');
  const loading = page.locator('#calendar-loading');
  const course = page.getByText('真实课程',{exact:true});
  const study = page.locator('[data-study]').first();
  const notice = page.locator('#notice');
  try {
    // Fast requests finish without exposing the transient loading message.
    await page.clock.pauseAt(new Date(+now + 1000));
    await page.goto(base + '/my/');
    await page.locator('#timetable:not([hidden])').waitFor({state:'attached'});
    assert.equal(await page.evaluate(() => window.loadingWasVisible), false);
    await page.clock.resume();

    // Both requests start together. A course response on its own cannot paint a partial timetable.
    courseHold = holdResponse();
    roomHold = holdResponse();
    const requested = Promise.all([requestFor(page, '/api/me/calendar'), requestFor(page, '/api/data')]);
    const courseResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/me/calendar');
    await page.reload();
    await requested;
    await loading.waitFor();
    assert(await timetable.isHidden());
    courseHold.release();
    await (await courseResponse).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await timetable.isHidden(), 'A course-only timetable must not appear while recommendations load');
    assert.equal(await calendar.innerHTML(), '', 'The timetable must not paint before both inputs are ready');
    roomHold.release();
    await course.waitFor();
    assert(await study.isVisible());
    assert(await loading.isHidden());
    const viewButton = width <= 760 ? '#agenda-view' : '#week-view';
    assert.equal(await page.locator(viewButton).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#day-view').count(), 0);

    // Background updates retain the complete schedule while waiting and on failure.
    const loaded = await calendar.innerHTML();
    courseHold = holdResponse();
    const background = requestFor(page, '/api/me/calendar');
    revision++;
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await background;
    assert(await timetable.isVisible());
    assert.equal(await calendar.innerHTML(), loaded);
    failCalendar = true;
    courseHold.release();
    await notice.filter({hasText:'课程读取失败'}).waitFor();
    assert(await course.isVisible());

    await page.reload();
    await page.locator('#calendar-retry').waitFor();
    assert(await timetable.isHidden());
    assert.equal(await calendar.innerHTML(), '');
    failCalendar = false;
    await page.locator('#calendar-retry').click();
    await course.waitFor();

    // The other completion order still waits for a genuine course response.
    events = [];
    courseHold = holdResponse();
    const empty = requestFor(page, '/api/me/calendar');
    await page.reload();
    await empty;
    assert(await timetable.isHidden());
    courseHold.release();
    await timetable.waitFor();
    assert(await loading.isHidden());
    assert.equal(await page.locator('[data-course]').count(), 0);

    // A stalled public request falls back to courses, with a working retry for recommendations.
    events = [event];
    roomHold = holdResponse();
    const stalled = requestFor(page, '/api/data');
    await page.reload();
    await stalled;
    await page.clock.fastForward(5100);
    await course.waitFor();
    await notice.filter({hasText:'读取教室数据超时'}).waitFor();
    assert.equal(await study.count(), 0);
    roomHold.release();
    await page.locator('#refresh-classrooms').filter({hasText:'重试'}).click();
    await study.waitFor();
    assert(await notice.isHidden());

    failSession = true;
    await page.reload();
    await page.locator('#calendar-retry').waitFor();
    assert(await page.locator('#auth').isHidden());
    assert(await timetable.isHidden());
    failSession = false;
    signedIn = false;
    const before = [courseReads, roomReads];
    await page.locator('#calendar-retry').click();
    await page.locator('#auth').waitFor();
    assert.deepEqual([courseReads, roomReads], before);
    assert(await loading.isHidden());
    assert.deepEqual(errors, []);
  } finally {
    courseHold?.release();
    roomHold?.release();
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    for (const width of [390,1440]) await checkLoading(browser, width);
    console.log('Calendar loading passed: parallel reads, complete first paint, fast and slow paths, timeout fallback, retry and background updates on phone and desktop.');
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error);process.exitCode=1;});
