// Mocked acceptance of the mobile-first views; never writes a real account.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8873';
const out=process.env.PKU_EXPERIENCE_QA_DIR||'.runtime/mobile-experience/qa';
const fixture=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json'));
const originalDates=[...new Set(fixture.queries.map(q=>q.date))].sort();
for(const query of fixture.queries)query.date='2026-11-'+(10+originalDates.indexOf(query.date));
fixture.fetched_at='2026-11-10T16:00:00+08:00';
const publicData={snapshot:fixture,config:JSON.parse(fs.readFileSync('config/opening_hours.json')),sync_mode:'mobile',collector:{mode:'mobile',status:'ready',fetched_at:fixture.fetched_at}};
const course=(id,start,end,title)=>({id,version:1,date:'2026-11-10',original_date:'2026-11-10',start_date:'2026-11-10',title,start_time:start,end_time:end,place:'三教',building:'三教',room:'302',recurrence:{freq:'weekly',interval:1,weekdays:[1],end:'forever'}});
async function setup(browser,width){
  const context=await browser.newContext({viewport:{width,height:844},hasTouch:width<=760,geolocation:{latitude:39.9928,longitude:116.3126},permissions:['geolocation']});
  await context.addInitScript(()=>{localStorage.setItem('xushi-guide:done','seen');localStorage.setItem('quna:release:2026-11-17-capacity-mobile','seen');const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-11-10T16:00:00+08:00']));}static now(){return new D('2026-11-10T16:00:00+08:00').getTime();}};});
  const state={revision:1,events:[course('morning','08:00','09:50','大学英语'),course('evening','18:40','20:30','社会研究方法与数据分析专题讨论')],preference:'balanced',choices:{},failSave:false,saved:[],missing:false};
  const profile=()=>({user:{username:'预览',revision:state.revision},csrf:'mock',preferences:{proximity:state.preference,study_choices:state.choices}});
  await context.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let json,status=200;
    if(path==='/api/access/status')json={enabled:false};
    else if(path==='/api/auth/session')json=profile();
    else if(path==='/api/data')json=state.missing?{...publicData,snapshot:{...fixture,queries:[]}}:publicData;
    else if(path==='/api/collector/status')json=publicData.collector;
    else if(path==='/api/me/calendar')json={...profile(),events:state.events,courses:state.events};
    else if(path==='/api/me/courses/preview')json={dates:['2026-11-10']};
    else if(path==='/api/me/courses'&&method==='POST'){
      if(state.failSave){status=503;json={error:'保存失败，请重试'};}
      else {state.saved.push(route.request().postDataJSON());state.revision++;json=profile();}
    }else if(path==='/api/me/preferences'){
      const body=route.request().postDataJSON();if(body.proximity)state.preference=body.proximity;
      if(body.study_choice){const {key,building,room}=body.study_choice;state.choices[key]={building,room};}
      state.revision++;json=profile();
    }else throw Error('Unexpected request '+method+' '+path);
    await route.fulfill({status,json});
  });
  const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
  return {context,page,state,errors};
}
async function noOverflow(page){assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'The page must not scroll sideways');}
async function controlPositions(page,selectors){
  return page.evaluate(selectors=>selectors.map(selector=>{
    const box=document.querySelector(selector).getBoundingClientRect();
    return [box.x+scrollX,box.y+scrollY,box.width,box.height];
  }),selectors);
}
(async()=>{
  fs.mkdirSync(out,{recursive:true});const browser=await chromium.launch({channel:'chrome',headless:true}),metrics=[];
  try {for(const width of [390,320,768,1440]){
    const {context,page,state,errors}=await setup(browser,width);
    await page.goto(base+'/');await page.locator('[data-timetable-building="all|all"]').waitFor();await noOverflow(page);
    const visibleControls=page.locator('.query-panel button:visible,.query-panel summary:visible,.results-toolbar button:visible,.results-toolbar input:visible');
    assert.equal(await visibleControls.count(),9,'Four inputs, two views, type, availability and search');
    assert.equal(await page.locator('.site-nav a:visible').count(),3);
    assert.equal(await page.locator('#building-choices button:visible,#floor-choices button:visible').count(),0);
    if(width<=760){
      assert.equal(await page.locator('[data-result-view="list"]').getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('.room-result').first().getAttribute('data-status'),'free');
      const first=await page.locator('.room-result').first().boundingBox();metrics.push({width,first_result_top:first.y});
      const switcher=page.getByRole('navigation',{name:'站点切换'});
      assert(await switcher.isHidden(),'Secondary websites stay in the More menu');
      if(width===390){
        assert(first.y<=300,'The first classroom must appear within 300px');
        assert(first.y+first.height<=844,'The first classroom must fit on the initial screen');
      }
      assert.equal(await page.locator('.room-result').count(),6,'Only the initial six classroom rows are created');
      await page.screenshot({path:`${out}/classrooms-${width}.png`,fullPage:true});
      await page.locator('.room-toggle').click();assert((await page.locator('.room-result:visible').count())>6);
      await page.evaluate(()=>scrollTo(0,300));
      assert(await page.evaluate(()=>scrollY>0));
      assert.equal((await page.locator('body > header').boundingBox()).y,0,'The app header remains sticky');
      await page.locator('.mobile-menu > summary').click();
      assert(await switcher.isVisible());
      await page.keyboard.press('Escape');
      assert(await switcher.isHidden());
      await page.locator('.room-toggle').click();
      await page.locator('#locate').click();await page.locator('#locate-label').filter({hasText:'重新定位'}).waitFor();
      await page.locator('#building-selector summary').click();assert.equal(await page.locator('#building-choices button:visible').count(),11);
      assert.equal(await page.locator('#building-choices button small').count(),10);
      await page.getByRole('button',{name:'不限教学楼',exact:true}).click();
      assert.equal(await page.locator('#building-current').innerText(),'不限教学楼');
      assert.equal(await page.locator('#building-selector').getAttribute('open'),null);
      assert.match(await page.locator('.room-result:visible strong').first().innerText(),/^\S+ \S+$/);
      assert.equal(await page.locator('.room-result').first().getAttribute('data-status'),'free');
      await noOverflow(page);
      await page.locator('#building-selector summary').click();
      await page.locator('[data-choose="一教"]').click();
      await page.locator('#building-selector [data-floor="2"]').click();
      assert.equal(await page.locator('#floor-current').innerText(),'2层');
      assert.equal(await page.locator('#building-selector').getAttribute('open'),null);
      await page.locator('#building-selector summary').click();
      await page.locator('#building-selector [data-floor=""]').click();
      await page.locator('#only-free-control').click();
      assert(await page.locator('#only-free').isChecked());
      assert((await page.locator('.room-result').evaluateAll(es=>es.map(e=>e.dataset.status))).every(x=>x==='free'));
      await page.locator('#only-free').uncheck();
    }
    const resultControls=['.result-views','#only-free-control'];
    const resultPositions=await controlPositions(page,resultControls);
    await page.locator('[data-result-view="list"]').click();
    assert(await page.locator('#timeline-legend').isHidden());
    assert.deepEqual(await controlPositions(page,resultControls),resultPositions);
    await page.locator('[data-result-view="timeline"]').click();await page.locator('.room-board').waitFor();
    assert(await page.locator('.result-availability #timeline-legend').isVisible());
    assert.deepEqual(await controlPositions(page,resultControls),resultPositions,'The legend must not shift the view or filter controls');
    await page.reload();await page.locator('[data-timetable-building="all|all"]').waitFor();
    assert.equal(await page.locator('[data-result-view="timeline"]').getAttribute('aria-pressed'),'true');
    if(width===390){
      await page.setViewportSize({width:1440,height:844});
      await page.locator('[data-result-view="list"]').click();
      await page.setViewportSize({width,height:844});
      await page.locator('.room-board').waitFor();
      assert.equal(await page.locator('[data-result-view="timeline"]').getAttribute('aria-pressed'),'true','Desktop view choices do not replace the mobile preference');
    }
    await page.locator('[data-result-view="list"]').click();
    await page.locator('#range-mode').click();await page.locator('#start').fill('14:00');await page.locator('#end').fill('15:00');
    await page.locator('.room-result').first().waitFor();assert.equal(await page.locator('#query-form button[type="submit"]').count(),0);
    await page.locator('[data-result-view="timeline"]').click();
    assert.equal(await page.locator('#start').inputValue(),'14:00');assert.equal(await page.locator('#end').inputValue(),'15:00');
    await page.locator('[data-result-view="list"]').click();
    await page.locator('#start').fill('23:00');await page.locator('#end').fill('23:30');
    assert.equal(await page.locator('#only-free').getAttribute('aria-label'),'只看全程可用');
    await page.locator('#only-free').check();assert.match(await page.locator('#results').innerText(),/没有符合条件的教室/);
    await page.locator('#only-free').uncheck();
    await page.locator('#now-mode').click();
    if(width===390){
      await page.locator('.mobile-menu > summary').click();
      await page.locator('.account-link').click();await page.locator('#account-dialog').waitFor({state:'visible'});
      assert.equal(await page.locator('#account-title').innerText(),'预览');await page.locator('#account-dialog .close-dialog').click();
      await page.getByRole('link',{name:'安排一段时间',exact:true}).click();
      await page.locator('#range-mode[aria-current="page"]').waitFor();
      assert.equal(new URL(page.url()).searchParams.get('mode'),'range');
      assert(await page.locator('#end-label').isVisible());
    }
    await page.goto(base+'/my/');await page.locator('#add-course').waitFor();
    if(width>760)await page.locator('#agenda-view').click();
    await page.locator('.agenda-study').first().waitFor();await noOverflow(page);
    assert.equal(await page.locator('.agenda-ended').getAttribute('open'),null);
    assert.equal(await page.locator('.agenda-course:visible').count(),1);
    assert((await page.locator('.agenda-study:visible').first().boundingBox()).height<150);
    await page.screenshot({path:`${out}/agenda-${width}.png`,fullPage:true});
    await page.locator('.agenda-ended summary').click();assert.equal(await page.locator('.agenda-course:visible').count(),2);
    await page.locator('.agenda-ended summary').click();
    await page.locator('.agenda-study:visible').first().click();await page.locator('#study-dialog').waitFor();
    await page.locator('#proximity').selectOption('previous');await page.waitForFunction(()=>!document.querySelector('#proximity').disabled);
    assert.equal(state.preference,'previous');await page.locator('#study-dialog .close-dialog').click();
    const calendarControls=['.view-controls','#today','#add-course'];
    const calendarPositions=await controlPositions(page,calendarControls);
    await page.locator('#week-view').click();assert.equal(await page.locator('.day-column').count(),7);await noOverflow(page);
    assert(await page.locator('#schedule-legend').isVisible());
    assert.deepEqual(await controlPositions(page,calendarControls),calendarPositions,'Switching to week view must not move toolbar buttons');
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const density=await page.evaluate(()=>{
      const scroll=document.querySelector('#schedule-scroll'),column=document.querySelector('.day-column[data-day="2026-11-10"]'),axis=document.querySelector('.time-axis');
      const course=column.querySelector('.course-item'),time=course.querySelector('time'),range=document.createRange();range.selectNodeContents(time);
      const fullLines=[...document.querySelectorAll('.schedule-event time,.schedule-event strong,.schedule-event small')].filter(el=>el.getClientRects().length).every(el=>{const box=el.getBoundingClientRect(),event=el.closest('.schedule-event').getBoundingClientRect();return box.top>=event.top-1&&box.bottom<=event.bottom+1;});
      return {column:column.getBoundingClientRect().width,hour:parseFloat(getComputedStyle(document.querySelector('#calendar')).getPropertyValue('--schedule-hour-height'))*16,timeFont:getComputedStyle(time).fontSize,timeFits:range.getBoundingClientRect().width<=time.getBoundingClientRect().width+.1,fullLines,selectedVisible:column.getBoundingClientRect().left>=axis.getBoundingClientRect().right-1&&column.getBoundingClientRect().right<=scroll.getBoundingClientRect().right+1,oneScroll:scroll.scrollHeight<=scroll.clientHeight+1};
    });
    if(width<=760){assert(density.column<=88.1);assert.equal(density.hour,36);assert.equal(density.timeFont,'13px');assert(density.timeFits);assert(density.fullLines,'Short slots must not crop half a line');assert(density.selectedVisible);}
    else assert.equal(density.hour,48);
    assert(density.oneScroll,'The timetable shares the page vertical scroll');metrics.push({width,week:density});
    await page.screenshot({path:`${out}/week-${width}.png`});
    assert.equal(await page.locator('#day-view').count(),0);
    await page.locator('#agenda-view').click();
    assert.deepEqual(await controlPositions(page,calendarControls),calendarPositions,'Switching back to agenda must keep toolbar buttons in place');
    await page.locator('#add-course').click();
    assert.equal(await page.locator('#frequency').inputValue(),'weekly');assert.equal(await page.locator('#interval').inputValue(),'1');assert.equal(await page.locator('#repeat-end').inputValue(),'forever');
    assert.equal(await page.locator('#recurrence-details').getAttribute('open'),null);
    await page.screenshot({path:`${out}/course-${width}.png`,fullPage:true});
    await page.locator('[data-choice-for="start-status"] [data-value="started"]').click();
    await page.locator('#weekdays input[value="1"]').check();await page.locator('[data-period="0"]').click();
    await page.locator('#weekdays input[value="3"]').check();assert.match(await page.locator('#recurrence-description').innerText(),/2 次/);
    await page.locator('#weekdays input[value="3"]').uncheck();
    await page.locator('#course-place-selector summary').click();await page.locator('[data-building="邱德拔"]').click();
    assert.equal(await page.locator('#course-room').getAttribute('required'),null);
    await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);
    state.failSave=true;await page.locator('#save-course').click();await page.locator('#course-error').filter({hasText:'保存失败'}).waitFor();
    state.failSave=false;await page.locator('#save-course').click();await page.locator('#course-dialog').waitFor({state:'hidden'});
    assert.equal(state.saved.length,1);assert.equal(state.saved[0].recurrence.freq,'weekly');assert.equal(state.saved[0].recurrence.interval,1);assert.equal(state.saved[0].room,'');
    assert.equal(state.saved[0].start_time,'08:00');assert.equal(state.saved[0].end_time,'08:50');
    state.missing=true;await page.locator('#refresh-classrooms').click();await page.locator('#calendar-data-status').filter({hasText:'当天暂无教室数据'}).waitFor();
    assert.equal(await page.locator('.agenda-study').count(),0);
    if(width<=760){
      await page.locator('#add-course').click();
      await page.setViewportSize({width,height:480});
      await page.locator('#course-title').fill('软键盘打开时仍可继续填写');
      await page.waitForFunction(()=>!document.querySelector('#course-dialog').getAnimations().length);
      const keyboard=await page.locator('#course-dialog').evaluate(el=>{const actions=el.querySelector('.form-actions').getBoundingClientRect(),body=el.querySelector('.course-form-body');return {footerVisible:actions.bottom<=innerHeight+1,oneScroll:body.scrollHeight>body.clientHeight&&el.scrollHeight<=el.clientHeight+1,backgroundLocked:getComputedStyle(document.body).overflow==='hidden'};});
      assert.deepEqual(keyboard,{footerVisible:true,oneScroll:true,backgroundLocked:true});
      await page.locator('#course-dialog .close-dialog').first().click();await page.setViewportSize({width,height:844});
      await page.addStyleTag({content:':root {font-size:200%}'});await noOverflow(page);
      await page.locator('#add-course').click();await noOverflow(page);
      await page.screenshot({path:`${out}/course-enlarged-${width}.png`});await page.locator('#course-dialog .close-dialog').first().click();
    }
    assert.deepEqual(errors,[]);await context.close();
  }
  fs.writeFileSync(out+'/metrics.json',JSON.stringify(metrics,null,2));console.log(JSON.stringify({passed:true,metrics}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
