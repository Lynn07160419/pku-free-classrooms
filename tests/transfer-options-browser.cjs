const {returningPage}=require('./returning-visitor.cjs');
const {selectQueryBuilding:building,selectQueryFloor:floor}=require('./experience-controls.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:[]};
// Add a genuinely full-range room alongside the historical transfer pair.
const query=fixture.snapshot.queries.find(q=>q.date==='2026-09-28'&&q.building==='一教');
query.rows.push({...query.rows[0],room:'199',...Object.fromEntries(Array.from({length:12},(_,i)=>['c'+(i+1),'']))});
const available=async page=>Number(await page.locator('#building-count').getAttribute('data-available'));
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  for(const viewport of [{width:1440,height:1050},{width:393,height:852}]){
   const page=await returningPage(browser, {viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.clock.setFixedTime(new Date('2026-09-28T13:00:00+08:00'));
   await page.route('**/api/data',r=>r.fulfill({json:fixture}));
   await page.goto((process.env.PKU_SITE_URL||'http://127.0.0.1:8791')+'/?mode=range');await page.waitForSelector('#date option',{state:'attached'});
   await page.locator('#date').selectOption('2026-09-28');
   await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');
   await page.locator('[data-timetable-building="all|all"]').waitFor();
   assert.equal(await page.locator('#building-current').innerText(),'不限教学楼');
   await building(page,'一教');
   assert(await available(page)>0);assert.equal(await page.locator('.plan').count(),1);
   assert.match(await page.locator('.plan').innerText(),/换 1 次/);
   assert.doesNotMatch(await page.locator('#plans').innerText(),/没有全程空闲/);
   assert(await page.locator('#transfer-link').isVisible());await page.locator('#transfer-link').click();
   assert(new URL(page.url()).hash==='#plans');
   await page.locator('#only-free').check();assert(await page.locator('.room').count()>0);assert.equal(await page.locator('.plan').count(),1);
   await page.locator('#plans #transfer-options button').click();
   await page.getByRole('option',{name:'10 分钟'}).click();
   assert.match(await page.locator('.plan p').innerText(),/途中共 10 分钟/);
   await page.locator('#transfer').selectOption('5');
   await building(page,'all');
   assert.equal(await page.locator('#building-current').innerText(),'不限教学楼');
   assert(await available(page)>0);
   const planBuildings=await page.locator('.plan').evaluateAll(cards=>cards.map(card=>[...new Set([...card.querySelectorAll('.plan-step small')].map(step=>step.textContent.split(' ')[0]))]));
   assert(planBuildings.length>=2&&planBuildings.length<=3);
   assert(planBuildings.every(buildings=>buildings.length===1),'Each transfer plan stays in one building');
   await building(page,'理教');assert(await available(page)>0);assert(await page.locator('.plan').count()>0);
   await building(page,'一教');await floor(page,'1');
   for(const room of await page.locator('.plan-step small').allTextContents())assert.match(room,/一教 1\d\d/);
   await page.locator('#now-mode').click();assert.equal(await page.locator('.plan').count(),0);assert(await page.locator('#transfer-link').isHidden());
   assert(await page.locator('#plans').isHidden());assert(await page.locator('#only-free').isChecked());
   assert.deepEqual(errors,[]);await page.close();
  }
  console.log('Desktop and mobile: full-range rooms and transfer plans coexist; filters, plan link and now mode pass.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
