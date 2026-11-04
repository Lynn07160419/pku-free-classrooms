const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:[]};
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
   const page=await browser.newPage({viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.addInitScript(()=>{const R=Date;globalThis.Date=class extends R{constructor(...args){super(...(args.length?args:['2026-09-28T11:40:00+08:00']));}static now(){return new R('2026-09-28T11:40:00+08:00').getTime();}};});
   let status={status:'ready',last_success:1,connected:true},reads=0,refreshes=0;
   await page.route('**/api/data',r=>{reads++;return r.fulfill({json:{...fixture,collector:status}});});
   await page.route('**/api/refresh',r=>{refreshes++;status={status:'waiting',last_success:1,connected:true};return r.fulfill({status:202,json:{collector:status}});});
   await page.route('**/api/collector/status',r=>r.fulfill({json:status}));
   await page.goto('http://127.0.0.1:8791/');await page.waitForSelector('.room');
   await page.locator('#range-mode').click();await page.locator('#start').fill('11:40');await page.locator('#end').fill('18:00');
   await page.locator('[data-choose="一教"]').click();await page.locator('[data-floor="1"]').click();
   const before=await page.locator('#results').innerHTML();
   await page.locator('#refresh').click();await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='等待扩展…');
   assert(await page.locator('#refresh').isDisabled());
   await page.locator('#refresh').dispatchEvent('click');assert.equal(refreshes,1);
   status={status:'collecting',last_success:1,connected:true,completed:12,total:30};
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已更新 12/30');
   assert.equal(reads,1);assert.equal(await page.locator('#results').innerHTML(),before);
   status.completed=30;
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已更新 30/30');
   assert(await page.locator('#refresh').isDisabled());assert.equal(reads,1);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   status={status:'ready',last_success:2,connected:true};
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已更新');
   assert.equal(reads,2);assert(await page.locator('#refresh').isEnabled());
   assert.equal(await page.locator('#start').inputValue(),'11:40');assert.equal(await page.locator('#end').inputValue(),'18:00');
   assert.equal(await page.locator('#building').inputValue(),'一教');assert.equal(await page.locator('[data-floor="1"]').getAttribute('aria-pressed'),'true');
   // Failure leaves results intact and makes retry available.
   await page.locator('#refresh').click();
   status={status:'blocked',last_success:1,connected:true,message:'门户访问受限，请在 Chrome 打开门户后手动重试'};
   await page.waitForFunction(()=>document.querySelector('#form-error').textContent.includes('门户访问受限'));
   assert.equal(reads,2);assert.equal(await page.locator('#results').innerHTML(),before);assert(await page.locator('#refresh').isEnabled());
   // The server accepts uploads from both Via and Chrome. Its help must not imply phone-only syncing.
   await page.route('**/api/data',r=>r.fulfill({json:{...fixture,sync_mode:'mobile',collector:{mode:'mobile',status:'ready'}}}));
   await page.reload();await page.waitForSelector('.room');
   const requestCount=refreshes;
   await page.locator('#refresh').click();
   const help=await page.locator('#form-error').innerText();
   assert.match(help,/Via/);assert.match(help,/Chrome/);assert.match(help,/自动上传服务器/);assert(!help.includes('Firefox'));
   assert.equal(refreshes,requestCount,'remote help must not pretend to start a local collection');
   assert.deepEqual(errors,[]);await page.close();
  }
  console.log('Refresh UI passed: desktop/mobile progress, no duplicate request, atomic completion, preserved filters and results on failure.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
