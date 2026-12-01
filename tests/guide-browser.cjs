const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const base = process.env.PKU_SITE_URL || 'http://127.0.0.1:8873';

async function visit(page, path) {
  await page.goto(base + path);
  await page.getByRole('button', {name:'新手教程', exact:true, includeHidden:true}).waitFor({state:'attached'});
  if (path === '/my/') await page.waitForSelector('#auth:not([hidden]), #timetable:not([hidden])');
  await page.locator('html[data-page-ready="true"]').waitFor();
}

async function checkRangeSpotlight(page, guide) {
  await guide.getByRole('heading', {name:'安排一段自习时间'}).waitFor();
  const tab = await page.locator('.site-nav a[href="/?mode=range"]').boundingBox();
  const spotlight = await guide.locator('.guide-spotlight').boundingBox();
  assert(spotlight && tab && spotlight.x <= tab.x + tab.width / 2 && spotlight.x + spotlight.width >= tab.x + tab.width / 2
    && spotlight.y <= tab.y + tab.height / 2 && spotlight.y + spotlight.height >= tab.y + tab.height / 2,
  'The guide highlights the navigation link');
}

async function scenario(browser, viewport, test) {
  const context = await browser.newContext({viewport,hasTouch:viewport.width<=760});
  await context.addInitScript(() => localStorage.setItem('quna:release:2026-11-17-capacity-mobile','seen'));
  try {
    const page = await context.newPage();
    await page.bringToFront();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const guide = page.locator('.guide-dialog');
    const skip = guide.getByRole('button', {name:'跳过'});
    const replay = page.getByRole('button', {name:'新手教程', exact:true});
    await test(page, guide, skip, replay);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    await scenario(browser, {width:1440,height:900}, async (page, guide, skip) => {
      await page.clock.install();
      await page.clock.pauseAt(new Date(Date.now()+1000));
      await visit(page, '/');
      const before=await page.evaluate(()=>({focus:document.activeElement?.id||document.activeElement?.tagName,x:scrollX,y:scrollY}));
      await page.clock.runFor(1799);assert.equal(await guide.isVisible(),false,'Automatic onboarding waits for 1.8 seconds of idle time');
      await page.clock.runFor(1);await guide.waitFor();
      assert.deepEqual(await page.evaluate(()=>({focus:document.activeElement?.id||document.activeElement?.tagName,x:scrollX,y:scrollY})),before);
      assert.equal(await page.evaluate(()=>localStorage.getItem('xushi-guide:done')),'seen','Displaying the first guide consumes the automatic introduction');
      await skip.click();
      await visit(page, '/');await page.clock.runFor(2000);
      assert.equal(await guide.isVisible(),false,'A refresh does not replay a skipped guide');
    });
    await scenario(browser, {width:1440,height:900}, async (page, guide, skip, replay) => {
      await visit(page, '/');
      await guide.getByRole('heading', {name:'选好自习时间'}).waitFor();
      const next = guide.getByRole('button', {name:'下一步'});
      await next.click();
      await next.click();
      await guide.getByRole('heading', {name:'查看可用教室'}).waitFor();
      await page.locator('#only-free-control').click();
      assert(await page.locator('#only-free').isChecked());
      assert.match(await guide.locator('#guide-description').innerText(), /筛选已生效/);
      await next.click();
      await checkRangeSpotlight(page, guide);
      await page.locator('#range-mode').click();
      assert(await page.locator('#end-label').isVisible());
      assert.match(await guide.locator('#guide-description').innerText(), /已切到时段查询/);
      await next.click();
      await guide.getByRole('button', {name:'完成'}).click();
      await guide.waitFor({state:'hidden'});
      await visit(page, '/my/');
      assert.equal(await guide.isVisible(), false);
      await replay.click();
      await guide.getByRole('heading', {name:'登录后打开个人课表'}).waitFor();
      await page.keyboard.press('Escape');
      await guide.waitFor({state:'hidden'});
    });

    await scenario(browser, {width:320,height:568}, async (page, guide, skip, replay) => {
      await visit(page, '/my/');
      await guide.getByRole('heading', {name:'登录后打开个人课表'}).waitFor();
      await page.locator('[data-auth="register"]').tap();
      assert(await page.locator('#register-recovery-fields').isVisible());
      assert.match(await guide.locator('#guide-description').innerText(), /注册表单已打开/);
      await page.addStyleTag({content:':root {font-size:200%}'});
      await page.waitForFunction(() => {
        const rect = document.querySelector('.guide-skip').getBoundingClientRect();
        return rect.width > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
      });
      await skip.click();
      await guide.waitFor({state:'hidden'});
      await visit(page, '/my/');
      assert.equal(await guide.isVisible(), false);
      await visit(page, '/');
      assert.equal(await guide.isVisible(), false);
      await replay.click();
      await guide.getByRole('heading', {name:'选好自习时间'}).waitFor();
      for(let i=0;i<3;i++)await guide.getByRole('button', {name:'下一步'}).click();
      await checkRangeSpotlight(page, guide);
      await skip.click();
    });

    await scenario(browser, {width:393,height:852}, async (page, guide, skip) => {
      const profile = {user:{username:'guide-fixture',revision:1}, csrf:'fixture', features:{course_image_import:true}, preferences:{proximity:'balanced',study_choices:{}}};
      await page.route('**/api/auth/session', route => route.fulfill({json:profile}));
      await page.route('**/api/me/calendar?*', route => route.fulfill({json:{...profile,courses:[],events:[]}}));
      await visit(page, '/my/');
      await guide.getByRole('heading', {name:'添加课程'}).waitFor();
      await page.locator('#add-course').tap();
      await page.locator('#course-entry-dialog').waitFor();
      await guide.waitFor({state:'hidden'});
      await page.locator('#course-entry-dialog .quiet').tap();
      await guide.waitFor({state:'visible'});
      assert.match(await guide.locator('#guide-description').innerText(), /截图、Excel \/ CSV 或手动输入/);
      await guide.getByRole('button', {name:'下一步'}).click();
      await page.locator('#week-view').tap();
      assert.equal(await page.locator('#week-view').getAttribute('aria-pressed'),'true');
      assert.match(await guide.locator('#guide-description').innerText(), /正在看周表/);
      await skip.click();
      await guide.waitFor({state:'hidden'});
      await visit(page, '/my/');
      assert.equal(await guide.isVisible(), false);
    });

    await scenario(browser, {width:393,height:852}, async (page, guide, _skip, replay) => {
      await page.addInitScript(() => localStorage.setItem('xushi-guide:timetable','seen'));
      await visit(page, '/');
      assert.equal(await guide.isVisible(), false);
      await replay.click();
      await guide.waitFor();
    });
    console.log('Page readiness, idle first visit without focus/scroll changes, live practice and feedback, finish/skip, cross-page persistence, replay, and legacy records passed.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode=1; });
