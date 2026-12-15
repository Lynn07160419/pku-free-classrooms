const {clickPlace,showRecurrence}=require('./experience-controls.cjs');
// Slow preview responses must not block unrelated edits or overwrite a new draft.
// All personal APIs are mocked; this also checks deployed static assets safely.
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_FORM_URL||'http://127.0.0.1:8794';
const out=process.env.PKU_FORM_OUT||'.runtime/course-form-responsive/qa';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function blank(page){
 assert.equal(await page.locator('.course-form-body').evaluate(el=>el.scrollTop),0);
 assert.equal(await page.locator('#course-form [aria-pressed=true]').count(),1);
 assert.equal(await page.locator('#start-status').inputValue(),'started');
 assert.equal(await page.locator('#weekdays input:checked').count(),0);
 assert(await page.locator('#course-form input,#course-form select').evaluateAll(fields=>fields.filter(e=>e.type!=='checkbox'&&!['repeat-end','frequency','interval','start-status'].includes(e.id)).every(e=>e.value==='')));
 assert.equal(await page.locator('#repeat-end').inputValue(),'forever');
 assert.equal(await page.locator('#repeat-end').getAttribute('required'),null);
 assert.equal(await page.locator('#frequency').inputValue(),'weekly');assert.equal(await page.locator('#interval').inputValue(),'1');
 assert(!(await page.locator('#interval').isVisible()));
 assert(!(await page.locator('#repeat-end-label').isVisible()));
 assert(!(await page.locator('#save-course').isDisabled()));
}
async function ready(page){await page.waitForFunction(()=>document.querySelector('#course-form').getAttribute('aria-busy')==='false');}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),errors=[],measurements=[];
 fs.mkdirSync(out,{recursive:true});
 try{for(const width of [1440,393,320]){
  const context=await returningContext(browser, {viewport:{width,height:width>760?1050:852},hasTouch:width<760});
  let revision=1,previewRequests=[],failedRequests=0;
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  page.on('requestfailed',r=>{if(r.url().endsWith('/api/me/courses/preview'))failedRequests++;});
  await page.addInitScript(()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-11-05T12:00:00+08:00']));}static now(){return new D('2026-11-05T12:00:00+08:00').getTime();}};});
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   const profile={user:{username:'form-check',revision},csrf:'mock',preferences:{proximity:'balanced'}};
   let json;
   if(path==='/api/access/status')json={enabled:false};
   else if(path==='/api/auth/session')json=profile;
   else if(path==='/api/me/calendar')json={...profile,courses:[],events:revision===1?[]:[{id:'updated',version:1,title:'后台更新',date:'2026-11-05',original_date:'2026-11-05',start_time:'09:00',end_time:'09:50',place:'一教',building:'一教',room:'203'}]};
   else if(path==='/api/collector/status')json={fetched_at:'2026-11-05T12:00:00+08:00'};
   else if(path==='/api/data')json={snapshot:{fetched_at:'2026-11-05T12:00:00+08:00',queries:[],periods:[]},config:{buildings:{}}};
   else if(path==='/api/me/courses/preview'){
    const course=route.request().postDataJSON();previewRequests.push(course);
    const stale=course.recurrence.weekdays?.length===2;
    await pause(stale?850:600);json={dates:stale?[]:['2026-11-05']};
   }else throw Error('Unexpected API request: '+path);
   await route.fulfill({json}).catch(()=>{});
  });
  await page.goto(base+'/my/');await page.locator('#add-course').click();await blank(page);
  const bounds=async()=>page.evaluate(()=>{
   const body=document.querySelector('.course-form-body').getBoundingClientRect(),heading=document.querySelector('#course-dialog .dialog-heading').getBoundingClientRect(),actions=document.querySelector('#course-dialog .form-actions').getBoundingClientRect();
   return {headerTop:heading.top,footerTop:actions.top,contained:body.top>=heading.bottom-1&&body.bottom<=actions.top+1&&actions.bottom<=innerHeight};
  });
  await page.waitForFunction(()=>!document.querySelector('#course-dialog').getAnimations().length);
  const beforeScroll=await bounds();assert(beforeScroll.contained,JSON.stringify({width,...beforeScroll}));
  await page.locator('.course-form-body').evaluate(el=>el.scrollTop=el.scrollHeight);assert.deepEqual(await bounds(),beforeScroll);
  await page.locator('.course-form-body').evaluate(el=>el.scrollTop=0);
  await pause(450);assert.equal(previewRequests.length,0);
  await page.screenshot({path:`${out}/blank-${width}.png`,fullPage:true});
  const click=async selector=>width<760?page.locator(selector).tap():page.locator(selector).click();
  await click('[data-choice-for="start-status"] [data-value="started"]');
  await page.locator('#weekdays input[value="3"]').check();
  await click('[data-period="2"]');assert.deepEqual(await page.locator('#period-choices .period-edge').allTextContents(),['起止']);
  await click('[data-period="3"]');assert.deepEqual(await page.locator('#period-choices .period-edge').allTextContents(),['开始','结束']);
  await clickPlace(page,'[data-building="一教"]');await page.locator('#course-room').fill('203');
  await showRecurrence(page);await page.locator('#frequency').selectOption('weekly');assert.equal(await page.locator('#interval').inputValue(),'1');assert.equal(await page.locator('#repeat-end').inputValue(),'forever');
  await showRecurrence(page);await page.locator('#interval').fill('1');await ready(page);assert.equal(previewRequests.length,1);
  assert.equal(previewRequests[0].recurrence.end,'forever');
  assert.equal(await page.locator('#course-validation').innerText(),'');
  // Neither saving readiness nor dates change when editing these fields.
  for(const [id,value] of [['course-title','社会学'],['course-room','204'],['course-title','社会学导论']]){
   const before=previewRequests.length,started=performance.now();await page.locator('#'+id).fill(value);
   assert(!(await page.locator('#save-course').isDisabled()));
   measurements.push({width,field:id,save_blocked:false,settled_ms:Math.round(performance.now()-started)});
   await pause(180);assert.equal(previewRequests.length,before);
  }
  await page.locator('#course-room').fill('');await page.locator('#save-course').click();assert.match(await page.locator('#course-validation').innerText(),/请填写教室号/);assert.equal(await page.evaluate(()=>document.activeElement.id),'course-room');
  await page.locator('#course-room').fill('205');assert(!(await page.locator('#save-course').isDisabled()));
  assert.equal(previewRequests.length,1);
  // A pending obsolete recurrence request is canceled, and its empty result is ignored.
  await page.locator('#weekdays input[value="1"]').check();
  const deadline=performance.now()+5000;while(previewRequests.length<2&&performance.now()<deadline)await pause(20);assert.equal(previewRequests.length,2);
  await page.locator('#weekdays input[value="3"]').uncheck();await ready(page);
  await pause(400);assert.equal(await page.locator('#course-validation').innerText(),'');assert(failedRequests>=1);
  assert.equal(previewRequests.length,3);
  // A synchronization result can be accepted without rebuilding the hidden timetable.
  revision=2;const read=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/me/calendar');
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await read;
  assert(!(await page.locator('#calendar').innerText()).includes('后台更新'));
  assert.equal(await page.locator('#course-title').inputValue(),'社会学导论');
  await page.locator('#course-dialog .close-dialog').first().click();await page.locator('.course-item').filter({hasText:'后台更新'}).waitFor();
  await page.locator('#add-course').click();
  assert.equal(await page.locator('#course-title').inputValue(),'社会学导论');
  page.once('dialog',dialog=>dialog.dismiss());await page.locator('#reset-draft').click();
  assert.equal(await page.locator('#course-title').inputValue(),'社会学导论');
  page.once('dialog',dialog=>dialog.accept());await page.locator('#reset-draft').click();await blank(page);
  await click('[data-choice-for="start-status"] [data-value="scheduled"]');assert.equal(await page.locator('#first-date').inputValue(),'');
  await click('#toggle-custom-time');assert.equal(await page.locator('#course-start').inputValue(),'');assert.equal(await page.locator('#course-end').inputValue(),'');
  await page.locator('#course-start').fill('12:00');await page.locator('#course-end').fill('10:00');assert.match(await page.locator('#course-validation').innerText(),/结束时间须晚于/);
  assert.equal(await page.locator('#course-validation').evaluate(el=>el.parentElement.id),'course-time-feedback');
  await page.locator('#course-dialog .close-dialog').first().click();await page.locator('#add-course').click();
  assert.equal(await page.locator('#course-start').inputValue(),'12:00');
  assert.equal(await page.locator('#course-end').inputValue(),'10:00');
  assert(await page.locator('#course-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth));
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await context.close();
 }
 assert.deepEqual(errors,[]);fs.writeFileSync(out+'/metrics.json',JSON.stringify({simulated_api_latency_ms:600,measurements},null,2));
 console.log(JSON.stringify({url:base,blank_new_courses:true,unrelated_edit_requests:0,stale_preview_canceled:true,background_render_deferred:true,measurements}));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
