const {returningPage}=require('./returning-visitor.cjs');
const {openQueryLocation:openLocation,selectQueryBuilding:building}=require('./experience-controls.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:[],sync_mode:'mobile'};
(async()=>{
 const {locations,distanceMeters}=await import('../site/dist/geo.mjs');
 const order=page=>page.locator('#building-choices button:not([data-choose="all"])').evaluateAll(buttons=>buttons.map(b=>b.dataset.choose));
 const defaultOrder=[...new Set(fixture.snapshot.queries.map(q=>q.building))];
 async function assertDistanceOrder(page,coords){
  assert.equal(await page.locator('#building-choices button').first().getAttribute('data-choose'),'all');
  assert.equal(await page.locator('[data-choose="all"] small').count(),0);
  const names=await order(page);assert.deepEqual([...names].sort(),[...defaultOrder].sort());
  const distances=names.map(name=>distanceMeters(coords,locations[name]));
  assert(distances.every((distance,i)=>!i||distance>=distances[i-1]),'Building choices must follow distance, regardless of availability');
 }
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
 async function setup(behavior,viewport={width:1440,height:1050}){
  const page=await returningPage(browser, {viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(behavior=>{
   const RealDate=Date;globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:['2026-09-28T10:15:00+08:00']));}static now(){return new RealDate('2026-09-28T10:15:00+08:00').getTime();}};
   window.geoCalls=0;Object.defineProperty(navigator,'geolocation',{configurable:true,value:{getCurrentPosition(success,error){window.geoCalls++;if(behavior.error)error({code:behavior.error});else success({coords:behavior.coords});}}});
  },behavior);
  await page.route('**/api/data',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(fixture)}));
  await page.goto((process.env.PKU_SITE_URL||'http://127.0.0.1:8791')+'/');await page.waitForSelector('.room');
  assert.equal(await page.evaluate(()=>window.geoCalls),0);
  return {page,errors};
 }
 const {page,errors}=await setup({coords:{latitude:39.9881902,longitude:116.3074195,accuracy:15}});
 assert.deepEqual(await order(page),defaultOrder);
 assert.equal(await page.locator('#building-choices button').count(),11);
 await openLocation(page);await page.locator('[data-choose="一教"]').click();assert.equal(await page.locator('.building').count(),1);assert.equal(await page.locator('[data-choose="一教"]').getAttribute('aria-pressed'),'true');
 await page.locator('[data-choose="三教"]').focus();await page.keyboard.press('Enter');
 assert.equal(await page.locator('#building-current').innerText(),'一教、三教');
 assert.equal(await page.locator('[data-choose="一教"]').getAttribute('aria-pressed'),'true');
 assert.equal(await page.locator('[data-choose="三教"]').getAttribute('aria-pressed'),'true');
 await page.locator('[data-floor="2"]').click();
 const requests=[];page.on('request',r=>requests.push(r.url()));
 await page.locator('#locate').click();assert.equal(await page.evaluate(()=>window.geoCalls),1);await openLocation(page);assert(await page.locator('#floor-picker').isVisible());assert.equal(await page.locator('[data-floor="2"]').getAttribute('aria-pressed'),'true');
 assert.equal(await page.locator('#building-current').first().innerText(),'一教、三教');
 assert.match(await page.locator('#location-status').innerText(),/最近可用.*二教/);
 assert(await page.locator('.room-name').evaluateAll(nodes=>nodes.every(n=>/^[一三]教 2/.test(n.textContent))));
 assert.doesNotMatch(await page.locator('#location-status').innerText(),/相邻楼距离接近/);
 await assertDistanceOrder(page,locations['二教']);
 const sortedOrder=await order(page);
 await building(page,'文史');assert.deepEqual(await order(page),sortedOrder);
 await page.locator('#refresh').click();await page.locator('#refresh').filter({hasText:'已刷新'}).waitFor();
 assert.deepEqual(await order(page),sortedOrder);assert.equal(await page.locator('#building').inputValue(),'文史');
 assert(!requests.some(u=>u.includes('latitude')||u.includes('39.9881902')||u.includes('longitude')||u.includes('116.3074195')));
 await building(page,'all');assert.deepEqual(await order(page),sortedOrder);
 assert.equal(await page.locator('#building-current').innerText(),'不限教学楼');
 assert.match(await page.locator('.room-name').first().innerText(),/^二教/);
 await building(page,'文史');await page.locator('[data-nearest="二教"]').click();assert.equal(await page.locator('.building').count(),1);
 await page.locator('#clear-location').click();assert.equal(await page.locator('#location-status').innerText(),'');assert(!/直线约/.test(await page.locator('#building-hours').innerText()));
 assert.deepEqual(await order(page),defaultOrder);
 assert.equal(await page.locator('.building').count(),1);assert.equal(await page.locator('#building').inputValue(),'二教');
 // Even if closest, a building with unverified opening hours is never recommended.
 delete fixture.config.buildings['国关'];
 await page.reload();await page.waitForSelector('.room');
 await page.evaluate(()=>Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition(success){success({coords:{latitude:39.9904487,longitude:116.3007181,accuracy:10}});}},configurable:true}));
 await page.locator('#locate').click();assert.notEqual(await page.locator('#building-current').first().innerText(),'国关');assert(!/国关/.test(await page.locator('#location-status').innerText()));
 assert.equal((await order(page))[0],'国关');await assertDistanceOrder(page,locations['国关']);
 await page.evaluate(()=>Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition(success){success({coords:{latitude:39.9881902,longitude:116.3074195,accuracy:10}});}},configurable:true}));
 await page.locator('#locate').click();await assertDistanceOrder(page,locations['二教']);
 await page.locator('#range-mode').click();await page.locator('#start').fill('23:00');await page.locator('#end').fill('23:30');assert.match(await page.locator('#location-status').innerText(),/暂无匹配/);
 assert.deepEqual(errors,[]);
 await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.locator('#now-mode').click();await page.locator('#clear-location').click();await page.screenshot({path:'/tmp/pku-buildings-mobile.png'});
 await page.setViewportSize({width:1440,height:1050});await page.screenshot({path:'/tmp/pku-buildings-desktop.png'});
 for(const code of [1,2,3]){const {page:p}=await setup({error:code});await building(p,'文史');await p.locator('#locate').click();assert.match(await p.locator('#location-status').innerText(),/权限|无法|超时/);assert.equal(await p.locator('#building-current').innerText(),'文史');assert(await p.locator('#locate').isEnabled());await p.close();}
 const {page:coarse}=await setup({coords:{latitude:39.99,longitude:116.3,accuracy:3000}});await coarse.locator('#locate').click();assert.match(await coarse.locator('#location-status').innerText(),/定位误差/);assert.equal(await coarse.locator('#building-current').first().innerText(),'不限教学楼');
 console.log('Location UI passed: distance-sorted choices, refresh/manual selection preserves order, relocalization reorders, clear restores default order, nearest eligible recommendation, no coordinate upload, keyboard/mobile, failure recovery.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
