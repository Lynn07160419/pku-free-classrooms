// Deterministic UI acceptance. All personal/data APIs are mocked; no real account is accessed.
// PKU_SCHEDULE_TEST_URL may target the deployed static assets for the same UI checks.
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.PKU_SCHEDULE_TEST_URL||'http://127.0.0.1:8794';
const output=process.env.PKU_SCHEDULE_QA_DIR||'.runtime/schedule-qa';
const freeze=()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-11-05T12:00:00+08:00']));}static now(){return new D('2026-11-05T12:00:00+08:00').getTime();}};};
const buildings=['一教','二教','三教','四教','理教','文史','哲学','地学','国关','政管'];
const periods=[['08:00','08:50'],['09:00','09:50'],['10:10','11:00'],['11:10','12:00'],['13:00','13:50'],['14:00','14:50'],['15:10','16:00'],['16:10','17:00'],['17:10','18:00'],['18:40','19:30'],['19:40','20:30'],['20:40','21:30']].map(([start,end],i)=>({period:i+1,start,end}));
const dates=Array.from({length:7},(_,i)=>'2026-11-0'+(i+2));
const event=(date,id,start_time,end_time,building,title)=>({date,id,original_date:date,start_date:date,start_time,end_time,building,place:building,room:'203',title,version:1,recurrence:{freq:'none'}});
const initialEvents=dates.flatMap(d=>[event(d,d+'a','10:10','12:00','一教','社会研究方法'),event(d,d+'b','15:10','17:00','二教','统计分析')]);
function publicFixture(transferOnly=false){
 const row=(room,overrides={})=>({room,cap:40,...Object.fromEntries(periods.map(p=>['c'+p.period,''])),...overrides});
 return {snapshot:{fetched_at:'2026-11-05T12:00:00+08:00',periods,queries:dates.slice(3,6).flatMap(date=>buildings.map(building=>({date,building,rows:[...(!transferOnly?[row('101')]:[]),row('102',{c6:'占用'}),row('103',{c5:'占用'})]})))},config:{buildings:Object.fromEntries(buildings.map(b=>[b,{open:'07:00',close:'22:30'}]))}};
}
async function setup(browser,width){
 const context=await returningContext(browser, {viewport:{width,height:1000}});await context.addInitScript(freeze);
 const state={events:structuredClone(initialEvents),public:publicFixture(),preference:'balanced',choices:{},revision:1};
 const user=()=>({username:'日程演示',revision:state.revision});
 const preferences=()=>({proximity:state.preference,study_choices:state.choices});
 await context.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url());let json;
  if(url.pathname==='/api/access/status')json={enabled:false};
   else if(url.pathname==='/api/auth/session')json={user:user(),csrf:'mock',preferences:preferences()};
  else if(url.pathname==='/api/me/calendar')json={user:user(),preferences:preferences(),events:state.events.filter(e=>e.date>=url.searchParams.get('start')&&e.date<=url.searchParams.get('end')),courses:state.events};
  else if(url.pathname==='/api/me/preferences'&&req.method()==='PATCH'){const body=req.postDataJSON();if(body.proximity)state.preference=body.proximity;if(body.study_choice){const {key,building,room}=body.study_choice;state.choices[key]={building,room};}state.revision++;json={user:user(),preferences:preferences()};}
  else if(url.pathname==='/api/data')json=state.public;
  else if(url.pathname==='/api/collector/status')json={status:'ready',fetched_at:state.public.snapshot.fetched_at};
  else throw Error('Unexpected API access: '+req.method()+' '+url.pathname);
  await route.fulfill({json});
 });
 const page=await context.newPage();await page.goto(base+'/my/');await page.locator('.study-item:not(.unavailable)').first().waitFor();
 return {context,page,state};
}
async function refresh(page,state){state.revision++;const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/me/calendar');await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await response;await page.waitForFunction(()=>!document.querySelector('#timetable').hidden);}
async function contained(page){assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Horizontal scroll must stay inside the weekly calendar');}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),errors=[];
 try{
  const desktop=await setup(browser,1440),mobile=await setup(browser,393),{page,state}=desktop;
  for(const x of [desktop,mobile])x.page.on('pageerror',e=>errors.push(e.message));
  assert.equal(await page.locator('.day-column').count(),7);
  assert.equal(await page.locator('.course-item').count(),14);
  assert.equal(await page.locator('.study-item:not(.unavailable)').count(),9);
  assert.equal(await page.locator('.study-item.unavailable').count(),0);
  assert.equal(await page.locator('.date-data-note').count(),4);
  assert((await page.locator('.study-item:not(.unavailable) .study-capacity').allTextContents()).every(label=>/^\d+ 座$/.test(label)));
  assert((await page.locator('.study-item.unavailable .study-capacity').allTextContents()).every(label=>label==='自习'));
  assert.equal(await page.locator('[data-study-kind="lunch"]').count(),0);
  assert.equal(await page.locator('#study-notes,#snapshot-time').count(),0);
  const day=page.locator('[data-day="2026-11-05"]'),course=day.locator('.course-item').first(),study=day.locator('[data-study-kind="between"]');
  const before=day.locator('[data-study-kind="before"]'),after=day.locator('[data-study-kind="after"]');
  const scale=.8,bounds=await day.boundingBox(),a=await course.boundingBox(),g=await study.boundingBox(),b=await day.locator('.course-item').last().boundingBox();
  assert(Math.abs(a.y-bounds.y-190*scale)<2);assert(Math.abs(g.y-bounds.y-314*scale)<2);assert(Math.abs(g.height-168*scale)<2);assert(g.y>a.y+a.height&&g.y+g.height<b.y);
  assert.match(await study.innerText(),/12:14–15:02/);
  await study.click();assert.match(await page.locator('#study-heading').innerText(),/^11月5日 自习(?:\s+\d+ (?:小时|分钟))?/);assert.match(await page.locator('#study-results').innerText(),/12:14–15:02/);await page.locator('#study-dialog .close-dialog').click();
  const pre=await before.boundingBox(),post=await after.boundingBox();
  assert(Math.abs(pre.y-bounds.y)<2);assert(Math.abs(pre.height-182*scale)<2);assert(pre.y+pre.height<=a.y-7*scale);
  assert(Math.abs(post.y-b.y-b.height-3*scale)<2);assert(Math.abs(post.height-327*scale)<2);
  assert(post.y+post.height<=bounds.y+bounds.height);
  assert.match(await before.innerText(),/07:00–10:02/);assert.match(await after.innerText(),/17:03–22:30/);
  await before.click();assert.match(await page.locator('#study-heading').innerText(),/^11月5日 自习(?:\s+\d+ (?:小时|分钟))?/);
  assert.match(await page.locator('#study-results').innerText(),/07:00–10:02/);assert.doesNotMatch(await page.locator('#study-results').innerText(),/上一堂 →/);
  await page.locator('#study-dialog .close-dialog').click();
  await after.click();assert.match(await page.locator('#study-heading').innerText(),/^11月5日 自习(?:\s+\d+ (?:小时|分钟))?/);
  assert.doesNotMatch(await page.locator('#study-results').innerText(),/这里 → 下一堂|提前 5 分钟/);
  await page.locator('#study-dialog .close-dialog').click();
  assert.notEqual(await course.evaluate(e=>getComputedStyle(e,'::before').backgroundColor),await study.evaluate(e=>getComputedStyle(e,'::before').backgroundColor));
  const header=await page.locator('[data-date="2026-11-05"]').boundingBox();assert(Math.abs(header.x-bounds.x)<2);assert(Math.abs(header.width-bounds.width)<2);
  await course.click();assert.equal(await page.locator('#event-title').innerText(),'社会研究方法');await page.locator('#event-dialog .close-dialog').click();
  await study.click();assert.match(await page.locator('#study-results').innerText(),/全程空闲/);assert.doesNotMatch(await page.locator('#study-results').innerText(),/换教室方案/);
  fs.mkdirSync(output,{recursive:true});await page.screenshot({path:output+'/alternatives.png'});
  await page.locator('#proximity').selectOption('previous');await page.waitForFunction(()=>!document.querySelector('#proximity').disabled);assert.match(await study.innerText(),/一教 101/);
  await page.locator('#proximity').selectOption('next');await page.waitForFunction(()=>!document.querySelector('#proximity').disabled);assert.match(await study.innerText(),/二教 101/);
  await page.locator('#proximity').selectOption('balanced');await page.waitForFunction(()=>!document.querySelector('#proximity').disabled);
  await page.locator('#study-dialog .close-dialog').click();
  // A saved afternoon choice is reused across noon only if the entire break stays free.
  state.choices={'2026-11-05|between|780|910':{building:'国关',room:'101'},'2026-11-05|lunch|720|780':{building:'二教',room:'102'}};
  await refresh(page,state);await study.filter({hasText:'国关 101'}).waitFor();
  await study.click();assert.equal(await page.locator('.study-option[aria-pressed="true"] strong').innerText(),'国关 101');await page.locator('#study-dialog .close-dialog').click();
  await page.reload();await study.filter({hasText:'国关 101'}).waitFor();
  state.choices={};await refresh(page,state);await study.filter({hasText:'二教 101'}).waitFor();
  await page.screenshot({path:output+'/desktop-week.png',fullPage:true});await mobile.page.screenshot({path:output+'/mobile-week.png',fullPage:true});
  assert.equal(await page.locator('[data-date="2026-11-02"] .date-data-note').innerText(),'当天暂无教室数据');
  assert.equal(await page.locator('[data-day="2026-11-02"] .study-item').count(),0);
  // A data refresh must update both the schedule and an already open alternatives dialog.
  await study.click();state.public=publicFixture(true);state.public.snapshot.fetched_at='2026-11-05T12:01:00+08:00';await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await page.waitForFunction(()=>document.querySelector('#study-results').textContent.includes('暂无连续空闲教室'));
  assert.match(await study.innerText(),/暂无连续空闲教室/);assert(await study.evaluate(e=>e.classList.contains('unavailable')));assert.doesNotMatch(await page.locator('#study-results').innerText(),/换教室|全程空闲/);await page.locator('#study-dialog .close-dialog').click();
  await page.locator('#refresh-classrooms').click();await page.waitForFunction(()=>document.querySelector('#refresh-classrooms').textContent==='已刷新');
  // Removing the notes panel must not break refresh failure and retry feedback.
  await page.route('**/api/data',route=>route.fulfill({status:503,json:{error:'测试读取失败'}}));
  await page.locator('#refresh-classrooms').click();await page.locator('#notice').filter({hasText:'测试读取失败'}).waitFor();
  assert.equal(await page.locator('#refresh-classrooms').innerText(),'重试');
  await page.unroute('**/api/data');await page.locator('#refresh-classrooms').click();await page.waitForFunction(()=>document.querySelector('#refresh-classrooms').textContent==='已刷新');
  assert.equal(await page.locator('#notice').innerText(),'');
  // Short breaks stay empty, including the first/last twenty minutes of the day.
  state.events=[event('2026-11-05','short-a','07:20','12:00','一教','上午课'),event('2026-11-05','short-b','12:20','22:10','一教','下午课')];
  await refresh(page,state);await day.locator('[data-course="short-a"]').waitFor();
  assert.equal(await day.locator('.study-item').count(),0);
  state.events[1].start_time='12:32';await refresh(page,state);
  await day.locator('.study-item:not(.unavailable)').waitFor();
  assert.equal(await day.locator('.study-item').count(),1);
  assert.match(await day.locator('.study-item').getAttribute('aria-label'),/12:03–12:24/);
  // A forty-minute evening break offers both familiar rooms and saves the choice.
  state.events=[{...event('2026-11-05','evening-a','17:10','18:00','一教','下午课'),room:'103'},
    {...event('2026-11-05','evening-b','18:40','20:30','二教','晚课'),room:'102'}];
  await refresh(page,state);await day.locator('[data-course="evening-a"]').waitFor();
  const evening=day.locator('[data-study-kind="between"]');
  await evening.click();
  const originalRoom=page.locator('[data-study-room="一教-103"]'),nextRoom=page.locator('[data-study-room="二教-102"]');
  await originalRoom.waitFor();await nextRoom.waitFor();
  assert.match(await originalRoom.innerText(),/留在上堂课教室，无需移动/);
  assert.match(await nextRoom.innerText(),/下一堂课就在这里/);
  assert.match(await nextRoom.innerText(),/18:40/);
  assert.match(await nextRoom.innerText(),/可自习到上课/);
  await page.screenshot({path:output+'/evening-classrooms.png'});
  await nextRoom.click();await page.locator('#study-dialog').waitFor({state:'hidden'});
  assert.match(await evening.innerText(),/二教 102/);assert.match(await evening.getAttribute('aria-label'),/–18:40/);
  await page.reload();await evening.filter({hasText:'二教 102'}).waitFor();
  assert.match(await evening.getAttribute('aria-label'),/–18:40/);
  await evening.click();
  await originalRoom.click();await page.locator('#study-dialog').waitFor({state:'hidden'});
  assert.match(await evening.getAttribute('aria-label'),/一教 103/);assert.match(await evening.getAttribute('aria-label'),/18:00/);
  // Overlapping courses keep separate lanes; their adjacent study gap is not recommended.
  state.events=initialEvents.map(e=>({...e,conflict:e.date==='2026-11-05'&&e.id.endsWith('a')}));
  state.events.push({...event('2026-11-05','overlap','11:00','12:10','一教','重叠课程'),conflict:true});await refresh(page,state);
  await day.locator('[data-course="overlap"]').waitFor();
  const one=await day.locator('.course-item').filter({hasText:'社会研究方法'}).boundingBox(),two=await day.locator('[data-course="overlap"]').boundingBox();
  assert(one.x+one.width<=two.x||two.x+two.width<=one.x);assert.equal(await day.locator('.study-item:not(.unavailable)').count(),1);assert.match(await study.innerText(),/时间冲突/);assert.match(await before.innerText(),/时间冲突/);
  // A calendar change invalidates an open recommendation instead of keeping a stale room.
  await study.click();state.events=[];await refresh(page,state);await page.locator('#study-dialog').waitFor({state:'hidden'});await page.locator('.course-item').first().waitFor({state:'hidden'});
  assert.equal(await page.locator('[data-study-kind="all-day"]').count(),3);assert.equal(await page.locator('.course-item').count(),0);
  const allDay=day.locator('[data-study-kind="all-day"]');assert.match(await allDay.innerText(),/暂无连续空闲教室/);
  await allDay.click();assert.match(await page.locator('#study-heading').innerText(),/^11月5日 自习(?:\s+\d+ (?:小时|分钟))?/);assert.match(await page.locator('#study-results').innerText(),/暂无连续空闲教室/);await page.locator('#study-dialog .close-dialog').click();
  state.public=publicFixture();state.public.snapshot.fetched_at='2026-11-05T12:02:00+08:00';await refresh(page,state);
  await page.waitForFunction(()=>document.querySelector('[data-day="2026-11-05"] [data-study-kind="all-day"]').textContent.includes('101'));
  assert.match(await allDay.innerText(),/07:00–22:30/);assert(await page.locator('#study-preference').isHidden());
  await allDay.click();assert.match(await page.locator('#study-results').innerText(),/07:00–22:30/);assert.doesNotMatch(await page.locator('#study-results').innerText(),/上一堂|下一堂|换教室/);
  const alternative=page.locator('.study-option').nth(1),chosenName=await alternative.locator('strong').innerText();
  assert.equal(await alternative.evaluate(e=>getComputedStyle(e).borderLeftWidth),'0px');
  assert.notEqual(await alternative.evaluate(e=>getComputedStyle(e).backgroundColor),'rgba(0, 0, 0, 0)');
  await page.screenshot({path:output+'/select-room.png'});
  await alternative.click();await page.locator('#study-dialog').waitFor({state:'hidden'});assert((await allDay.innerText()).includes(chosenName));
  await page.reload();await allDay.filter({hasText:chosenName}).waitFor();
  await allDay.click();assert.equal(await page.locator('.study-option[aria-pressed="true"] strong').innerText(),chosenName);await page.locator('#study-dialog .close-dialog').click();
  const savedChoice=state.choices['2026-11-05|all-day|420|1350'];state.public.snapshot.queries.find(q=>q.date==='2026-11-05'&&q.building===savedChoice.building).rows.find(r=>r.room===savedChoice.room).c12='占用';
  state.public.snapshot.fetched_at='2026-11-05T12:03:00+08:00';await refresh(page,state);
  await page.waitForFunction(name=>!document.querySelector('[data-day="2026-11-05"] [data-study-kind="all-day"]').textContent.includes(name),chosenName);
  // Early/late custom courses are not clipped off the timetable.
  state.events=[event('2026-11-05','early','00:05','00:10','一教','凌晨课程'),event('2026-11-05','late','23:40','23:59','二教','晚课')];await refresh(page,state);
  await page.locator('[data-course="late"]').waitFor();
  const frame=await page.locator('#calendar').boundingBox();for(const id of ['early','late']){const box=await page.locator(`[data-course="${id}"]`).boundingBox();assert(box.y>=frame.y&&box.y+box.height<=frame.y+frame.height+1);}
  for(const width of [393,320]){
   await mobile.page.setViewportSize({width,height:852});await mobile.page.locator('#agenda-view').click();await contained(mobile.page);assert.equal(await mobile.page.locator('.agenda-list').count(),1);
   if(await mobile.page.locator('.agenda-ended').getAttribute('open')===null)await mobile.page.locator('.agenda-ended summary').click();
   assert.equal(await mobile.page.locator('.agenda-study').count(),3);
   if(width===393){await mobile.page.locator('[data-study-kind="before"]').click();const option=mobile.page.locator('.study-option').nth(1),name=await option.locator('strong').innerText();await mobile.page.screenshot({path:output+'/select-room-mobile.png'});await option.click();await mobile.page.locator('#study-dialog').waitFor({state:'hidden'});assert((await mobile.page.locator('[data-study-kind="before"]').innerText()).includes(name));}
   await mobile.page.locator('[data-study-kind="after"]').click();assert.match(await mobile.page.locator('#study-heading').innerText(),/^11月5日 自习\s+5 小时 27 分钟$/);await contained(mobile.page);await mobile.page.locator('#study-dialog .close-dialog').click();
   await mobile.page.locator('#week-view').click();assert.equal(await mobile.page.locator('.day-column').count(),7);await contained(mobile.page);
   assert(await mobile.page.locator('#schedule-scroll').evaluate(e=>e.scrollWidth>e.clientWidth));
   await mobile.page.locator('#schedule-scroll').evaluate(e=>e.scrollLeft=440);
   const hb=await mobile.page.locator('[data-date="2026-11-05"]').boundingBox(),cb=await mobile.page.locator('[data-day="2026-11-05"]').boundingBox();assert(Math.abs(hb.x-cb.x)<2);
   const axis=await mobile.page.locator('.time-axis').boundingBox(),scroll=await mobile.page.locator('#schedule-scroll').boundingBox();assert(Math.abs(axis.x-scroll.x)<2,'Time axis remains visible while swiping the week');
   if(width===320)await mobile.page.screenshot({path:output+'/mobile-week-320.png',fullPage:true});
   await mobile.page.locator('#agenda-view').click();await contained(mobile.page);
  }
  assert.deepEqual(errors,[]);
  const result={url:base+'/my/',checked_at:new Date().toISOString(),mocked_apis:true,real_accounts_accessed:false,week_and_agenda:true,time_geometry:true,before_and_after_classes:true,continuous_across_noon:true,unified_study_labels:true,legacy_choice_revalidated:true,notes_removed:true,refresh_retry:true,all_day_without_courses:true,continuous_rooms_only:true,select_room:true,saved_choice_after_reload:true,invalid_choice_replaced:true,solid_choice_cards:true,opening_closing_bounds:true,short_breaks_excluded:true,original_and_next_classrooms:true,evening_break:true,one_sided_travel:true,colors:true,preference_sort:true,refresh_updates_open_dialog:true,missing_data:true,overlap_lanes:true,phone_320_and_393:true};
  fs.writeFileSync(output+'/result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
