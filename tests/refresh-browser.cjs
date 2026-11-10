const {returningPage}=require('./returning-visitor.cjs');
const {selectQueryBuilding,openQueryFilters}=require('./experience-controls.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8791';
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:[]};
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
   const page=await returningPage(browser, {viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.addInitScript(()=>{const R=Date;globalThis.Date=class extends R{constructor(...args){super(...(args.length?args:['2026-09-28T11:40:00+08:00']));}static now(){return new R('2026-09-28T11:40:00+08:00').getTime();}};});
   let status={status:'ready',last_success:1,connected:true},reads=0,refreshes=0;
   await page.route('**/api/data',r=>{reads++;return r.fulfill({json:{...fixture,collector:status}});});
   await page.route('**/api/refresh',r=>{refreshes++;status={status:'waiting',last_success:1,connected:true};return r.fulfill({status:202,json:{collector:status}});});
   await page.route('**/api/collector/status',r=>r.fulfill({json:status}));
   await page.goto(base+'/');await page.waitForSelector('.room');
   assert.equal(await page.locator('#refresh').innerText(),'更新课表');
   await page.locator('#range-mode').click();await page.locator('#start').fill('11:40');await page.locator('#end').fill('18:00');
   await selectQueryBuilding(page,'一教');await openQueryFilters(page);await page.locator('[data-floor="1"]').click();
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
   // Public visitors can reload published data without starting a collection or seeing owner setup.
   let publicPayload=structuredClone({...fixture,sync_mode:'mobile',collector:{mode:'mobile',status:'ready'}});
   let publicReads=0,responseMode='success',releaseRead;
   await page.route('**/api/data',async r=>{
    publicReads++;
    if(responseMode==='hold')await new Promise(resolve=>releaseRead=resolve);
    if(responseMode==='failed')return r.fulfill({status:503,body:'unavailable'});
    return r.fulfill({json:publicPayload});
   });
   await page.route('**/api/collector/status',r=>r.fulfill({json:publicPayload.collector}));
   await page.reload();await page.waitForSelector('.room');
   assert.equal(await page.locator('#refresh').innerText(),'刷新数据');
   await page.locator('#range-mode').click();await page.locator('#start').fill('11:40');await page.locator('#end').fill('18:00');
   await selectQueryBuilding(page,'一教');await openQueryFilters(page);await page.locator('[data-floor="1"]').click();
   const requestCount=refreshes;
   responseMode='hold';publicPayload.snapshot.fetched_at='2026-09-28T11:41:00+08:00';
   for(const query of publicPayload.snapshot.queries)for(const room of query.rows)room.cap=73;
   await page.locator('#refresh').click();
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='刷新中…');
   assert(await page.locator('#refresh').isDisabled());
   await page.locator('#refresh').dispatchEvent('click');assert.equal(publicReads,2);
   assert(releaseRead);releaseRead();
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已刷新');
   assert((await page.locator('.capacity').allTextContents()).every(text=>text==='73 座'));
   assert.equal(await page.locator('#start').inputValue(),'11:40');assert.equal(await page.locator('#end').inputValue(),'18:00');
   assert.equal(await page.locator('#date').inputValue(),'2026-09-28');
   assert.equal(await page.locator('#building').inputValue(),'一教');assert.equal(await page.locator('[data-floor="1"]').getAttribute('aria-pressed'),'true');
   assert.equal(await page.locator('#form-error').innerText(),'');
   assert.doesNotMatch(await page.locator('body').innerText(),/Via|Chrome|Firefox|自动上传服务器/);
   assert.equal(refreshes,requestCount,'public refresh must never request a collection');
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='刷新数据');
   // A failed public read keeps the last complete results and can be retried by hand.
   const publicBefore=await page.locator('#results').innerHTML();
   responseMode='failed';await page.locator('#refresh').click();
   await page.waitForFunction(()=>document.querySelector('#form-error').textContent.includes('暂时无法读取课表'));
   assert.equal(await page.locator('#results').innerHTML(),publicBefore);
   assert(await page.locator('#refresh').isEnabled());assert(await page.locator('#start').isEnabled());
   responseMode='success';await page.locator('#refresh').click();
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已刷新');
   assert.equal(await page.locator('#form-error').innerText(),'');
   // If the very first read fails, the header button still retries GET instead of POST.
   responseMode='failed';await page.reload();await page.waitForSelector('#retry');
   assert.equal(await page.locator('#refresh').innerText(),'刷新数据');
   responseMode='success';await page.locator('#refresh').click();
   await page.waitForSelector('.room');
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已刷新');
   assert.equal(refreshes,requestCount);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert.deepEqual(errors,[]);await page.close();
  }
  console.log('Refresh UI passed: local collection preserved; public manual read, latest data, no collection POST or owner setup, duplicate prevention, filter retention, failed-read recovery on desktop/mobile.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
