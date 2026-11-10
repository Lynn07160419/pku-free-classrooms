// Run with NODE_PATH pointing to a Playwright installation; uses installed Chrome.
const {returningPage}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 const page=await returningPage(browser, {viewport:{width:1440,height:1050}});
 await page.addInitScript(()=>{const RealDate=Date;globalThis.Date=class extends RealDate {constructor(...args){super(...(args.length?args:['2026-09-28T10:15:00+08:00']));}static now(){return new RealDate('2026-09-28T10:15:00+08:00').getTime();}};});
 const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:JSON.parse(fs.readFileSync('config/research.json'))};
 await page.route('**/api/data',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(fixture)}));
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto((process.env.PKU_SITE_URL||'http://127.0.0.1:8791')+'/');await page.waitForSelector('.room');
 assert.equal(await page.locator('.building').count(),1);
 await page.locator('#start').fill('10:15');await page.locator('#start').dispatchEvent('change');
 const firstRoom=page.locator('.building').first().locator('.room').filter({has:page.locator('.room-name',{hasText:/^101/})});
 assert.match(await firstRoom.innerText(),/当前占用/);assert.match(await firstRoom.innerText(),/12:00 后可用，至 15:10/);
 await page.locator('#range-mode').click();await page.locator('[data-choose="一教"]').click();
 await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');
 assert.equal(await page.locator('.plan').count(),1);
 assert.match(await page.locator('.plan').innerText(),/换 1 次/);assert.match(await page.locator('.plan').innerText(),/15:10–15:15/);
 await page.screenshot({path:'/tmp/pku-plan.png'});
 await page.locator('#only-free').check();assert.equal(await page.locator('.room').count(),0);assert.equal(await page.locator('.plan').count(),1);
 await page.locator('#only-free').uncheck();await page.locator('[data-choose="理教"]').click();
 assert((await page.locator('.status.free').count())>0);assert((await page.locator('.plan').count())>0);
 await page.locator('[data-choose="国关"]').click();assert.match(await page.locator('#building-summary').innerText(),/07:30–22:00/);
 await page.locator('#date').selectOption('2026-09-29');assert.equal(await page.locator('#date').inputValue(),'2026-09-29');
 await page.locator('#end').fill('12:00');assert.match(await page.locator('#form-error').innerText(),/结束时间须晚于/);assert.equal(await page.locator('.room').count(),0);
 await page.locator('#end').fill('18:00');await page.locator('#date').selectOption('2026-09-28');await page.locator('[data-choose="一教"]').click();
 await page.locator('#now-mode').click();
 // A failed refresh must leave the existing data and queries usable.
 await page.route('**/api/refresh',route=>route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'测试：上游暂时不可用'})}));
 await page.locator('#refresh').click();await page.waitForFunction(()=>document.getElementById('form-error').textContent.includes('上游暂时不可用'));
 assert.equal(await page.locator('.building').count(),1);await page.unroute('**/api/refresh');

 await page.screenshot({path:'/tmp/pku-desktop.png'});
 await page.setViewportSize({width:390,height:844});
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 await page.screenshot({path:'/tmp/pku-mobile.png'});
 await page.locator('#range-mode').click();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 await page.addStyleTag({content:':root {font-size:200%}'});
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 console.log('Browser checks passed: current/next availability, range, switching, filters, dates, invalid input, refresh failure, desktop/mobile layout, 200% root text.');
 console.log('Native WebMCP available:',await page.evaluate(()=>Boolean(document.modelContext?.registerTool)));
 assert.deepEqual(errors,[]);
 const failed=await returningPage(browser);await failed.route('**/api/data',route=>route.fulfill({status:503,body:'Unavailable'}));await failed.goto((process.env.PKU_SITE_URL||'http://127.0.0.1:8791')+'/');await failed.waitForSelector('#retry');assert.match(await failed.locator('#results').innerText(),/重试/);
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
