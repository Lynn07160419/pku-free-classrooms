const {clickPlace,showRecurrence}=require('./experience-controls.cjs');
// Exercise course entry against the isolated fixture server, never production accounts.
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.PKU_COURSE_START_URL||'http://127.0.0.1:8794',password='local-course-start-test-123';
const username='start_'+Date.now().toString(36);
const freeze=()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-11-05T12:00:00+08:00']));}static now(){return new D('2026-11-05T12:00:00+08:00').getTime();}};};
async function request(page,path,body,method){return page.evaluate(async({path,body,method})=>{
 const session=await (await fetch('/api/auth/session')).json();
 const r=await fetch(path,{method:method||(body?'POST':'GET'),headers:body?{'Content-Type':'application/json','X-CSRF-Token':session.csrf}:{},body:body?JSON.stringify(body):undefined});
 const result=await r.json();if(!r.ok)throw Error(result.error);return result;
},{path,body,method});}
async function ready(page){await page.waitForFunction(()=>document.querySelector('#course-form').getAttribute('aria-busy')==='false');assert(await page.locator('#course-validation').isHidden());assert(!(await page.locator('#course-dialog').innerText()).includes('日期预览'));}
async function save(page){await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);await page.locator('#save-course').click();await page.waitForFunction(()=>!document.querySelector('#course-dialog').open);}
async function weekday(page,values){for(let i=0;i<7;i++)await page.locator(`#weekdays input[value="${i}"]`).setChecked(values.includes(i));}
async function blankForm(page){
 if(await page.locator('#reset-draft').isVisible()){
   page.once('dialog',dialog=>dialog.accept());await page.locator('#reset-draft').click();
 }
 assert.equal(await page.locator('#start-status').inputValue(),'started');assert.equal(await page.locator('#weekdays input:checked').count(),0);
 assert(await page.locator('#course-form input,#course-form select').evaluateAll(fields=>fields.filter(e=>e.type!=='checkbox'&&!['repeat-end','frequency','interval','start-status'].includes(e.id)).every(e=>e.value==='')));
 assert.equal(await page.locator('#repeat-end').inputValue(),'forever');
 assert.equal(await page.locator('#repeat-end').getAttribute('required'),null);
 assert.equal(await page.locator('#frequency').inputValue(),'weekly');assert.equal(await page.locator('#interval').inputValue(),'1');
 assert(!(await page.locator('#interval').isVisible()));
 assert(!(await page.locator('#repeat-end-label').isVisible()));
 assert(!(await page.locator('#save-course').isDisabled()));
}
async function chooseOptions(page){
 await flag(page,'start-status','started');
 const day=(new Date((await page.locator('#calendar-date').inputValue())+'T12:00:00+08:00').getUTCDay()+6)%7;
 await weekday(page,[day]);await pickPeriods(page,2,3);await clickPlace(page,'[data-building="一教"]');
 await showRecurrence(page);await page.locator('#frequency').selectOption('weekly');await showRecurrence(page);await page.locator('#interval').fill('1');await showRecurrence(page);await page.locator('#repeat-end').selectOption('forever');
}
async function openNew(page,title){await page.locator('#add-course').click();await blankForm(page);await page.locator('#course-title').fill(title);await chooseOptions(page);await page.locator('#course-room').fill('203');}
async function flag(page,id,value){await page.locator(`[data-choice-for="${id}"] [data-value="${value}"]`).click();}
async function pickPeriods(page,start,end,touch=false){
 const pick=async i=>{const button=page.locator(`#period-choices [data-period="${i}"]`);if(touch)await button.tap();else await button.click();};
 await pick(start);assert.equal(await page.locator(`#period-choices [data-period="${start}"] small`).innerText(),'起止');
 await pick(end);
 assert.deepEqual(await page.locator('#period-choices [aria-pressed="true"]').evaluateAll(buttons=>buttons.map(b=>Number(b.dataset.period))),Array.from({length:Math.abs(end-start)+1},(_,i)=>Math.min(start,end)+i));
 assert.deepEqual(await page.locator('#period-choices .period-edge').allTextContents(),start===end?['起止']:['开始','结束']);
}
async function goDate(page,date){await page.locator('#calendar-date').fill(date);await page.locator('#calendar-date').dispatchEvent('change');}
async function edit(page,title,scope='all'){await page.locator('.course-item').filter({hasText:title}).first().click();await page.locator('#edit-scope').selectOption(scope);await page.locator('#edit-course').click();}
async function courses(page){return (await request(page,'/api/me/courses')).courses;}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),errors=[];
 const desktop=await returningContext(browser, {viewport:{width:1440,height:1050}}),mobile=await returningContext(browser, {viewport:{width:393,height:852},hasTouch:true,isMobile:true});
 await desktop.addInitScript(freeze);await mobile.addInitScript(freeze);
 const page=await desktop.newPage(),phone=await mobile.newPage();for(const p of [page,phone])p.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(base+'/my/');await page.locator('[data-auth="register"]').click();await page.locator('#username').fill(username);await page.locator('#auth-password').fill(password);
  await page.locator('#register-recovery-fields select').selectOption('hometown');
  await page.locator('#register-recovery-fields [name="answer"]').fill('青禾');
  await page.locator('#auth-submit').click();
  // Required room feedback stays next to the field and does not accept whitespace.
  await page.locator('#add-course').click();await blankForm(page);await chooseOptions(page);assert(await page.locator('#course-room').evaluate(e=>e.required));assert(!(await page.locator('#save-course').isDisabled()));
  await page.locator('#course-room').fill('   ');await page.locator('#course-title').click();assert.equal(await page.locator('#room-error').innerText(),'请填写教室号');assert(!(await page.locator('#save-course').isDisabled()));
  await page.locator('#course-room').fill('203');await ready(page);await page.locator('#course-dialog .close-dialog').first().click();
  // The first press selects one period and a second extends the interval.
  await openNew(page,'节次选择');assert(await page.locator('#custom-times').isHidden());assert(await page.locator('#course-start').isDisabled());
  assert.equal(await page.locator('#course-start').inputValue(),'10:10');assert.equal(await page.locator('#course-end').inputValue(),'12:00');
  assert.equal(await page.locator('#weekdays').evaluate(e=>e.closest('section').getAttribute('aria-labelledby')),'course-time-title');
  await page.locator('#period-choices [data-period="2"]').click();await ready(page);
  assert.equal(await page.locator('#course-end').inputValue(),'11:00');
  await page.locator('#period-choices [data-period="3"]').click();await ready(page);
  const periodTimes=[['08:00','08:50'],['09:00','09:50'],['10:10','11:00'],['11:10','12:00'],['13:00','13:50'],['14:00','14:50'],['15:10','16:00'],['16:10','17:00'],['17:10','18:00'],['18:40','19:30'],['19:40','20:30'],['20:40','21:30']];
  for(let i=0;i<12;i++){
   await pickPeriods(page,i,i);
   assert.equal(await page.locator('#course-start').inputValue(),periodTimes[i][0]);assert.equal(await page.locator('#course-end').inputValue(),periodTimes[i][1]);
  }
  await pickPeriods(page,4,5);await ready(page);await save(page);
  let timed=(await courses(page)).find(c=>c.title==='节次选择');assert.equal(timed.start_time,'13:00');assert.equal(timed.end_time,'14:50');
  await edit(page,'节次选择');assert(await page.locator('#custom-times').isHidden());assert.equal(await page.locator('#course-start').inputValue(),'13:00');assert.equal(await page.locator('#course-end').inputValue(),'14:50');
  await pickPeriods(page,8,2);assert.equal(await page.locator('#course-start').inputValue(),'10:10');assert.equal(await page.locator('#course-end').inputValue(),'18:00');
  await pickPeriods(page,9,9);await ready(page);await save(page);
  timed=(await courses(page)).find(c=>c.title==='节次选择');assert.equal(timed.start_time,'18:40');assert.equal(timed.end_time,'19:30');
  // Non-standard times remain exact when saved and edited; invalid custom ranges are rejected.
  await openNew(page,'自定义时间');await page.locator('#toggle-custom-time').click();assert(await page.locator('#period-times').isHidden());
  await page.locator('#course-start').fill('08:35');await page.locator('#course-end').fill('08:00');
  await page.waitForFunction(()=>document.querySelector('#course-validation').textContent.includes('结束时间须晚于开始时间'));assert(!(await page.locator('#save-course').isDisabled()));
  await page.locator('#course-end').fill('10:05');await ready(page);await save(page);
  await edit(page,'自定义时间');assert(await page.locator('#custom-times').isVisible());assert.equal(await page.locator('#course-start').inputValue(),'08:35');assert.equal(await page.locator('#course-end').inputValue(),'10:05');
  await page.locator('#toggle-custom-time').click();await page.locator('#toggle-custom-time').click();assert.equal(await page.locator('#course-start').inputValue(),'08:35');assert.equal(await page.locator('#course-end').inputValue(),'10:05');
  await page.locator('#course-title').fill('自定义时间已修改');await ready(page);await save(page);
  timed=(await courses(page)).find(c=>c.title==='自定义时间已修改');assert.equal(timed.start_time,'08:35');assert.equal(timed.end_time,'10:05');
  await openNew(page,'隔周课');assert.equal(await page.locator('#start-status').inputValue(),'started');assert(await page.locator('#first-date').isHidden());assert(await page.locator('#first-date').isDisabled());
  await showRecurrence(page);await page.locator('#interval').fill('2');await flag(page,'this-week','no');await weekday(page,[0]);
  assert(await page.locator('#next-class-week').isHidden());await ready(page);await save(page);
  let saved=(await courses(page)).find(c=>c.title==='隔周课');assert.equal(saved.start_date,'2026-11-09');assert.equal(saved.started,true);
  // A course that already started may have its first recorded occurrence next week.
  await phone.goto(base+'/my/');await phone.locator('#username').fill(username);await phone.locator('#auth-password').fill(password);await phone.locator('#auth-submit').click();await phone.locator('#timetable').waitFor({state:'visible'});
  await openNew(phone,'手机两次点按');await pickPeriods(phone,2,3,true);await ready(phone);assert.equal(await phone.locator('#course-start').inputValue(),'10:10');assert.equal(await phone.locator('#course-end').inputValue(),'12:00');await phone.locator('#course-dialog .close-dialog').first().click();
  await goDate(phone,'2026-11-09');await edit(phone,'隔周课');assert.equal(await phone.locator('#start-status').inputValue(),'started');assert(await phone.locator('#first-date').isHidden());assert.equal(await phone.locator('#this-week').inputValue(),'no');
  await phone.locator('#course-title').fill('隔周课已修改');await ready(phone);await save(phone);
  saved=(await courses(page)).find(c=>c.title==='隔周课已修改');assert.equal(saved.start_date,'2026-11-09');
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await openNew(page,'三周课');await showRecurrence(page);await page.locator('#interval').fill('3');await flag(page,'this-week','no');await page.locator('#next-class-week').selectOption('2');await weekday(page,[2]);await ready(page);
  await save(page);
  saved=(await courses(page)).find(c=>c.title==='三周课');assert.equal(saved.start_date,'2026-11-18');
  const triple=await request(page,'/api/me/calendar?start=2026-11-01&end=2026-12-31');assert.deepEqual(triple.events.filter(c=>c.id===saved.id).map(c=>c.date),['2026-11-18','2026-12-09','2026-12-30']);
  // An explicitly scheduled course must have a first date and keeps it on reload.
  await openNew(page,'未开始的课');await flag(page,'start-status','scheduled');assert(await page.locator('#first-date').isVisible());
  await page.locator('#first-date').fill('');await page.locator('#save-course').click();assert.match(await page.locator('#course-validation').innerText(),/第一次上课日期/);assert(await page.locator('#first-date').evaluate(el=>!el.validity.valid));
  await page.locator('#first-date').fill('2026-11-20');await page.locator('#first-date').dispatchEvent('change');await ready(page);await save(page);
  saved=(await courses(page)).find(c=>c.title==='未开始的课');assert.equal(saved.start_date,'2026-11-20');assert.equal(saved.started,false);
  await goDate(page,'2026-11-20');await edit(page,'未开始的课');assert.equal(await page.locator('#start-status').inputValue(),'scheduled');assert(await page.locator('#first-date').isVisible());await page.locator('#course-dialog .close-dialog').first().click();
  // Weekly multi-day courses use this week's weekdays even on another displayed week.
  await openNew(page,'本周多日课');await weekday(page,[0,3]);await showRecurrence(page);await page.locator('#interval').fill('2');await flag(page,'this-week','yes');await ready(page);await save(page);
  const multi=await request(page,'/api/me/calendar?start=2026-11-01&end=2026-11-30');assert.deepEqual(multi.events.filter(c=>c.title==='本周多日课').map(c=>c.date),['2026-11-02','2026-11-05','2026-11-16','2026-11-19','2026-11-30']);
  await openNew(page,'月底课');await showRecurrence(page);await page.locator('#frequency').selectOption('monthly');await showRecurrence(page);await page.locator('#month-mode').selectOption('last_day');await ready(page);await save(page);
  await openNew(page,'闰年课');await showRecurrence(page);await page.locator('#frequency').selectOption('yearly');await showRecurrence(page);await page.locator('#year-month').fill('2');await showRecurrence(page);await page.locator('#year-day').fill('29');await ready(page);await save(page);
  // Once-only classes use the explicitly entered date, without hidden weekly settings.
  await openNew(page,'单次课程');await showRecurrence(page);await page.locator('#frequency').selectOption('none');assert(await page.locator('#weekly-fields').isHidden());assert(await page.locator('#interval').isDisabled());await page.locator('#first-date').fill('2026-12-03');await ready(page);await save(page);
  const single=(await courses(page)).find(c=>c.title==='单次课程');assert.equal(single.start_date,'2026-12-03');assert.equal(single.recurrence.freq,'none');
  // Existing historical series and its cancellation survive a title-only edit.
  const legacy={title:'原有课程',start_date:'2026-10-01',start_time:'08:00',end_time:'08:50',building:'一教',room:'203',recurrence:{freq:'weekly',interval:2,weekdays:[3],end:'forever'}};
  const created=await request(page,'/api/me/courses',legacy);
  await request(page,'/api/me/courses/'+created.id,{version:1,scope:'one',original_date:'2026-10-15'},'DELETE');
  await goDate(page,'2026-10-29');await edit(page,'原有课程');assert(await page.locator('#first-date').isHidden());await page.locator('#course-title').fill('原有课程改名');await ready(page);await save(page);
  saved=(await courses(page)).find(c=>c.title==='原有课程改名');assert.equal(saved.start_date,'2026-10-01');
  let result=await request(page,'/api/me/calendar?start=2026-10-01&end=2026-11-30');assert.deepEqual(result.events.filter(c=>c.id===created.id).map(c=>c.date),['2026-10-01','2026-10-29','2026-11-12','2026-11-26']);
  // Single-occurrence rescheduling retains a date control; it is not a first-date question.
  await edit(page,'原有课程改名','one');assert(await page.locator('#start-status-label').isHidden());assert.equal(await page.locator('#first-date-title').innerText(),'本次上课日期');await page.locator('#first-date').fill('2026-10-30');await ready(page);await save(page);
  result=await request(page,'/api/me/calendar?start=2026-10-29&end=2026-10-30');assert.equal(result.events.find(c=>c.id===created.id).date,'2026-10-30');
  // Legacy annual rules infer their month/day from the saved date when edited.
  await request(page,'/api/me/courses',{...legacy,title:'原有年度课',recurrence:{freq:'yearly',interval:1,end:'forever'}});
  await goDate(page,'2026-10-01');await edit(page,'原有年度课');
  assert.equal(await page.locator('#year-month').inputValue(),'10');assert.equal(await page.locator('#year-day').inputValue(),'1');
  await page.locator('#course-title').fill('原有年度课改名');await ready(page);await save(page);
  fs.mkdirSync('.runtime/course-start-qa',{recursive:true});
  // Capture the actual form states at both widths.
  for(const [p,width] of [[page,1440],[phone,393],[phone,320]]){
   await p.setViewportSize({width,height:width>760?1050:852});
   await openNew(p,'');await showRecurrence(p);await p.locator('#interval').fill('2');await flag(p,'this-week','yes');await ready(p);
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await p.screenshot({path:`.runtime/course-start-qa/started-${width}.png`,fullPage:true});
   await flag(p,'start-status','scheduled');await p.screenshot({path:`.runtime/course-start-qa/scheduled-${width}.png`,fullPage:true});
   await flag(p,'start-status','started');await clickPlace(p,'[data-building="其他地点"]');await p.locator('#course-place').fill('理科五号楼');await p.locator('#reference-building').selectOption('理教');await showRecurrence(p);await p.locator('#frequency').selectOption('monthly');await showRecurrence(p);await p.locator('#month-mode').selectOption('last_weekday');await showRecurrence(p);await p.locator('#month-weekday').selectOption('3');await ready(p);
   await p.locator('#course-dialog').evaluate(e=>e.scrollTop=e.scrollHeight);await p.screenshot({path:`.runtime/course-start-qa/monthly-location-${width}.png`,fullPage:true});
   assert(await p.locator('#course-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth));
   await p.locator('#course-dialog .close-dialog').first().click();
  }
  assert.deepEqual(errors,[]);
  console.log('Course entry checks passed: all 12 periods, inclusive ranges, custom times, started/scheduled, active week, 2/3-week phase, cross-device persistence, monthly/yearly, existing anchors/cancellations, single-occurrence rescheduling, desktop/mobile.');
 }finally{
  await request(page,'/api/auth/delete',{password}).catch(()=>{});await browser.close();
 }
})().catch(e=>{console.error(e);process.exit(1);});
