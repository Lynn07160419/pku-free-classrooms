// Public capacity filtering affects every view and each room in a transfer plan.
const {chromium}=require('playwright');
const {returningContext}=require('./returning-visitor.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8896';
const out=process.env.PKU_CAPACITY_OUT||'.runtime/mobile-refresh-20261117/qa';
const periods=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')).periods;
const row=(room,cap,busy=[])=>({room,cap,...Object.fromEntries(periods.map(p=>['c'+p.period,busy.includes(p.period)?'占用':'']))});
const rows=[row('101',20),row('102',40),row('103',60),row('104',80),row('105','未知'),row('106',80,[7,8]),row('107',80,[5,6]),row('201',120)];
const snapshot={periods,fetched_at:'2026-11-17T13:00:00+08:00',queries:['2026-11-17','2026-11-18','2026-11-19'].flatMap(date=>[
  {date,building:'一教',rows},{date,building:'二教',rows:[row('501',160)]}
])};
const data={snapshot,config:{buildings:{一教:{open:'07:00',close:'22:30'},二教:{open:'07:00',close:'22:30'}}},sync_mode:'mobile'};
async function openFilters(page){if(!await page.locator('#building-selector').evaluate(e=>e.open))await page.locator('#building-selector summary').click();}
const roomNames=page=>page.locator('.room-result-heading > strong, .room-name').allTextContents();
async function expand(page){const b=page.locator('.room-toggle');if(await b.isVisible()&&await b.getAttribute('aria-expanded')==='false')await b.click();}
(async()=>{
 fs.mkdirSync(out,{recursive:true});const browser=await chromium.launch({channel:'chrome',headless:true}),metrics=[];
 try{for(const width of [390,320,1440]){
  const context=await returningContext(browser,{viewport:{width,height:844},hasTouch:width<761});
  await context.addInitScript(()=>{
    const D=Date;globalThis.Date=class extends D{constructor(...a){super(...(a.length?a:['2026-11-17T13:00:00+08:00']));}static now(){return new D('2026-11-17T13:00:00+08:00').getTime();}};
    Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition(success){success({coords:{latitude:39.9881902,longitude:116.3074195,accuracy:10}});}}});
  });
  await context.route('**/api/data',r=>r.fulfill({json:data}));
  await context.route('**/api/collector/status',r=>r.fulfill({json:{mode:'mobile',status:'ready',fetched_at:snapshot.fetched_at}}));
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/');await page.locator('#room-list').waitFor();
  await page.locator('[data-result-view=list]').click();
  await openFilters(page);await page.locator('#min-seats').fill('40');await page.locator('#max-seats').fill('80');
  assert.equal(await page.locator('#capacity-current').innerText(),'40–80 座');
  assert.deepEqual((await roomNames(page)).sort(),['一教 102','一教 103','一教 104','一教 106','一教 107']);
  assert.equal(await page.locator('#building-count').innerText(),'4 间可自习');
  assert.equal(await page.locator('#building-count').getAttribute('data-total'),'5');
  await page.screenshot({path:`${out}/filters-${width}.png`});
  await page.locator('#min-seats').fill('81');assert.match(await page.locator('#capacity-error').innerText(),/最多座位数不能少于/);assert.equal(await page.locator('#room-list').count(),0);
  await page.locator('#min-seats').fill('0');assert.match(await page.locator('#capacity-error').innerText(),/正整数/);
  await page.locator('#min-seats').fill('1.5');assert.match(await page.locator('#capacity-error').innerText(),/正整数/);
  await page.locator('#min-seats').fill('80');
  await page.locator('#building-selector summary').click();
  await page.locator('#range-mode').click();await page.locator('#start').fill('13:00');await page.locator('#end').fill('17:00');
  assert.equal(await page.locator('#min-seats').inputValue(),'80');
  assert.deepEqual((await roomNames(page)).sort(),['一教 104','一教 106','一教 107']);
  assert.equal(await page.locator('#building-count').innerText(),'1 间全程可用');
  assert.equal(await page.locator('#building-count').getAttribute('data-total'),'3');
  assert.deepEqual(await page.locator('.plan-step small').allTextContents(),['一教 106','一教 107']);
  await page.locator('#only-free').check();assert.deepEqual(await roomNames(page),['一教 104']);
  const before=await page.locator('.result-views').boundingBox();await page.locator('[data-result-view=timeline]').click();
  assert.deepEqual(await roomNames(page),['一教 104']);const after=await page.locator('.result-views').boundingBox();assert.equal(before.y,after.y);assert.equal(before.x,after.x);
  await page.locator('#only-free').uncheck();await page.locator('#date').selectOption('2026-11-18');
  await page.locator('#refresh').click();await page.locator('#refresh').filter({hasText:'已刷新'}).waitFor();
  assert.equal(await page.locator('#max-seats').inputValue(),'80');
  assert.deepEqual((await roomNames(page)).sort(),['一教 104','一教 106','一教 107']);
  await openFilters(page);await page.locator('[data-choose="一教"]').click();await page.locator('[data-floor="2"]').click();
  assert.match(await page.locator('#results').innerText(),/没有符合座位数/);assert.equal(await page.locator('.plan').count(),0);
  await openFilters(page);await page.locator('#clear-seats').click();assert.equal(await page.locator('#capacity-current').innerText(),'座位不限');assert.deepEqual(await roomNames(page),['201']);
  await page.locator('[data-choose=all]').click();await expand(page);assert((await roomNames(page)).includes('一教 105'));
  await openFilters(page);await page.locator('#min-seats').fill('150');await page.locator('#building-selector summary').click();
  await page.locator('#locate').click();assert.equal(await page.locator('#building-current').innerText(),'不限教学楼');assert.deepEqual(await roomNames(page),['二教 501']);
  if(width<761){
   assert(await page.locator('.mobile-menu').isVisible());assert(await page.locator('.site-switcher').isHidden());
   await page.locator('.mobile-menu summary').click();assert(await page.getByRole('link',{name:'北大知道',exact:true}).isVisible());assert(await page.locator('.account-link').isVisible());
   await page.keyboard.press('Escape');assert(await page.locator('.site-switcher').isHidden());
   await openFilters(page);await page.addStyleTag({content:':root{font-size:200%}'});
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal overflow at 200% text');
   const inputs=await page.locator('.capacity-inputs input').evaluateAll(es=>es.map(e=>{const b=e.getBoundingClientRect();return {left:b.left,right:b.right,width:b.width};}));await page.screenshot({path:`${out}/filters-enlarged-${width}.png`,fullPage:true});assert(inputs.every(b=>b.left>=0&&b.right<=width&&b.width>35),JSON.stringify({width,inputs}));
  }
  assert.deepEqual(errors,[]);metrics.push({width,range_and_single_bound:true,invalid_and_empty_feedback:true,transfer_plan_filtered:true,view_date_refresh_preserves_filter:true,nearest_respects_capacity:true});await context.close();
 }
 fs.writeFileSync(out+'/capacity-result.json',JSON.stringify(metrics,null,2));console.log(JSON.stringify(metrics));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
