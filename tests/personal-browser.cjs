const {clickPlace,showRecurrence}=require('./experience-controls.cjs');
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.PKU_PERSONAL_TEST_URL||'http://127.0.0.1:8794';
const username='browser_'+Date.now().toString(36),password='local-test-password-123';
const freeze=()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-11-05T12:00:00+08:00']));}static now(){return new D('2026-11-05T12:00:00+08:00').getTime();}};};
async function login(page){await page.goto(base+'/my/');await page.locator('#username').fill(username);await page.locator('#auth-password').fill(password);await page.locator('#auth-submit').click();await page.locator('#timetable').waitFor({state:'visible'});await page.waitForFunction(()=>document.querySelectorAll('#week-strip button').length===7);}
async function save(page){await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);await page.locator('#save-course').click();try {await page.waitForFunction(()=>!document.querySelector('#course-dialog').open,{},{timeout:5000});}catch(e){console.log(await page.evaluate(()=>({error:document.querySelector('#course-error').textContent,validation:document.querySelector('#course-validation').textContent,invalid:[...document.querySelectorAll('#course-form :invalid')].map(e=>e.id)})));throw e;}}
async function chooseSchedule(page){
 await page.locator('[data-choice-for="start-status"] [data-value="started"]').click();await page.locator('#weekdays input[value="3"]').check();
 await showRecurrence(page);await page.locator('#frequency').selectOption('weekly');await showRecurrence(page);await page.locator('#interval').fill('1');await showRecurrence(page);await page.locator('#repeat-end').selectOption('forever');
}
async function add(page,begin,end,title=''){
 await page.locator('#add-course').click();await chooseSchedule(page);await clickPlace(page,'[data-building="一教"]');await page.locator('#course-title').fill(title);await page.locator('#course-room').fill('203');await page.locator('#toggle-custom-time').click();await page.locator('#course-start').fill(begin);await page.locator('#course-end').fill(end);await save(page);
}
async function edit(page,label){await page.locator('.course-item').filter({hasText:label}).first().click();await page.locator('#edit-scope').selectOption('all');await page.locator('#edit-course').click();}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});const errors=[];
 try{
  const a=await returningContext(browser, {viewport:{width:1440,height:1050}}),b=await returningContext(browser, {viewport:{width:393,height:852}});
  await a.addInitScript(freeze);await b.addInitScript(freeze);
  const desktop=await a.newPage(),mobile=await b.newPage();for(const page of [desktop,mobile])page.on('pageerror',e=>errors.push(e.message));
  await desktop.goto(base+'/');await desktop.locator('nav a[href="/my/"]').click();await desktop.locator('#auth').waitFor({state:'visible'});
  await desktop.locator('[data-auth="register"]').click();await desktop.locator('#username').fill(username);await desktop.locator('#auth-password').fill(password);await desktop.locator('#auth-submit').click();
  await desktop.locator('#recovery-dialog').waitFor({state:'visible'});assert.match(await desktop.locator('#recovery-code').inputValue(),/^[A-F0-9-]{71}$/);
  const download=desktop.waitForEvent('download');await desktop.locator('#download-recovery').click();assert.equal((await download).suggestedFilename(),'虚室-恢复码.txt');
  await desktop.locator('#recovery-dialog .close-dialog').click();await desktop.locator('#timetable').waitFor({state:'visible'});
  assert.equal(await desktop.locator('.day-column').count(),7);
  await add(desktop,'10:10','12:00','社会学');await add(desktop,'15:10','17:00');
  await desktop.locator('[data-study-kind="between"]:not(.unavailable)').first().click();
  assert.match(await desktop.locator('#study-results').innerText(),/12:03–15:02/);assert.doesNotMatch(await desktop.locator('#study-results').innerText(),/换教室方案/);
  await desktop.locator('#study-dialog .close-dialog').click();
  const morning=desktop.locator('[data-study-kind="before"]:not(.unavailable)').first();
  await morning.click();
  const selectedCard=desktop.locator('.study-option[aria-pressed="true"]'),otherCard=desktop.locator('.study-option[data-study-room="一教-102"]');
  assert.equal(await otherCard.evaluate(e=>getComputedStyle(e).borderLeftWidth),'0px');
  assert.notEqual(await otherCard.evaluate(e=>getComputedStyle(e).backgroundColor),await selectedCard.evaluate(e=>getComputedStyle(e).backgroundColor));
  await otherCard.focus();await desktop.keyboard.press('Enter');await desktop.locator('#study-dialog').waitFor({state:'hidden'});assert.match(await morning.innerText(),/一教 102/);
  await desktop.reload();await morning.waitFor();assert.match(await morning.innerText(),/一教 102/);
  // Failed choice saves leave the existing plan intact and the dialog usable.
  await morning.click();await desktop.route('**/api/me/preferences',r=>r.request().method()==='PATCH'?r.fulfill({status:503,json:{error:'测试方案保存失败'}}):r.continue());
  await desktop.locator('.study-option[data-study-room="一教-103"]').click();await desktop.locator('#study-choice-error').filter({hasText:'测试方案保存失败'}).waitFor();
  assert.equal(await desktop.locator('.study-option[aria-pressed="true"]').getAttribute('data-study-room'),'一教-102');assert.match(await morning.innerText(),/一教 102/);
  await desktop.unroute('**/api/me/preferences');await desktop.locator('#study-dialog .close-dialog').click();
  assert.equal(await desktop.locator('.course-item').filter({hasText:'未命名课程'}).count(),1);
  await login(mobile);assert.equal(await mobile.locator('.day-column').count(),7);await mobile.locator('.course-item').filter({hasText:'社会学'}).waitFor();
  assert.match(await mobile.locator('[data-study-kind="before"]').innerText(),/一教 102/);
  await mobile.locator('[data-study-kind="before"]').click();await mobile.locator('.study-option[data-study-room="一教-103"]').click();await mobile.locator('#study-dialog').waitFor({state:'hidden'});
  await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await morning.filter({hasText:'一教 103'}).waitFor();
  // Another device saves, and returning to the page reads the change.
  await edit(mobile,'社会学');await mobile.locator('#course-title').fill('手机修改');await save(mobile);
  await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await desktop.locator('.course-item').filter({hasText:'手机修改'}).waitFor();
  // Polling refreshes the calendar, but must never overwrite the open form.
  await edit(desktop,'手机修改');await desktop.locator('#course-title').fill('本机未保存草稿');
  await edit(mobile,'手机修改');await mobile.locator('#course-title').fill('另一台设备的新版本');await save(mobile);
  const backgroundRead=desktop.waitForResponse(r=>new URL(r.url()).pathname==='/api/me/calendar');
  await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await backgroundRead;
  assert(!(await desktop.locator('#calendar').innerText()).includes('另一台设备的新版本'));
  assert.equal(await desktop.locator('#course-title').inputValue(),'本机未保存草稿');
  await desktop.waitForFunction(()=>!document.querySelector('#save-course').disabled);await desktop.locator('#save-course').click();
  await desktop.locator('#reload-course').waitFor({state:'visible'});assert.match(await desktop.locator('#course-error').innerText(),/另一台设备/);
  await desktop.locator('#reload-course').click();await desktop.waitForFunction(()=>document.querySelector('#course-title').value==='另一台设备的新版本');
  await desktop.locator('#course-dialog .close-dialog').first().click();
  // A failed save preserves the entire form; custom places can use a known building reference.
  await mobile.locator('#add-course').click();await chooseSchedule(mobile);await clickPlace(mobile,'[data-building="其他地点"]');
  await mobile.locator('#course-room').fill('研讨室');
  await mobile.locator('#course-place').fill('图书馆研讨');await mobile.locator('#reference-building').selectOption('文史');await mobile.locator('#course-title').fill('地点测试');
  await mobile.locator('#toggle-custom-time').click();await mobile.locator('#course-start').fill('18:40');await mobile.locator('#course-end').fill('19:30');
  await mobile.route('**/api/me/courses',r=>r.request().method()==='POST'?r.fulfill({status:503,json:{error:'测试保存失败'}}):r.continue());
  await mobile.waitForFunction(()=>!document.querySelector('#save-course').disabled);await mobile.locator('#save-course').click();
  await mobile.waitForFunction(()=>document.querySelector('#course-error').textContent==='测试保存失败');
  assert.equal(await mobile.locator('#course-place').inputValue(),'图书馆研讨');assert.equal(await mobile.locator('#reference-building').inputValue(),'文史');
  assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await mobile.unroute('**/api/me/courses');await save(mobile);
  await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await desktop.locator('.course-item').filter({hasText:'地点测试'}).waitFor();
  await mobile.locator('[data-study-kind="between"]:not(.unavailable)').first().click();await mobile.locator('#proximity').selectOption('next');await mobile.waitForFunction(()=>!document.querySelector('#proximity').disabled);
  await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await desktop.waitForFunction(()=>document.querySelector('#proximity').value==='next');await mobile.locator('#study-dialog .close-dialog').click();
  assert.match(await morning.innerText(),/一教 103/);
  // Future dates keep the timetable, while recommendations explicitly lack room data.
  await mobile.locator('#calendar-date').fill('2026-11-12');await mobile.locator('#calendar-date').dispatchEvent('change');
  await mobile.locator('[data-date="2026-11-12"] .date-data-note').filter({hasText:'当天暂无教室数据'}).waitFor();
  assert.equal(await mobile.locator('.study-item.unavailable').count(),0);
  await mobile.locator('#today').click();await mobile.locator('.study-item:not(.unavailable)').first().waitFor();
  for(const page of [desktop,mobile])assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  fs.mkdirSync('.runtime/personal-qa',{recursive:true});
  await desktop.screenshot({path:'.runtime/personal-qa/desktop.png',fullPage:true});await mobile.screenshot({path:'.runtime/personal-qa/mobile.png',fullPage:true});
  // Venue courses use real temporary storage and sync without a room or reference.
  for(const venue of ['邱德拔','五四体育场','第一体育馆','第二体育馆']) {
   await mobile.locator('#add-course').click();await chooseSchedule(mobile);
   await clickPlace(mobile,'[data-building="'+venue+'"]');
   assert(await mobile.locator('#custom-location').isHidden());assert.equal(await mobile.locator('#course-room').getAttribute('required'),null);
   await mobile.locator('#course-title').fill('场馆测试-'+venue);
   await mobile.locator('#toggle-custom-time').click();await mobile.locator('#course-start').fill('20:40');await mobile.locator('#course-end').fill('21:30');await save(mobile);
   await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await desktop.locator('.course-item').filter({hasText:'场馆测试-'+venue}).waitFor();
  }
  await edit(desktop,'场馆测试-邱德拔');assert.equal(await desktop.locator('[data-building="邱德拔"]').getAttribute('aria-pressed'),'true');
  assert.equal(await desktop.locator('#course-room').inputValue(),'');assert(await desktop.locator('#custom-location').isHidden());
  await desktop.locator('#course-room').fill('游泳馆');await save(desktop);
  await mobile.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await mobile.locator('.course-item').filter({hasText:'场馆测试-邱德拔'}).filter({hasText:'游泳馆'}).waitFor();
  // Delete only the synthetic account created by this test.
  await mobile.locator('#account-button').click();await mobile.locator('#account-dialog summary').click();
  await mobile.locator('#delete-form input[type="password"]').fill(password);await mobile.locator('#delete-form input[type="checkbox"]').check();await mobile.locator('#delete-form button').click();await mobile.locator('#auth').waitFor({state:'visible'});
  await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await desktop.locator('#auth').waitFor({state:'visible'});
  assert.deepEqual(errors,[]);console.log('Personal browser checks passed: desktop/week, mobile/week, recovery download, saved account sync, unsaved edits, conflict reload, failed save, custom location reference, four sports venues with optional rooms, recommendations, delete/revoke.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
