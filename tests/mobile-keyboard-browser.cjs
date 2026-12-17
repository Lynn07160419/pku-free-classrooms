// Run against tests/personal_fixture_server.py. Simulate both keyboard
// geometries; a normal small viewport alone cannot reproduce an overlay.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
const {clickPlace}=require('./experience-controls.cjs');
const origin=process.env.PKU_SITE_URL||'http://127.0.0.1:8794';
assert(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
const date='2026-11-05';
const profile={user:{username:'fixture',revision:1},csrf:'mock',preferences:{proximity:'balanced'},features:{course_image_import:true}};
const events=[{id:'before',start_time:'10:10',end_time:'12:00',building:'一教'},
  {id:'after',start_time:'15:10',end_time:'17:00',building:'二教'}].map(c=>({...c,room:'203',date,original_date:date,title:'示例',version:1,place:c.building,recurrence:{freq:'none'}}));

async function check(browser,{width,height,visible,offset=0,resize=false,dark=false}){
  const context=await browser.newContext({viewport:{width,height},hasTouch:true,isMobile:true,locale:'zh-CN',
    timezoneId:'Asia/Shanghai',colorScheme:dark?'dark':'light',reducedMotion:'reduce'});
  await context.addInitScript(()=>{
    localStorage.setItem('xushi-guide:done','seen');
    window.resizeVisibleArea=(height,offsetTop)=>{
      Object.defineProperties(visualViewport,{height:{value:height,configurable:true},offsetTop:{value:offsetTop,configurable:true}});
      visualViewport.dispatchEvent(new Event('resize'));
      visualViewport.dispatchEvent(new Event('scroll'));
    };
  });
  const p=await context.newPage(),errors=[];
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5500);
  await p.clock.setFixedTime(new Date(date+'T09:00:00+08:00'));
  let auth=false,saves=0;
  await p.route('**/api/**',r=>{
    const key=new URL(r.request().url()).pathname;
    const json={'/api/access/status':{enabled:false},'/api/auth/session':auth?profile:{user:null,csrf:'mock'},
      '/api/me/calendar':{...profile,courses:events,events},'/api/me/courses/preview':{dates:[date]}}[key];
    if(json)return r.fulfill({json});
    if(key==='/api/me/courses'&&r.request().method()==='POST'){
      saves++;return r.fulfill({status:503,json:{error:'保存失败，请重试'}});
    }
    return r.request().method()==='GET'?r.continue():r.abort();
  });
  const click=selector=>p.locator(selector).first().click();
  const settle=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))));
  async function keyboard(h,y=0){
    if(resize)await p.setViewportSize({width,height:h});
    else await p.evaluate(([h,y])=>window.resizeVisibleArea(h,y),[h,y]);
    await settle();
  }
  async function checkVisible(...selectors){
    for(const selector of selectors){
      const result=await p.locator(selector).first().evaluate(el=>{
        const v=visualViewport,b=el.getBoundingClientRect(),x=b.left+b.width/2;
        const exposed=[b.top+3,b.top+b.height/2,b.bottom-3].every(y=>el.contains(document.elementFromPoint(x,y)));
        if(exposed&&b.height>0&&b.left>=-1&&b.right<=innerWidth+1&&b.top>=v.offsetTop-1&&b.bottom<=v.offsetTop+v.height+1)return null;
        return {top:b.top,bottom:b.bottom,exposed,visible:[v.offsetTop,v.offsetTop+v.height]};
      });
      assert.equal(result,null,selector+' '+JSON.stringify(result));
    }
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  async function open(field,...actions){
    const target=p.locator(field).first();await target.waitFor();
    await target.evaluate(el=>{el.scrollIntoView({block:'center',behavior:'instant'});el.focus({preventScroll:true});});
    await keyboard(visible,offset);
    assert(await target.evaluate(el=>document.activeElement===el),field+' lost focus');
    await checkVisible(field,...actions);
  }
  async function close(){
    await p.evaluate(()=>document.activeElement.blur());
    await keyboard(height);
    assert(!await p.locator('html[data-keyboard]').count(),'keyboard layout persisted');
  }
  await p.goto(origin+'/');await p.locator('html[data-page-ready=true]').waitFor();
  await click('#building-selector summary');await open('#min-seats','#place-done');
  await p.locator('#min-seats').fill('60');await p.locator('#max-seats').fill('20');await settle();
  await checkVisible('#max-seats','#capacity-error','#place-done');
  await p.locator('#max-seats').fill('80');await close();await click('#place-done');
  if(!await p.locator('#room-search').isVisible())await click('#open-search');
  await open('#room-search','#cancel-search');await close();
  await p.locator('#start').locator('..').locator('.web-trigger').click();
  await open('.picker-time-entry input','.picker-apply');await close();await p.keyboard.press('Escape');
  await click('footer [data-open-feedback]');
  await open('#feedback-message','#feedback-submit');
  await p.locator('#feedback-message').fill('测试输入');
  await p.locator('#feedback-contact').evaluate(el=>el.focus({preventScroll:true}));
  await settle();await checkVisible('#feedback-contact','#feedback-submit');
  if(!resize){
    await keyboard(visible+36,offset+12);await checkVisible('#feedback-contact','#feedback-submit');
  }
  await close();assert(await p.locator('.feedback-wechat').isVisible());
  assert.equal(await p.locator('#feedback-message').inputValue(),'测试输入');

  await p.goto(origin+'/my/');await open('#auth-password','#auth-submit');await close();
  await click('[data-auth=register]');await p.locator('#register-recovery-fields select').selectOption('custom');
  await open('#register-recovery-fields [name=answer]','#auth-submit');await close();
  auth=true;await p.reload();await p.locator('#timetable').waitFor();
  if(!await p.locator('#account-button').isVisible())await click('.mobile-menu > summary');
  await click('#account-button');await click('#password-settings summary');
  await open('#password-form [name=new_password]','#password-form button');await close();
  await click('#security-settings summary');await p.locator('#account-recovery-fields select').selectOption('custom');
  await open('#account-recovery-fields [name=answer]','#security-form button[type=submit]');await close();
  await click('#account-dialog .close-dialog');await click('#agenda-view');
  await click('[data-study]:not(.unavailable)');await click('[data-study-mode=custom]');
  await open('#study-max-seats');await close();await click('#study-dialog .close-dialog');
  await click('#add-course');await click('#manual-course');
  await p.locator('#weekdays input[value="3"]').check();await click('[data-period="2"]');await clickPlace(p,'[data-building="一教"]');
  await open('#course-room','#save-course');
  await p.locator('#course-room').fill('107');
  // Tap the actual coordinates. Locator.click would auto-scroll a hidden button.
  const save=async()=>{
    const box=await p.locator('#save-course').boundingBox();
    await p.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
  };
  await p.locator('#course-title').evaluate(el=>el.focus({preventScroll:true}));
  await settle();await checkVisible('#course-title','#save-course');
  await p.locator('#course-title').fill('课程草稿');await save();
  await p.locator('#course-error').filter({hasText:'保存失败'}).waitFor();await settle();
  assert.equal(saves,1);assert.equal(await p.locator('#course-title').inputValue(),'课程草稿');
  await checkVisible('#course-error','#save-course');await close();await click('#course-dialog .close-dialog');

  await click('#add-course');await click('#import-table');
  await p.locator('#course-table').setInputFiles({name:'test.csv',mimeType:'text/csv',
    buffer:Buffer.from('课程名称,星期,开始时间,结束时间,地点,教室号,周数\n社会学,周一,10:10,12:00,三教,302,1-16\n课程二,周四,10:10,12:00,三教,302,1-16')});
  await open('.import-row-fields [name=weeks]','#confirm-import');await close();
  await p.goto(origin+'/admin/');await open('#admin-login [name=password]','#admin-login button');await close();
  assert.deepEqual(errors,[]);await context.close();
  console.log(browser.browserType().name(),width,height,'->',visible,resize?'resized':'overlay','OK');
}
(async()=>{
  const browser=await (process.env.PKU_BROWSER_CHANNEL==='webkit'?webkit.launch():chromium.launch({channel:'chrome'}));
  try{
    for(const screen of [{width:390,height:844,visible:380},{width:320,height:568,visible:241,offset:31,dark:true},
      {width:375,height:812,visible:342,resize:true},{width:812,height:375,visible:145,dark:true}])await check(browser,screen);
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
