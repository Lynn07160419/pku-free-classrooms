const {returningPage}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:[]};
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try {
 for(const viewport of [{width:1440,height:780},{width:390,height:844}]){
  const page=await returningPage(browser, {viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{const R=Date;globalThis.Date=class extends R{constructor(...args){super(...(args.length?args:['2026-09-28T11:40:00+08:00']));}static now(){return new R('2026-09-28T11:40:00+08:00').getTime();}};});
  await page.route('**/api/data',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(fixture)}));
  const response=await page.goto((process.env.PKU_SITE_URL||'http://127.0.0.1:8794')+'/');assert.equal(response.headers()['cache-control'],'no-store');
  await page.waitForSelector('.room');assert.equal(await page.locator('#estimate').count(),0);
  await page.locator('#range-mode').click();await page.locator('#start').fill('11:40');await page.locator('#end').fill('18:00');
  assert.equal(await page.locator('#query-form .primary').count(),0);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'end');assert.equal(await page.locator('#start').inputValue(),'11:40');assert.equal(await page.locator('#end').inputValue(),'18:00');
  assert(await page.locator('.room').count()>0);
  // Conditions apply immediately; editing does not move focus or scroll to results.
  assert(await page.locator('.query-range').first().isVisible());
  // Invalid input directs attention to a visible error rather than empty results.
  await page.locator('#end').fill('10:00');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'end');assert.match(await page.locator('#form-error').innerText(),/结束时间须晚于/);
  await page.locator('#end').fill('18:00');await page.locator('.room').first().waitFor();assert.equal(await page.locator('#form-error').innerText(),'');
  // Entering range mode in the evening asks for an end, instead of generating an error.
  await page.locator('#now-mode').click();await page.locator('#start').fill('20:00');
  await page.locator('#range-mode').click();
  assert.equal(await page.locator('#end').inputValue(),'');assert.equal(await page.locator('#form-error').innerText(),'');
  assert.match(await page.locator('#end-required').innerText(),/请选择结束时间/);
  assert(await page.locator('#end').evaluate(el=>el.required));
  await page.locator('#end-label .web-trigger').click();await page.locator('.time-picker').waitFor();
  await page.getByRole('textbox',{name:'时间，时冒号分'}).fill('2100');await page.locator('.picker-apply').click();
  await page.locator('.room').first().waitFor();assert.equal(await page.locator('#end').inputValue(),'21:00');
  await page.locator('#now-mode').click();assert(!(await page.locator('#end').evaluate(el=>el.required)));
  await page.locator('#range-mode').click();assert.equal(await page.locator('#end').inputValue(),'21:00');
  await page.locator('#now-mode').click();await page.locator('#start').fill('23:59');await page.locator('#range-mode').click();
  assert.equal(await page.locator('#end').inputValue(),'');assert.equal(await page.locator('#form-error').innerText(),'');
  assert.equal(new URL(page.url()).searchParams.get('mode'),'range');
  await page.goBack();await page.locator('#now-mode[aria-current="page"]').waitFor();
  assert(await page.locator('#end-label').isHidden());
  await page.goForward();await page.locator('#range-mode[aria-current="page"]').waitFor();
  await page.reload();await page.locator('#range-mode[aria-current="page"]').waitFor();
  assert(await page.locator('#end-label').isVisible());
  assert.deepEqual(errors,[]);await page.close();
 }
 // No active search control while data is unavailable.
 const page=await returningPage(browser);await page.clock.install({time:new Date('2026-09-28T11:40:00+08:00')});await page.route('**/api/data',r=>r.fulfill({status:503,body:'unavailable'}));await page.goto((process.env.PKU_SITE_URL||'http://127.0.0.1:8794')+'/');await page.waitForSelector('#retry');assert.equal(await page.locator('#query-form .primary').count(),0);await page.route('**/api/data',r=>r.fulfill({json:fixture}));await page.locator('#retry').click();await page.locator('.room').first().waitFor();
 console.log('Automatic search passed on desktop/mobile: immediate results, preserved input focus, no duplicate submit button, field errors, optional range completion, retry and no-store headers.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
