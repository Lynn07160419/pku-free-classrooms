// Run against the local fixture server. All API responses use synthetic data.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8794';
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname));
const today='2026-12-16',next='2026-12-17';
const periods=require('./fixtures/2026-09-28_100728/snapshot.json').periods;
const buildings=['一教','二教','三教','四教','理教','文史','哲学','地学','国关','政管'];
const baseRow=Object.fromEntries(periods.map(p=>['c'+p.period,'']));
const snapshot={periods,fetched_at:today+'T02:10:00+08:00',queries:[today,next].flatMap(date=>[
  {date,building:'一教',rows:Array.from({length:18},(_,i)=>({...baseRow,room:String(101+i),cap:40,c1:i?'':'占用',c2:''}))},
  {date,building:'二教',rows:[{...baseRow,room:'303',cap:60}]},
  ...buildings.slice(2).map(building=>({date,building,rows:[{...baseRow,room:'205',cap:60}]}))
])};
snapshot.reservations={fetched_at:today+'T20:00:00+08:00',rules:[],slots:require('../config/reservation_rooms.json').slots,
  rooms:[{building:'四教',room:'504',floor:5,cap:18,minimum_people:3,days:[{date:today,states:'UUUUUUUUUUUFF'}]}]};
const hours={open:'07:00',close:'22:30'};
const publicData={snapshot,config:{buildings:Object.fromEntries(buildings.map(b=>[b,hours]))},sync_mode:'mobile',collector:{mode:'mobile',status:'ready',fetched_at:snapshot.fetched_at}};
const profile={user:{username:'local-demo',revision:1},csrf:'fixture',preferences:{proximity:'balanced',study_choices:{}}};
const course={id:'c0',version:1,start_date:today,original_date:today,date:today,place:'二教',building:'二教',
  start_time:'10:10',end_time:'12:00',room:'303',title:'课程示例',recurrence:{freq:'none'}};
async function checkChineseSearch(page,width){
  const search=page.locator('#room-search');
  await search.focus();
  // Chromium may finish with compositionend and no non-composing input.
  const observed=await search.evaluate(el=>{
    const current=()=>document.getElementById('room-list');
    const original=current();
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    el.value='sanjiao';
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
    const enter=el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,cancelable:true}));
    const composing=original===current()&&document.activeElement===el;
    el.value='三教';
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
    el.dispatchEvent(new CompositionEvent('compositionend',{data:'三教',bubbles:true}));
    const committed=current(),text=committed.querySelector('.open-room')?.textContent;
    // Other input methods emit a final input as well.
    el.dispatchEvent(new InputEvent('input',{bubbles:true}));
    return {enter,composing,text,once:current()===committed};
  });
  assert.deepEqual(observed,{enter:true,composing:true,text:'三教 205',once:true});
  await page.locator('[data-result-view=timeline]').click();
  assert.equal(await page.locator('.room-name').innerText(),'三教 205');
  await search.evaluate(el=>{el.value='二教';});
  await search.press('Enter');
  assert.equal(await page.locator('.room-name').innerText(),'二教 303');
  assert.equal(await search.evaluate(el=>el===document.activeElement),width>760);
  await search.fill('');
  assert(await page.locator('.room-name').count()>1);
  await page.locator('[data-result-view=list]').click();
}
async function visit(b,width){
  const context=await b.newContext({viewport:{width,height:844},timezoneId:'Asia/Shanghai',colorScheme:width===320?'dark':'light',reducedMotion:'reduce',hasTouch:width<760});
  await context.addInitScript(()=>localStorage.setItem('xushi-guide:done','seen'));
  const p=await context.newPage(),errors=[];
  p.setDefaultTimeout(5500);p.on('pageerror',e=>errors.push(e.message));
  await p.clock.setFixedTime(new Date(today+'T00:30:00+08:00'));
  await p.route('**/api/**',r=>{
    const key=new URL(r.request().url()).pathname;
    const json={'/api/access/status':{enabled:false},'/api/data':publicData,'/api/collector/status':publicData.collector,
      '/api/auth/session':profile,'/api/me/calendar':{...profile,courses:[course],events:[course]}}[key];
    if(!json||r.request().method()!=='GET'){errors.push(key);return r.abort();}
    return r.fulfill({json});
  });
  const ready=()=>p.locator('html[data-page-ready=true]').waitFor();
  const openSearch=async()=>{if(!await p.locator('#room-search').isVisible())await p.locator('#open-search').click();};
  await p.goto(base+'/');await ready();
  const setStart=time=>p.locator('#start').evaluate((el,t)=>{
    el.value=t;el.dispatchEvent(new Event('change',{bubbles:true}));
  },time);
  assert.equal(await p.locator('#start').inputValue(),'00:30');
  assert.equal(await p.locator('#suggestion').count(),0);
  // No global jump to 20:40. The room still shows the next bookable period.
  await setStart('20:00');
  await p.locator('#room-kind').selectOption('reservation');
  assert.equal(await p.locator('#building-count').innerText(),'暂无可预约的教室');
  assert.equal(await p.locator('#suggestion').count(),0);
  assert.equal(await p.locator('#start').inputValue(),'20:00');
  assert.match(await p.locator('.room-result').innerText(),/20:40–22:30/);
  await p.locator('[data-reservation="四教-504"]').click();
  assert.equal(await p.locator('.reservation-slot[data-state=F]').count(),2);
  await p.locator('[data-close-reservation]').click();
  await setStart('20:40');
  assert.equal(await p.locator('#building-count').getAttribute('data-available'),'1');
  await p.locator('#room-kind').selectOption('all');
  await setStart('07:00');
  await openSearch();await checkChineseSearch(p,width);
  await p.locator('#room-search').fill('二教 ３０３');
  assert.equal(await p.locator('.room-result').count(),1);
  await p.locator('.save-room').click();
  await p.locator('.open-room').click();
  assert.equal(await p.locator('#detail-room').innerText(),'二教 303');
  await p.locator('.detail-days button').last().click();
  assert.equal(await p.locator('.detail-days button[aria-pressed=true]').getAttribute('data-date'),next);
  assert.match(await p.locator('.detail-body').innerText(),/07:00–22:30/);
  await p.keyboard.press('Escape');
  await p.reload();await ready();await p.locator('#saved-only').click();
  assert.equal(await p.locator('.open-room').innerText(),'二教 303');
  await p.locator('.save-room').click();assert(await p.locator('#saved-only').isHidden());
  await p.locator('#range-mode').click();
  await p.locator('[data-length="180"]').click();
  assert.equal(await p.locator('#start').inputValue(),'08:00');
  assert.equal(await p.locator('#end').inputValue(),'11:00');
  await openSearch();await p.locator('#room-search').fill('一教101');
  assert.equal(await p.locator('.room-result').getAttribute('data-status'),'occupied');
  assert.equal(await p.locator('#suggestion').count(),0);
  assert.equal(await p.locator('#start').inputValue(),'08:00');
  assert.equal(await p.locator('#end').inputValue(),'11:00');
  await p.locator('[data-result-view=timeline]').click();
  assert.equal(await p.locator('.room-name').innerText(),'一教 101');
  await p.locator('#cancel-search').click();
  await p.locator('[data-result-view=list]').click();
  await p.goto(base+'/my/');await ready();
  await p.locator('#agenda-view').click();await p.locator('.agenda-course').first().click();
  const link=p.locator('#event-near');
  const url=new URL(await link.evaluate(a=>a.href));
  assert.deepEqual([...new URLSearchParams(url.hash.slice(1)).entries()],[['near','二教'],['date',today],['at','12:00']]);
  await link.click();await ready();
  assert.equal(await p.locator('#start').inputValue(),'12:00');
  assert.equal(new URL(p.url()).hash,'');
  assert.match(await p.locator('.room-result').first().innerText(),/二教 303/);
  assert.match(await p.locator('#location-status').innerText(),/二教附近/);
  await p.locator('#clear-location').click();
  await p.goto(base+'/my/');await ready();
  await p.locator('#agenda-view').click();
  await p.locator('.agenda-study').first().click();
  await p.locator('#study-near').click();await ready();
  assert.equal(await p.locator('#end').inputValue(),'10:10');
  assert.equal(await p.locator('#start').inputValue(),'07:00');
  assert.equal(new URL(p.url()).search,'?mode=range');
  await p.locator('#building-selector summary').click();
  await p.addStyleTag({content:':root{font-size:200%}'});
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  await context.close();
  console.log(width,'night, duration, search, saved rooms, details and timetable links OK');
}
(async()=>{
  const browser=await (process.env.PKU_BROWSER_CHANNEL==='webkit'?webkit.launch():chromium.launch({channel:'chrome'}));
  try{for(const w of [390,320,1440])await visit(browser,w);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
