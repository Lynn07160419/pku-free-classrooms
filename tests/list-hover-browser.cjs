// Local preview only. All rooms and availability in this test are synthetic.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8794';
assert(['127.0.0.1','localhost'].includes(new URL(base).hostname));
const {periods}=require('./fixtures/2026-09-28_100728/snapshot.json');
const {slots}=require('../config/reservation_rooms.json');
const date='2026-12-16',fetched_at=date+'T08:00:00+08:00';
const extendedDate='2026-12-17';
const config={buildings:{一教:{open:'07:00',close:'22:30'}},overrides:[
  {buildings:['一教'],start_date:extendedDate,end_date:extendedDate,hours:{open:'07:00',close:'23:00'}}
]};
const rows=Array.from({length:12},(_,index)=>({
  room:String(101+index),cap:40,...Object.fromEntries(periods.map(p=>['c'+p.period,''])),c5:'占用',c6:'占用'
}));
const booking={building:'二教',room:'521',cap:12,floor:5,minimum_people:3,days:[{date,states:'RRRRFFRRFRRRU'}]};
const snapshot={periods,fetched_at,queries:[date,extendedDate].map(day=>({date:day,building:'一教',rows})),reservations:{slots,rooms:[booking],rules:[],fetched_at}};
const collector={mode:'mobile',status:'ready',fetched_at,reservation_fetched_at:fetched_at};
async function run(browser,width,scheme){
  const context=await browser.newContext({viewport:{width,height:900},hasTouch:true,colorScheme:scheme,timezoneId:'Asia/Shanghai'});
  await context.addInitScript(()=>localStorage.setItem('xushi-guide:done','seen'));
  const p=await context.newPage(),errors=[];
  p.setDefaultTimeout(4500);p.on('pageerror',err=>errors.push(err.message));
  await p.clock.setFixedTime(new Date(date+'T12:50:00+08:00'));
  await p.route('**/api/**',r=>{
    const json={
      '/api/access/status':{enabled:false},'/api/data':{snapshot,config,collector,sync_mode:'mobile'},
      '/api/collector/status':collector,'/api/auth/session':{user:null}
    }[new URL(r.request().url()).pathname];
    return json?r.fulfill({json}):r.abort();
  });
  await p.goto(base+'/');await p.locator('html[data-page-ready=true]').waitFor();
  const ordinary=p.locator('[data-detail="一教-101"] .ribbon'),tip=p.locator('.ribbon-label');
  const absent=async()=>assert.equal(await tip.count(),0);
  await absent();
  async function inspect(track,at,expected,dy=0,duration=930){
    const box=await track.boundingBox();
    await p.mouse.move(box.x+box.width*(at-420)/duration,box.y+box.height/2+dy);
    assert.equal(await tip.textContent(),expected);
    const label=await tip.boundingBox();
    assert(label.x>=box.x-1 && label.x+label.width<=box.x+box.width+1 && label.y+label.height<=box.y,JSON.stringify({label,box,after:await track.boundingBox()}));
    assert.deepEqual(await track.boundingBox(),box);
    assert.equal(await tip.count(),1);
  }
  if(width<760){
    assert(await ordinary.isHidden());await p.locator('.open-room').first().tap();
    await p.locator('.room-details[open]').waitFor();await absent();
  }else{
    await inspect(ordinary,425,'空闲 07:00–13:00',-13);
    const left=await tip.boundingBox();
    await inspect(ordinary,770,'空闲 07:00–13:00');
    assert.equal((await tip.boundingBox()).x,left.x);
    await inspect(ordinary,835,'占用 13:00–14:50');
    await inspect(ordinary,1340,'空闲 14:50–22:30');
    await p.mouse.move(5,5);await absent();
    await p.locator('.room-toggle').click();
    const booked=p.locator('[data-detail="二教-521"] .ribbon');
    await booked.evaluate(el=>el.scrollIntoView({block:'center'}));
    await inspect(booked,825,'可预约 13:00–14:50');
    await inspect(booked,900,'不可预约 14:50–15:10');
    await inspect(booked,945,'已预约 15:10–17:00');
    await inspect(booked,1045,'可预约 17:10–18:00');
    await p.keyboard.press('Escape');await absent();
    await booked.click();await p.locator('.reservation-dialog[open]').waitFor();
    await absent();await p.keyboard.press('Escape');
    await p.locator('#range-mode').click();await ordinary.waitFor();
    // Wait until the page transition stops translating the entire list.
    await p.waitForFunction(()=>document.getAnimations().every(a=>a.playState!=='running'||a.effect.getTiming().iterations===Infinity));
    await inspect(ordinary,770,'空闲 07:00–13:00');
    const close=p.locator('.mini-scale span:last-child');
    assert.equal(await close.textContent(),'22:30');
    await p.locator('#date').selectOption(extendedDate);
    assert.equal(await close.textContent(),'23:00');
    await inspect(ordinary,1365,'空闲 14:50–23:00',0,960);
    await p.locator('#start').evaluate(el=>{el.value='22:45';el.dispatchEvent(new Event('change',{bubbles:true}));});
    assert.equal(await p.locator('#end').inputValue(),'23:00');
    assert.equal(await p.locator('#building-count').getAttribute('data-available'),String(rows.length));
    await p.locator('[data-result-view=timeline]').click();
    await p.locator('.room-board').waitFor();await absent();
    assert.equal(await p.locator('.ruler-tick').last().getAttribute('data-time'),'1380');
    await p.locator('#date').selectOption(date);
    assert.match(await p.locator('#end-required').textContent(),/教学楼开放到 22:30/);
    await p.locator('#room-kind').selectOption('reservation');
    assert.match(await p.locator('#end-required').textContent(),/可预约时段到 22:30/);
    await p.locator('#room-kind').selectOption('all');
    await p.locator('#date').selectOption(extendedDate);
    assert.equal(await p.locator('#end-required').textContent(),'');
    assert.equal(await p.locator('#end').inputValue(),'23:00');
  }
  assert.deepEqual(errors,[]);
  await context.close();console.log(width,scheme,'OK');
}
(async()=>{
  const browser=await (process.env.PKU_BROWSER_CHANNEL==='webkit'?webkit.launch():chromium.launch({channel:'chrome'}));
  try{for(const [w,s] of [[1440,'light'],[1120,'dark'],[390,'light']])await run(browser,w,s);}
  finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
