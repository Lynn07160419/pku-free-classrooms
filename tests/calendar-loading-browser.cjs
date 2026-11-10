// Slow and failed reads must never expose an uninitialized personal timetable.
// All account and calendar APIs are mocked; no real accounts are accessed.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8873';
const profile={user:{username:'loading_check',revision:1},csrf:'mock',preferences:{proximity:'balanced',study_choices:{}}};
const event={id:'real-course',version:1,date:'2026-11-10',original_date:'2026-11-10',start_date:'2026-11-10',start_time:'18:40',end_time:'20:30',title:'真实课程',building:'三教',place:'三教',room:'302',recurrence:{freq:'weekly',interval:1,weekdays:[1],end:'forever'}};
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{for(const width of [390,1440]){
  const context=await browser.newContext({viewport:{width,height:844}});
  await context.addInitScript(()=>{localStorage.setItem('xushi-guide:done','seen');for(const device of ['mobile','desktop'])localStorage.setItem('xushi:view:timetable:'+device,'day');});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install({time:new Date('2026-11-10T16:00:00+08:00')});
  let release,requested,gate,reads=0,failCalendar=false,failSession=false,signedIn=true,events=[event],revision=1;
  const hold=()=>{gate=new Promise(resolve=>release=resolve);return new Promise(resolve=>requested=resolve);};
  const pending=hold();
  await context.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;let json;
   const session={...profile,user:signedIn?{...profile.user,revision}:null};
   if(path==='/api/auth/session'){
    if(failSession)return route.fulfill({status:503,json:{error:'登录状态读取失败'}});
    json=session;
   }else if(path==='/api/me/calendar'){
    reads++;requested?.();requested=null;await gate;
    if(failCalendar)return route.fulfill({status:503,json:{error:'课程读取失败，请重试'}});
    json={...session,courses:events,events};
   }else if(path==='/api/data')json={snapshot:{fetched_at:'fixture',periods:[],queries:[]},config:{buildings:{}}};
   else if(path==='/api/collector/status')json={fetched_at:'fixture'};
   else throw Error('Unexpected API '+path);
   await route.fulfill({json}).catch(()=>{});
  });
  try{
   await page.goto(base+'/my/');await pending;
   assert(await page.locator('#timetable').isHidden(),'The timetable stays hidden until actual course data arrives');
   assert.equal(await page.locator('#calendar').innerHTML(),'','No placeholder timetable is constructed');
   assert(await page.locator('#calendar-loading').isVisible());
   release();await page.getByText('真实课程',{exact:true}).waitFor();
   assert.equal(await page.locator('#agenda-view').getAttribute('aria-pressed'),'true','Saved day-table preferences migrate to the daily agenda');assert.equal(await page.locator('#day-view').count(),0);
   assert(await page.locator('#calendar-loading').isHidden());
   const loaded=await page.locator('#calendar').innerHTML();
   // Background synchronization retains the loaded schedule while a new read is pending.
   const background=hold();revision++;await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await background;
   assert(await page.locator('#timetable').isVisible());assert.equal(await page.locator('#calendar').innerHTML(),loaded);
   failCalendar=true;release();await page.locator('#notice').filter({hasText:'课程读取失败'}).waitFor();
   assert(await page.getByText('真实课程',{exact:true}).isVisible());
   // An initial failure offers a retry instead of showing an empty schedule.
   await page.reload();await page.locator('#calendar-retry').waitFor();
   assert(await page.locator('#timetable').isHidden());assert.equal(await page.locator('#calendar').innerHTML(),'');
   failCalendar=false;await page.locator('#calendar-retry').click();await page.getByText('真实课程',{exact:true}).waitFor();
   // A genuinely empty calendar becomes visible only after its successful response.
   events=[];const empty=hold();await page.reload();await empty;
   assert(await page.locator('#timetable').isHidden());release();await page.locator('#timetable').waitFor();
   assert(await page.locator('#calendar-loading').isHidden());assert.equal(await page.locator('[data-course]').count(),0);
   failSession=true;await page.reload();await page.locator('#calendar-retry').waitFor();
   assert(await page.locator('#auth').isHidden());assert(await page.locator('#timetable').isHidden());
   failSession=false;signedIn=false;const before=reads;await page.locator('#calendar-retry').click();await page.locator('#auth').waitFor();
   assert.equal(reads,before);assert(await page.locator('#calendar-loading').isHidden());
   assert.deepEqual(errors,[]);
  }finally{release();await context.close();}
 }
 console.log('Calendar loading passed: delayed reads, no placeholder flash, background refresh, retry, real empty state and signed-out state on phone and desktop.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
