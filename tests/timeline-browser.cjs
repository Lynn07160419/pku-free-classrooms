// Mock public data only; can also verify deployed static assets without writes.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8794';
const output=process.env.PKU_TIMELINE_QA_DIR||'.runtime/time-ruler/qa';
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),research:[],sync_mode:'mobile'};
fixture.collector={mode:'mobile',status:'ready',fetched_at:fixture.snapshot.fetched_at};
const minute=s=>Number(s.slice(0,2))*60+Number(s.slice(3));

async function geometry(page) {
 const result=await page.evaluate(()=>{
  const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
  const axis=document.querySelector('.ruler-axis');
  return {width:innerWidth,pageWidth:document.documentElement.scrollWidth,axis:rect(axis),
   viewport:rect(axis.parentElement),fontSize:parseFloat(getComputedStyle(document.documentElement).fontSize),
   gutter:parseFloat(getComputedStyle(document.querySelector('#results')).getPropertyValue('--timeline-gutter')),
   labels:[...document.querySelectorAll('.ruler-label')].map(rect),
   ticks:[...document.querySelectorAll('.ruler-tick')].map(rect),
   bars:[...document.querySelectorAll('.timeline')].map(rect)};
 });
 assert(result.pageWidth<=result.width,'Page must not overflow horizontally');
 if(result.width>=1280&&result.fontSize===16)assert(result.axis.width+2*result.gutter<=result.viewport.width+1,'The full day must fit on desktop');
 for(const bar of result.bars){assert(Math.abs(bar.x-result.axis.x)<1);assert(Math.abs(bar.width-result.axis.width)<1);}
 for(const [i,label] of result.labels.entries()) {
  assert(label.x>=result.axis.x-result.gutter-1&&label.right<=result.axis.right+result.gutter+1,'Label must stay inside the ruler');
  assert(label.height>label.width*2,'Timestamps must read vertically');
  assert(Math.abs(label.bottom-result.labels[0].bottom)<1,'Timestamps must share one baseline');
  assert(Math.abs(label.x+label.width/2-result.ticks[i].x)<1,'Each timestamp must align with its own tick');
  for(const other of result.labels.slice(0,i))assert(label.right<=other.x||other.right<=label.x||label.bottom<=other.y||other.bottom<=label.y,'Timestamp labels must not overlap');
 }
}

(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 fs.mkdirSync(output,{recursive:true});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{const RealDate=Date;globalThis.Date=class extends RealDate {constructor(...args){super(...(args.length?args:['2026-09-28T10:15:00+08:00']));}static now(){return new RealDate('2026-09-28T10:15:00+08:00').getTime();}};});
  await page.route('**/api/data',r=>r.fulfill({json:fixture}));
  await page.route('**/api/collector/status',r=>r.fulfill({json:fixture.collector}));
  await page.goto(base+'/');await page.locator('.ruler-axis[data-layout]').waitFor();
  assert.equal(await page.locator('.time-ruler').count(),1);
  assert.equal(await page.locator('#sources,#source-content,#floor-note,a[href="#sources"]').count(),0);
  assert.equal(await page.locator('.room .axis,.room-chart [title]').count(),0);
  assert.match(await page.locator('.timeline').first().getAttribute('aria-label'),/\d{2}:\d{2}–\d{2}:\d{2} (可自习|课表占用|未开放|未确认)/);
  const expected=[...new Set([...fixture.snapshot.periods.flatMap(p=>[minute(p.start),minute(p.end)]),420,450,1320,1350])].sort((a,b)=>a-b);
  assert.deepEqual(await page.locator('.ruler-tick').evaluateAll(ts=>ts.map(t=>Number(t.dataset.time))),expected);
  for(const [start,end] of await page.locator('.segment').evaluateAll(ss=>ss.map(s=>[Number(s.dataset.start),Number(s.dataset.end)])))assert(expected.includes(start)&&expected.includes(end));
  for(const width of [1440,1280,800,761,760,393,320]) {
   await page.setViewportSize({width,height:900});
   await page.waitForFunction(()=>{const a=document.querySelector('.ruler-axis');return Math.abs(JSON.parse(a.dataset.layout)[0]-a.parentElement.getBoundingClientRect().width)<.1;});
   await geometry(page);
   const row=await page.locator('.room').first().boundingBox(),chart=await page.locator('.room-chart').first().boundingBox();
   assert(Math.abs(row.width-chart.width)<1,'Each time bar must use the full room row width');
   assert(row.height<=76,'Room rows must stay compact');
   await page.evaluate(()=>window.scrollTo(0,document.querySelector('.time-ruler').getBoundingClientRect().top+scrollY+10));
   const ruler=await page.locator('.time-ruler').boundingBox();assert(Math.abs(ruler.y)<1,'Shared ruler must stick to viewport top');
   if([1440,393,320].includes(width))await page.screenshot({path:`${output}/ruler-${width}.png`});
   await page.locator('.ruler-scroll').evaluate(el=>el.scrollLeft=el.scrollWidth);
   await page.waitForFunction(()=>{const left=document.querySelector('.ruler-scroll').scrollLeft;return [...document.querySelectorAll('.room-chart')].every(el=>Math.abs(el.scrollLeft-left)<1);});
   await geometry(page);
   await page.locator('.room-chart').first().evaluate(el=>el.scrollLeft=0);
   await page.waitForFunction(()=>document.querySelector('.ruler-scroll').scrollLeft<1);await geometry(page);
  }
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('.building').nth(1).scrollIntoViewIfNeeded();await geometry(page);
  assert(Math.abs((await page.locator('.time-ruler').boundingBox()).y)<1);
  await page.locator('[data-building="二教"]').click();await geometry(page);assert.equal(await page.locator('.time-ruler').count(),1);
  await page.locator('[data-choose="二教"]').click();await geometry(page);
  const ticks=await page.locator('.ruler-tick').evaluateAll(ts=>ts.map(t=>Number(t.dataset.time)));
  assert.equal(ticks[0],450);assert.equal(ticks.at(-1),1320);
  await page.locator('[data-floor="1"]').click();await geometry(page);
  await page.locator('#date').selectOption('2026-09-29');await geometry(page);
  await page.locator('#range-mode').click();await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');await page.locator('.primary').click();await geometry(page);
  await page.locator('#refresh').click();await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已刷新');await geometry(page);
  assert.equal(await page.locator('[data-floor="1"]').getAttribute('aria-pressed'),'true');
  // Empty filters and invalid queries remove the ruler with their results.
  await page.locator('#start').fill('23:00');await page.locator('#end').fill('23:30');await page.locator('.primary').click();await page.locator('#only-free').check();
  assert.equal(await page.locator('.time-ruler').count(),0);
  await page.locator('#only-free').uncheck();await geometry(page);
  await page.locator('#end').fill('22:00');await page.locator('.primary').click();assert.equal(await page.locator('.time-ruler').count(),0);
  await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');await page.locator('.primary').click();await geometry(page);
  await page.setViewportSize({width:393,height:852});await page.addStyleTag({content:':root{font-size:200%}'});
  await page.waitForFunction(()=>{const a=document.querySelector('.ruler-axis');return JSON.parse(a.dataset.layout)[1][1]>20;});await geometry(page);
  assert.deepEqual(errors,[]);
  const result={url:base,public_apis_mocked:true,all_boundaries:true,shared_sticky_ruler:true,vertical_timestamps:true,one_baseline:true,full_day_fits_desktop:true,compact_full_width_rows:true,source_and_floor_notes_removed:true,synchronized_horizontal_scroll:true,aligned_bars:true,no_repeated_labels:true,phone_320_and_393:true,text_zoom:true,filter_expand_dates_refresh:true};
  fs.writeFileSync(output+'/result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
