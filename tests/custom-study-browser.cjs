// Personal APIs, including writes, are mocked. Safe against deployed static files.
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_CUSTOM_STUDY_URL||'http://127.0.0.1:8794';
const output=process.env.PKU_CUSTOM_STUDY_OUT||'.runtime/custom-study/qa';
const buildings=['一教','二教','三教','四教','理教','文史','哲学','地学','国关','政管'];
const periods=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')).periods;
const dates=['2026-11-05','2026-11-06','2026-11-07'];
const freeze=()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-11-05T12:00:00+08:00']));}static now(){return new D('2026-11-05T12:00:00+08:00').getTime();}};};
const events=[{id:'before',start_time:'10:10',end_time:'12:00',building:'一教'},{id:'after',start_time:'15:10',end_time:'17:00',building:'二教'}].map(c=>({...c,room:'203',date:dates[0],original_date:dates[0],start_date:dates[0],place:c.building,title:'课程',version:1,recurrence:{freq:'none'}}));
const study=page=>page.locator('[data-day="2026-11-05"] [data-study-kind="between"]');
const custom=page=>page.locator('[data-study-mode="custom"]');
async function refresh(page){await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),errors=[],layouts=[];
 fs.mkdirSync(output,{recursive:true});
 try {
  for(const width of [1440,1024,768,393,320]) {
   const state={revision:1,proximity:'balanced',choices:{},failSave:false,writes:0};
   const row=room=>({room,cap:({'101':20,'102':40,'103':60,'201':40,'202':80,'203':120,'204':200})[room]||40,...Object.fromEntries(periods.map(p=>['c'+p.period,room==='301'&&[5,6].includes(p.period)?'占用':'']))});
   const data={snapshot:{fetched_at:'2026-11-05T12:00:00+08:00',periods,queries:dates.flatMap(date=>buildings.map(building=>({date,building,rows:['101','102','103','201','202','203','204','301'].map(row)})))},config:{buildings:Object.fromEntries(buildings.map(b=>[b,{open:'07:00',close:'22:30'}]))}};
   const profile=()=>({user:{username:'custom_study_demo',revision:state.revision},csrf:'mock',preferences:{proximity:state.proximity,study_choices:state.choices}});
   const context=await returningContext(browser, {viewport:{width,height:1000}});await context.addInitScript(freeze);
   await context.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;let json;
    if(path==='/api/access/status')json={enabled:false};
   else if(path==='/api/auth/session')json=profile();
    else if(path==='/api/me/calendar')json={...profile(),courses:events,events};
    else if(path==='/api/data')json=data;
    else if(path==='/api/collector/status')json={status:'ready',fetched_at:data.snapshot.fetched_at};
    else if(path==='/api/me/preferences'&&req.method()==='PATCH'){
     if(state.saveGate)await state.saveGate;
     if(state.failSave)return route.fulfill({status:503,json:{error:'测试保存失败'}});
     const body=req.postDataJSON();state.writes++;state.revision++;
     if(body.proximity)state.proximity=body.proximity;
     if(body.study_choice){const {key,building,room}=body.study_choice;state.choices[key]={building,room};}
     json=profile();
    }else throw Error('Unexpected API access: '+req.method()+' '+path);
    await route.fulfill({json});
   });
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.goto(base+'/my/');await page.locator('[data-day="2026-11-05"] [data-study-kind="between"]:not(.unavailable)').waitFor();
   assert(await page.locator('.preference-label').isHidden());
   const toolbar=await page.locator('.calendar-toolbar').boundingBox();
   const boxes=await Promise.all(['.calendar-toolbar h1','.date-controls','.view-controls','#add-course'].map(s=>page.locator(s).boundingBox()));
   if(width>=1440){const centers=boxes.map(b=>b.y+b.height/2);assert(Math.max(...centers)-Math.min(...centers)<3);}
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
    const a=boxes[i],b=boxes[j];assert(Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)<=1||Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)<=1,'Toolbar controls overlap');
   }
   layouts.push({width,height:toolbar.height,desktop_single_row:width>=1440});
   await page.screenshot({path:`${output}/toolbar-${width}.png`});
   await study(page).click();assert.equal(await page.locator('.preference-label').innerText(),'偏好设置');
   await page.getByRole('button',{name:'偏好设置：兼顾前后两堂课',exact:true}).click();
   await page.getByRole('option',{name:'靠近上一堂课',exact:true}).click();
   await page.waitForFunction(()=>document.querySelector('#proximity').value==='previous'&&!document.querySelector('#proximity').disabled);
   assert.equal(await page.locator('.study-option').count(),3);
   const original=await page.locator('.study-option strong').allTextContents();assert(!original.some(x=>x.startsWith('文史 ')));
   await custom(page).click();assert.equal(await page.locator('.study-option').count(),0);
   assert.equal(await page.locator('#study-buildings button').count(),10);
   assert.equal(await page.locator('#study-buildings [aria-pressed=true]').count(),0);
   await page.locator('[data-study-building="文史"]').click();assert.equal(await page.locator('.study-option').count(),3);
   assert.equal(await page.locator('[data-study-floor=""]').getAttribute('aria-pressed'),'true');
   await page.locator('[data-study-floor="3"]').click();assert.equal(await page.locator('.study-option').count(),0);
   assert.match(await page.locator('#study-results').innerText(),/暂无连续空闲教室/);
   await page.locator('[data-study-mode="system"]').click();assert.equal(await page.locator('.study-option').count(),3);
   await custom(page).click();assert.equal(await page.locator('[data-study-floor="3"]').getAttribute('aria-pressed'),'true');
   await page.locator('[data-study-floor="2"]').click();
   assert.deepEqual(await page.locator('.study-option strong').allTextContents(),['文史 201','文史 202','文史 203']);
   assert.deepEqual(await page.locator('.study-option-capacity').allTextContents(),['40 座','80 座','120 座']);
   // Shared times and routes appear once; room and capacity stay on each choice.
   assert(await page.locator('#study-common-details').isVisible());
   assert.equal(await page.locator('.study-option .study-option-time').count(),0);
   assert.equal(await page.locator('.study-option .study-option-route').count(),0);
   const beforeFilters=state.writes;
   await page.locator('#study-min-seats').fill('80');await page.locator('#study-max-seats').fill('120');
   assert.deepEqual(await page.locator('.study-option strong').allTextContents(),['文史 202','文史 203']);
   await page.locator('#study-min-seats').fill('121');assert.match(await page.locator('#study-capacity-error').innerText(),/最多座位数不能少于/);assert.equal(await page.locator('.study-option').count(),0);
   await page.locator('#study-min-seats').fill('80');await page.locator('#study-max-seats').fill('80');assert.equal(await page.locator('.study-option strong').innerText(),'文史 202');
   await page.locator('[data-study-building="一教"]').click();
   assert.equal(await page.locator('#study-buildings [aria-pressed=true]').count(),2);
   assert.equal(await page.locator('[data-study-floor="2"]').getAttribute('aria-pressed'),'true');
   assert.deepEqual((await page.locator('.study-option strong').allTextContents()).sort(),['一教 202','文史 202']);
   await page.locator('[data-study-building="一教"]').click();
   await page.locator('[data-study-mode="system"]').click();assert.equal(await page.locator('.study-option').count(),3);
   await custom(page).click();assert.equal(await page.locator('#study-min-seats').inputValue(),'80');assert.equal(await page.locator('.study-option strong').innerText(),'文史 202');
   await page.locator('#study-max-seats').fill('');await page.locator('#study-min-seats').fill('150');assert.equal(await page.locator('.study-option strong').innerText(),'文史 204');
   assert.equal(state.writes,beforeFilters);
   await page.locator('#study-min-seats').fill('');

   assert(await page.locator('#study-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth));
   await page.screenshot({path:`${output}/custom-${width}.png`});
   const before=await study(page).innerText();state.failSave=true;
   let release;state.saveGate=new Promise(resolve=>{release=resolve;});
   await page.locator('[data-study-room="文史-201"]').click();
   assert.equal(await page.locator('[data-study-room="文史-201"] .study-option-state').innerText(),'保存中…');
   assert(await page.locator('[data-study-room="文史-201"]').isDisabled());
   release();state.saveGate=null;await page.locator('#study-choice-error').filter({hasText:'测试保存失败'}).waitFor();
   assert(await page.locator('[data-study-room="文史-201"]').isEnabled());
   assert.equal(await study(page).innerText(),before);assert.equal(await custom(page).getAttribute('aria-pressed'),'true');
   state.failSave=false;await page.locator('[data-study-room="文史-203"]').click();await page.locator('#study-dialog').waitFor({state:'hidden'});
   await study(page).filter({hasText:'文史 203'}).waitFor();assert.match(await study(page).innerText(),/120 座/);assert(Object.values(state.choices).some(c=>c.building==='文史'&&c.room==='203'));
   const other=await context.newPage();await other.goto(base+'/my/');await study(other).filter({hasText:'文史 203'}).waitFor();await other.close();
   await page.reload();await study(page).filter({hasText:'文史 203'}).waitFor();await study(page).click();
   assert.equal(await page.locator('.study-option[aria-pressed=true] strong').innerText(),'文史 203');
   await custom(page).click();await page.locator('[data-study-building="文史"]').click();await page.locator('[data-study-floor="2"]').click();
   assert.equal(await page.locator('.study-option[aria-pressed=true] strong').innerText(),'文史 203');
   const writes=state.writes;await page.locator('[data-study-room="文史-203"]').click();await page.locator('#study-dialog').waitFor({state:'hidden'});assert.equal(state.writes,writes);
   // Data changes revalidate the custom choices and retain the active filter.
   await study(page).click();await custom(page).click();await page.locator('[data-study-building="文史"]').click();await page.locator('[data-study-floor="2"]').click();
   await page.locator('#study-min-seats').fill('100');await page.locator('#study-max-seats').fill('140');assert.equal(await page.locator('.study-option strong').innerText(),'文史 203');
   data.snapshot.queries.find(q=>q.date===dates[0]&&q.building==='文史').rows.find(r=>r.room==='203').cap=80;
   data.snapshot.fetched_at='2026-11-05T12:00:30+08:00';await refresh(page);
   await page.locator('#study-results').filter({hasText:'暂无连续空闲教室'}).waitFor();assert.equal(await page.locator('#study-min-seats').inputValue(),'100');assert.match(await study(page).innerText(),/80 座/);
   await page.locator('#study-min-seats').fill('');await page.locator('#study-max-seats').fill('');
   data.snapshot.queries.find(q=>q.date===dates[0]&&q.building==='文史').rows.filter(r=>r.room.startsWith('2')).forEach(r=>r.c5='占用');
   data.snapshot.fetched_at='2026-11-05T12:01:00+08:00';await refresh(page);
   await page.locator('#study-results').filter({hasText:'暂无连续空闲教室'}).waitFor();
   assert.equal(await page.locator('[data-study-floor="2"]').getAttribute('aria-pressed'),'true');assert.doesNotMatch(await study(page).innerText(),/文史 203/);
   data.snapshot.queries=data.snapshot.queries.filter(q=>!(q.date===dates[0]&&q.building==='一教'));
   data.snapshot.fetched_at='2026-11-05T12:02:00+08:00';await refresh(page);
   await page.locator('#study-results').filter({hasText:'这一天暂无完整教室数据'}).waitFor();assert.equal(await page.locator('.study-option').count(),0);
   await context.close();
  }
  assert.deepEqual(errors,[]);
  const result={url:base,all_apis_mocked:true,real_accounts_accessed:false,layouts,custom_building_and_optional_floor:true,capacity_display_and_range_filter:true,capacity_refresh_revalidation:true,search_beyond_initial_three:true,no_result_feedback:true,saved_choice_and_account_sync:true,failed_save_preserved:true,refresh_revalidates:true,missing_data_suppresses_choices:true};
  fs.writeFileSync(output+'/result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
