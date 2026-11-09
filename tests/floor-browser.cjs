const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:[]};
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
 const page=await browser.newPage({viewport:{width:1440,height:1050}});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{const R=Date;globalThis.Date=class extends R{constructor(...args){super(...(args.length?args:['2026-09-28T10:15:00+08:00']));}static now(){return new R('2026-09-28T10:15:00+08:00').getTime();}};});
 await page.route('**/api/data',r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(fixture)}));
 await page.goto((process.env.PKU_SITE_URL||'http://127.0.0.1:8794')+'/');await page.waitForSelector('.room');
 assert(await page.locator('#floor-picker').isVisible());
 await page.locator('[data-choose="一教"]').click();
 assert.deepEqual(await page.locator('#floor-choices button').allTextContents(),['全部楼层','1层','2层','3层']);
 await page.locator('[data-floor="2"]').click();
 assert.equal(await page.locator('[data-floor="2"]').getAttribute('aria-pressed'),'true');
 assert.equal(await page.locator('#overview strong').nth(1).innerText(),'10');
 assert((await page.locator('.room-name').allTextContents()).every(x=>x.startsWith('2')));
 assert.equal(await page.locator('.room').count(),10);
 await page.locator('#only-free').check();assert((await page.locator('.room-name').allTextContents()).every(x=>x.startsWith('2')));await page.locator('#only-free').uncheck();
 await page.locator('#date').selectOption('2026-09-29');assert.equal(await page.locator('[data-floor="2"]').getAttribute('aria-pressed'),'true');
 await page.route('**/api/refresh',r=>r.fulfill({status:200,contentType:'application/json',body:'{"success":true}'}));
 await page.locator('#refresh').click();await page.waitForFunction(()=>!document.getElementById('refresh').disabled);assert.equal(await page.locator('[data-floor="2"]').getAttribute('aria-pressed'),'true');
 await page.locator('[data-choose="四教"]').click();
 assert.deepEqual(await page.locator('#floor-choices button').allTextContents(),['全部楼层','3层','4层','5层']);assert.equal(await page.locator('[data-floor=""]').getAttribute('aria-pressed'),'true');
 await page.locator('[data-floor="4"]').focus();await page.keyboard.press('Enter');assert((await page.locator('.room-name').allTextContents()).every(x=>x.startsWith('4')));
 await page.locator('[data-choose="国关"]').click();await page.locator('[data-floor="2"]').click();
 assert.equal(await page.locator('.room').count(),2);assert((await page.locator('.room-name').allTextContents()).every(x=>x.startsWith('C2')));
 await page.locator('[data-choose="一教"]').click();assert.equal(await page.locator('[data-floor=""]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('.building').count(),1);
 await page.locator('[data-choose="国关"]').click();assert.equal(await page.locator('#floor-choices button').count(),4);
 // Selected floor is also the scope for interval queries and switch plans.
 await page.locator('[data-choose="一教"]').click();await page.locator('[data-floor="1"]').click();await page.locator('#date').selectOption('2026-09-28');
 await page.locator('#range-mode').click();await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');await page.locator('.primary').click();
 assert((await page.locator('.room-name').allTextContents()).every(x=>x.startsWith('1')));
 for(const label of await page.locator('.plan-step small').allTextContents())assert.match(label,/一教 1\d\d/);
 await page.locator('[data-floor="3"]').click();await page.locator('#start').fill('08:00');await page.locator('.primary').click();assert.equal(await page.locator('.plan').count(),1);for(const label of await page.locator('.plan-step small').allTextContents())assert.match(label,/一教 3\d\d/);
 await page.screenshot({path:'/tmp/pku-floor-desktop.png'});
 await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:'/tmp/pku-floor-mobile.png'});
 await page.addStyleTag({content:'html {font-size:200%}'});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.deepEqual(errors,[]);
 console.log('Floor UI passed: nested chips, counts/rooms, keyboard, date and refresh persistence, cross-building reset, C-prefixed rooms, single-building reset, filtered plans, mobile/200% text.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
