const {clickPlace,showRecurrence}=require('./experience-controls.cjs');
// All APIs are mocked, including writes. Safe for deployed static-asset checks.
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_SPORTS_TEST_URL||'http://127.0.0.1:8794';
const output=process.env.PKU_SPORTS_QA_DIR||'.runtime/sports-venues/qa';
const venues=['邱德拔','五四体育场','第一体育馆','第二体育馆'];
const buildings=['一教','二教','三教','四教','理教','文史','哲学','地学','国关','政管'];
const snapshot=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json'));
snapshot.fetched_at='2026-11-05T12:00:00+08:00';
snapshot.queries=['2026-11-05','2026-11-06','2026-11-07'].flatMap(date=>buildings.map(building=>({date,building,rows:[{room:'101',cap:40,...Object.fromEntries(snapshot.periods.map(p=>['c'+p.period,'']))}]})));
const publicData={snapshot,config:{buildings:Object.fromEntries(buildings.map(b=>[b,{open:'07:00',close:'22:00'}]))},research:[],sync_mode:'mobile'};
const freeze=()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-11-05T12:00:00+08:00']));}static now(){return new D('2026-11-05T12:00:00+08:00').getTime();}};};
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),errors=[];fs.mkdirSync(output,{recursive:true});
 try {
  for(const width of [1440,393,320]) {
   const context=await returningContext(browser, {viewport:{width,height:1000}});await context.addInitScript(freeze);
   let courses=[],revision=1;
   const profile=()=>({user:{username:'sports_demo',revision},csrf:'mock',preferences:{proximity:'balanced',study_choices:{}}});
   await context.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;let json;
    if(path==='/api/access/status')json={enabled:false};
   else if(path==='/api/auth/session')json=profile();
    else if(path==='/api/me/calendar')json={...profile(),courses,events:courses.map(c=>({...c,date:'2026-11-05',original_date:'2026-11-05'}))};
    else if(path==='/api/me/courses/preview')json={dates:['2026-11-05','2026-11-12','2026-11-19']};
    else if(path==='/api/me/courses'&&req.method()==='POST') {
     const body=req.postDataJSON();assert(venues.includes(body.building)||!body.building&&body.place==='图书馆');assert.equal(body.reference_building,'');assert.equal(body.room,'');
     courses=[{...body,id:'sports',version:1}];revision++;json={...profile(),id:'sports'};
    } else if(path==='/api/data')json=publicData;
    else if(path==='/api/collector/status')json={status:'ready',fetched_at:snapshot.fetched_at,mode:'mobile'};
    else throw Error('Unexpected API access: '+req.method()+' '+path);
    await route.fulfill({json});
   });
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   for(const venue of [...venues,'其他地点']) {
    courses=[];revision++;await page.goto(base+'/my/');await page.locator('#add-course').click();
    await page.locator('[data-choice-for="start-status"] [data-value="started"]').click();await page.locator('#weekdays input[value="3"]').check();
    await page.locator('[data-period="2"]').click();await page.locator('[data-period="3"]').click();
    await showRecurrence(page);await page.locator('#frequency').selectOption('weekly');await showRecurrence(page);await page.locator('#interval').fill('1');assert.equal(await page.locator('#repeat-end').inputValue(),'forever');
    await clickPlace(page,'[data-building="'+venue+'"]');
    if(venue==='其他地点'){
     assert(await page.locator('#custom-location').isVisible());await page.locator('#save-course').click();
     assert(await page.locator('#course-dialog').isVisible());assert.equal(await page.locator('#course-place').getAttribute('aria-invalid'),'true');
     await page.locator('#course-place').fill('图书馆');
    }else assert(await page.locator('#custom-location').isHidden());
    assert.equal(await page.locator('#course-room').getAttribute('required'),null);
    assert.equal(await page.locator('#room-label').innerText(),'场地 / 房间');
    assert(!venues.some(v=>publicData.snapshot.queries.some(q=>q.building===v)));
    await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);
    // Switching back to a teaching building restores its room requirement.
    await clickPlace(page,'[data-building="一教"]');await page.locator('#save-course').click();
    assert(await page.locator('#course-dialog').isVisible());assert.equal(await page.locator('#course-room').getAttribute('aria-invalid'),'true');
    await clickPlace(page,'[data-building="'+venue+'"]');await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);
    await page.locator('#course-room').focus();await page.locator('#course-title').focus();assert.equal(await page.locator('#room-error').innerText(),'');
    assert(await page.locator('#course-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth));
    if(venue==='邱德拔'){await page.locator('#place-choices').scrollIntoViewIfNeeded();await page.screenshot({path:`${output}/venues-${width}.png`});}
    await page.locator('#save-course').click();await page.locator('#course-dialog').waitFor({state:'hidden'});
    const course=page.locator('.course-item').filter({hasText:venue==='其他地点'?'图书馆':venue});await course.waitFor();
    if(venue!=='其他地点'){
    const study=page.locator('[data-day="2026-11-05"] .study-item:not(.unavailable)').first();await study.waitFor();await study.click();
    assert(await page.locator('.study-option').count()>0);assert.doesNotMatch(await page.locator('#study-results').innerText(),/请完善|请为相邻课程/);
    for(const name of await page.locator('.study-option strong').allTextContents())assert(buildings.some(b=>name.startsWith(b+' ')));
    await page.locator('#study-dialog .close-dialog').click();
    }
    await course.click();await page.locator('#edit-scope').selectOption('all');await page.locator('#edit-course').click();
    assert.equal(await page.locator('[data-building="'+venue+'"]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('#custom-location').isVisible(),venue==='其他地点');
    assert.equal(await page.locator('#course-room').inputValue(),'');assert.equal(await page.locator('#course-room').getAttribute('required'),null);
    await page.locator('#course-dialog .close-dialog').first().click();
   }
   await page.goto(base+'/');await page.locator('.room').first().waitFor();
   assert.equal(await page.locator('#building-choices button:not([data-choose="all"])').count(),10);
   for(const venue of venues)assert.equal(await page.locator('[data-choose="'+venue+'"]').count(),0);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await context.close();
  }
  assert.deepEqual(errors,[]);
  const result={url:base,all_apis_mocked:true,real_accounts_accessed:false,four_venues:true,no_reference_required:true,optional_venue_room:true,optional_other_location_room:true,classroom_room_still_required:true,save_and_edit:true,nearby_teaching_rooms:true,public_inventory_unchanged:true,desktop_and_phones:[1440,393,320]};
  fs.writeFileSync(output+'/result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
