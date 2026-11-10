const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8791';
const full={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:[],sync_mode:'mobile'};
full.snapshot.schema_version=2;
const partial=structuredClone(full);
partial.snapshot.queries=partial.snapshot.queries.filter(q=>q.date!=='2026-09-30');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  for(const viewport of [{width:1440,height:1050},{width:393,height:852}]){
   const context=await returningContext(browser, {viewport});
   await context.addInitScript(()=>{const RealDate=Date;globalThis.Date=class extends RealDate{constructor(...a){super(...(a.length?a:['2026-09-28T13:00:00+08:00']));}static now(){return new RealDate('2026-09-28T13:00:00+08:00').getTime();}};});
   let current=partial;
   await context.route('**/api/data',r=>r.fulfill({json:current}));
   await context.route('**/api/collector/status',r=>r.fulfill({json:{status:'ready',mode:'mobile',fetched_at:current.snapshot.fetched_at}}));
   const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(base+'/');await page.waitForSelector('.room');
   assert.equal(await page.locator('#date option').count(),3);
   assert.match(await page.locator('#date option[value="2026-09-30"]').innerText(),/暂无数据/);
   await page.locator('#date').selectOption('2026-09-30');
   assert.equal(await page.locator('.room').count(),0);assert.equal(await page.locator('.plan').count(),0);
   assert.match(await page.locator('#results').innerText(),/暂无完整课表/);
   await page.locator('#date').selectOption('2026-09-29');assert(await page.locator('.room').count()>0);
   // A new independent browser session reads the already-published days too.
   const other=await context.newPage();await other.goto(base+'/');await other.waitForSelector('.room');
   await page.locator('#date').selectOption('2026-09-30');
   current=structuredClone(full);current.snapshot.fetched_at='2026-09-28T12:59:00+08:00';
   await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
   await page.waitForSelector('.room');
   assert.equal(await page.locator('#date').inputValue(),'2026-09-30');
   assert.doesNotMatch(await page.locator('#date option[value="2026-09-30"]').innerText(),/暂无数据/);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
   await context.close();
  }
  console.log('Daily publication UI: available days query normally; missing day never appears free; new visitors and resumed pages read updates.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
