// Clock-driven UI checks with mocked APIs; no real accounts or writes.
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_CLOCK_URL||'http://127.0.0.1:8794',output=process.env.PKU_CLOCK_OUT||'.runtime/vertical-classrooms/clock-qa';
const snapshot=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json'));
const buildings=['一教','二教','三教','四教','理教','文史','哲学','地学','国关','政管'];
snapshot.fetched_at='2026-11-05T08:00:00+08:00';snapshot.queries=['2026-11-05','2026-11-06','2026-11-07'].flatMap(date=>buildings.map(building=>({date,building,rows:[{room:'101',cap:40,...Object.fromEntries(snapshot.periods.map(p=>['c'+p.period,'']))}]})));
const data={snapshot,config:{buildings:Object.fromEntries(buildings.map(b=>[b,{open:'07:00',close:'22:30'}]))}};
const events=[['10:10','12:00','社会政策'],['12:45','14:50','一个很长的课程名称用于检查文字不会超出卡片'],['15:11','17:00','医学英语']].map(([start_time,end_time,title],i)=>({id:'c'+i,date:'2026-11-05',original_date:'2026-11-05',start_date:'2026-11-05',start_time,end_time,title,place:'文史',building:'文史',room:i===0?'101':'216',version:1,recurrence:{freq:'none'}}));
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),errors=[],results=[];fs.mkdirSync(output,{recursive:true});
 try{for(const width of [1440,1024,768,393,320]){
  const minuteHeight=width<=760?.6:.8;
  const context=await returningContext(browser, {viewport:{width,height:900},timezoneId:'America/Los_Angeles',reducedMotion:'reduce'});
  let calendarReads=0;
  await context.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname,profile={user:{username:'clock_demo',revision:1},csrf:'mock',preferences:{proximity:'balanced',study_choices:{}}};let json;
   if(path==='/api/access/status')json={enabled:false};
   else if(path==='/api/auth/session')json=profile;
   else if(path==='/api/me/calendar'){calendarReads++;json={...profile,courses:events,events};}
   else if(path==='/api/data')json=data;
   else if(path==='/api/collector/status')json={fetched_at:snapshot.fetched_at};
   else throw Error('Unexpected API: '+path);
   await route.fulfill({json});
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install({time:new Date('2026-11-05T10:30:00+08:00')});
  await page.goto(base+'/my/');await page.locator('.current-time').waitFor();await page.locator('.study-item:not(.unavailable)').first().waitFor();
  const marker=page.locator('.current-time');assert.equal(await marker.innerText(),'现在 10:30');
  assert.equal(await marker.evaluate(e=>e.parentElement.dataset.day),'2026-11-05');
  const frame=await page.locator('[data-day="2026-11-05"]').boundingBox(),line=await marker.boundingBox();
  assert(Math.abs(line.y-frame.y-210*minuteHeight)<1);assert(Math.abs(line.width-frame.width+1)<2);
  const reads=calendarReads;await page.evaluate(()=>globalThis.originalCourse=document.querySelector('.course-item'));
  await page.clock.fastForward(61000);await page.waitForFunction(()=>document.querySelector('.current-time').textContent==='现在 10:31');
  assert(await page.evaluate(()=>globalThis.originalCourse===document.querySelector('.course-item')));assert.equal(calendarReads,reads);
  await page.locator('#today').click();await marker.waitFor();
  await page.waitForFunction(()=>globalThis.originalCourse!==document.querySelector('.course-item'));
  await page.waitForFunction(()=>{const r=document.querySelector('.current-time').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;});
  const hit=await marker.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+1)?.closest('.course-item')?.dataset.course;});assert.equal(hit,'c0');
  await page.locator('[data-course="c0"]').click();assert.equal(await page.locator('#event-title').innerText(),'社会政策');await page.locator('#event-dialog .close-dialog').click();
  // The noon recommendation is exactly 37 minutes: its room/capacity must be
  // fully visible without enlarging the colored interval or shifting its start.
  for(const mode of ['week']){
   await page.locator('#'+mode+'-view').click();
   for(const scale of [1,2]){
    await page.evaluate(scale=>document.documentElement.style.fontSize=16*scale+'px',scale);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${width}px ${scale*100}% page overflow`);
    const add=page.locator('#add-course');await add.scrollIntoViewIfNeeded();
    assert(await add.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el;}),`${width}px ${scale*100}% add-course is covered`);
    const short=page.locator('[data-day="2026-11-05"] [data-study-kind="between"][aria-label^="12:00"]');
    assert.match(await short.getAttribute('aria-label'),/12:00–12:37/);
    const shortRect=await short.boundingBox(),dayRect=await short.locator('..').boundingBox();
    assert(Math.abs(shortRect.height-37*minuteHeight*scale)<1);
    assert(Math.abs(shortRect.y-dayRect.y-300*minuteHeight*scale)<1);
    assert.equal(await short.locator('strong').innerText(),'文史 101');
    assert.equal(await short.locator('.study-capacity').innerText(),'40 座');
    const tiny=page.locator('[data-day="2026-11-05"] [data-study-kind="between"][aria-label^="14:53"]');
    assert.match(await tiny.getAttribute('title'),/14:53–15:03.*文史 101/);
    assert(await tiny.locator('.event-content').isHidden());
    if(mode==='week'&&scale===1){await tiny.click();await page.locator('#study-dialog').waitFor({state:'visible'});assert.match(await page.locator('#study-results').innerText(),/14:53–15:03/);await page.locator('#study-dialog .close-dialog').click();}
    for(const card of await page.locator('.schedule-event').all()){
     const overflow=await card.evaluate(el=>{
      const r=el.getBoundingClientRect();return [...el.querySelectorAll('strong,small,time')].filter(e=>e.getClientRects().length).filter(e=>{const b=e.getBoundingClientRect();return b.right>r.right+1||b.x<r.x-1||b.bottom>r.bottom+1||b.y<r.y-1;}).map(e=>e.textContent);
     });
     assert.deepEqual(overflow,[],`${width}px ${mode} ${scale*100}% clipped text`);
    }
    await short.scrollIntoViewIfNeeded();await page.screenshot({path:`${output}/short-${mode}-${width}-${scale}.png`});
   }
   await page.evaluate(()=>document.documentElement.style.fontSize='');
  }
  await page.screenshot({path:`${output}/now-${width}.png`});
  await page.locator('#agenda-view').click();await page.locator('[data-date="2026-11-04"]').click();await page.waitForFunction(()=>document.querySelector('#calendar-date').value==='2026-11-04');assert.equal(await marker.count(),0);
  await page.locator('#week-view').click();await page.locator('#today').click();await marker.waitFor();
  await page.waitForFunction(()=>{const r=document.querySelector('.current-time').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;});
  // Editing remains intact across an overnight clock rollover.
  await page.locator('#add-course').click();await page.locator('#course-title').fill('保留草稿');
  await page.clock.setSystemTime(new Date('2026-11-05T23:59:30+08:00'));await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await page.clock.fastForward(61000);assert.equal(await page.locator('#course-title').inputValue(),'保留草稿');assert.equal(await marker.count(),0);
  await page.locator('#course-dialog .close-dialog').first().click();await marker.waitFor();
  assert.equal(await marker.evaluate(e=>e.parentElement.dataset.day),'2026-11-06');assert.equal(await marker.innerText(),'现在 00:00');
  assert.equal(await page.locator('.week-strip .today').getAttribute('data-date'),'2026-11-06');
  results.push({width,beijing_timezone:true,live_minute_updates:true,no_calendar_rebuild_on_tick:true,today_navigation:true,nonblocking_line:true,compact_cards_no_text_overflow:true,exact_37_minute_geometry:true,tiny_study_details_accessible:true,font_scale_200_percent:true,other_dates_hide_line:true,midnight_and_edit_preserved:true});
  await context.close();
 }
 assert.deepEqual(errors,[]);fs.writeFileSync(output+'/result.json',JSON.stringify({url:base,mocked_apis:true,results},null,2));console.log(JSON.stringify({url:base,results}));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
