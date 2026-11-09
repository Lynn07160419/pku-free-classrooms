// Mock public APIs only. Safe against deployed static assets without account access.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8794';
const output=process.env.PKU_TIMELINE_QA_DIR||'.runtime/vertical-classrooms/qa';
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),sync_mode:'mobile'};
fixture.collector={mode:'mobile',status:'ready',fetched_at:fixture.snapshot.fetched_at};
const minute=s=>Number(s.slice(0,2))*60+Number(s.slice(3));
async function geometry(page){
 const result=await page.evaluate(()=>{
  const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
  return {width:innerWidth,pageWidth:document.documentElement.scrollWidth,boards:[...document.querySelectorAll('.room-board')].map(board=>{
   const axis=board.querySelector('.ruler-axis');
   return {grid:[...board.querySelectorAll('.time-grid-line')].map(line=>({time:Number(line.dataset.time),rect:rect(line)})),axis:rect(axis),labels:[...axis.querySelectorAll('.ruler-label')].map(rect),ticks:[...axis.querySelectorAll('.ruler-tick')].map(t=>({time:Number(t.dataset.time),y:rect(t).y})),rooms:[...board.querySelectorAll('.timeline')].map(chart=>({rect:rect(chart),segments:[...chart.querySelectorAll('.segment')].map(s=>({rect:rect(s),text:s.textContent,color:getComputedStyle(s).backgroundColor,backgroundImage:getComputedStyle(s).backgroundImage,start:Number(s.dataset.start),end:Number(s.dataset.end)}))}))};
  })};
 });
 assert(result.pageWidth<=result.width,'Only individual room boards may scroll horizontally');
 for(const board of result.boards){
  const y=new Map(board.ticks.map(t=>[t.time,t.y]));
  assert.equal(board.grid.length,board.ticks.length);for(const line of board.grid){assert(Math.abs(line.rect.y-y.get(line.time))<1,'Grid rows align with the time axis');assert(line.rect.width>0);}
  for(const [i,label] of board.labels.entries()){
   assert(label.width>label.height*2,'Times must be ordinary horizontal text');
   assert(Math.abs(label.y+label.height/2-board.ticks[i].y)<1);
   if(i)assert(label.y>=board.labels[i-1].bottom+3,'Adjacent boundary labels must not overlap');
  }
  for(const room of board.rooms){
   assert(Math.abs(room.rect.y-board.axis.y)<1);assert(Math.abs(room.rect.height-board.axis.height)<1);
   for(const segment of room.segments){assert.equal(segment.text,'');assert.equal(segment.rect.width,14);assert(['rgb(104, 180, 147)','rgb(187, 100, 116)'].includes(segment.color));assert.equal(segment.backgroundImage,'none');assert(Math.abs(segment.rect.y-y.get(segment.start))<1);assert(Math.abs(segment.rect.bottom-y.get(segment.end))<1);}
  }
 }
}
async function crosshair(page,width){
 await page.setViewportSize({width,height:760});
 const board=page.locator('.room-board');await board.scrollIntoViewIfNeeded();
 await board.evaluate(el=>{el.scrollTop=0;el.scrollLeft=0;});
 const point=await board.evaluate(el=>{
  const chart=el.querySelectorAll('.timeline')[2].getBoundingClientRect();
  const a=el.querySelector('[data-time="480"]').getBoundingClientRect(),b=el.querySelector('[data-time="530"]').getBoundingClientRect();
  return {x:chart.x+chart.width/2,y:(a.y+b.y)/2};
 });
 await page.mouse.move(point.x,point.y);await page.locator('.has-crosshair').waitFor();
 assert.deepEqual(await page.locator('.crosshair-time').evaluateAll(es=>es.map(e=>Number(e.dataset.time))),[480,530]);
 assert.equal(await page.locator('.crosshair-room').count(),1);
 async function aligned(){
  const found=await board.evaluate((el,p)=>{
   const room=document.elementFromPoint(p.x,p.y)?.closest('.room'),ticks=[...el.querySelectorAll('.crosshair-time')];
   const axis=el.querySelector('.ruler-axis'),grid=el.querySelector('.time-grid');
   const a=getComputedStyle(axis,'::before'),g=getComputedStyle(grid,'::after');
   return {correctRoom:room?.classList.contains('crosshair-room'),timeInside:ticks.length===2&&p.y>=ticks[0].getBoundingClientRect().y&&p.y<ticks[1].getBoundingClientRect().y,
    overlaysAlign:a.top===g.top&&a.height===g.height,clickThrough:a.pointerEvents==='none'&&g.pointerEvents==='none'};
  },point);
  assert.deepEqual(found,{correctRoom:true,timeInside:true,overlaysAlign:true,clickThrough:true});
 }
 await aligned();
 await page.screenshot({path:`${output}/crosshair-${width}.png`});
 await board.evaluate(el=>{el.scrollTop=48;});
 await page.waitForFunction(()=>document.querySelector('.crosshair-time')?.dataset.time!=='480');await aligned();
 if(width<760){
  const room=await page.locator('.crosshair-room .room-name').innerText();
  await board.evaluate(el=>{el.scrollLeft=132;});
  await page.waitForFunction(name=>document.querySelector('.crosshair-room .room-name')?.textContent!==name,room);await aligned();
 }
 const header=await board.locator('.room-meta').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().toJSON()).find(r=>r.x>80&&r.right<innerWidth));
 await page.mouse.move(header.x+header.width/2,header.y+header.height/2);
 await page.locator('.has-crosshair').waitFor({state:'detached'});
 await page.mouse.move(point.x,point.y);await page.locator('.has-crosshair').waitFor();
 await board.dispatchEvent('pointermove',{pointerType:'touch',clientX:point.x,clientY:point.y});
 assert.equal(await page.locator('.has-crosshair').count(),0);
 await page.mouse.move(point.x+1,point.y);await page.locator('.has-crosshair').waitFor();
 await page.mouse.move(1,1);await page.locator('.has-crosshair').waitFor({state:'detached'});
 assert.equal(await page.locator('.crosshair-time,.crosshair-room').count(),0);
}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});fs.mkdirSync(output,{recursive:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-09-28T10:15:00+08:00']));}static now(){return new D('2026-09-28T10:15:00+08:00').getTime();}};});
  await page.route('**/api/data',r=>r.fulfill({json:fixture}));await page.route('**/api/collector/status',r=>r.fulfill({json:fixture.collector}));
  await page.goto(base+'/');await page.locator('.room-board').first().waitFor();
  assert.equal(await page.locator('.room-board').count(),1);assert.equal(await page.locator('.time-ruler').count(),1);
  assert.equal(await page.locator('#sources,#source-content,#floor-note').count(),0);
  assert.equal(await page.locator('#building-choices button').count(),10);assert.equal(await page.locator('[data-choose=""]').count(),0);
  const roomNames=await page.locator('.room-name').allTextContents();assert.deepEqual(roomNames,[...roomNames].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true})));
  assert.match(await page.locator('.timeline').first().getAttribute('aria-label'),/\d{2}:\d{2}–\d{2}:\d{2} (可自习|课表占用|未开放|未确认)/);
  const expected=[...new Set([...fixture.snapshot.periods.flatMap(p=>[minute(p.start),minute(p.end)]),420,1350])].sort((a,b)=>a-b);
  assert.deepEqual(await page.locator('.ruler-axis').first().locator('.ruler-tick').evaluateAll(ts=>ts.map(t=>Number(t.dataset.time))),expected);
  assert((await page.locator('.segment').allTextContents()).every(text=>text===''));
  for(const width of [1440,393])await crosshair(page,width);
  for(const width of [1440,1024,768,393,320]){
   await page.setViewportSize({width,height:900});await geometry(page);
   if(width>=1024){const centers=await page.locator('#building-summary,#floor-picker,.only-free,#timeline-legend,#building-count').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return r.y+r.height/2;}));assert(Math.max(...centers)-Math.min(...centers)<2,'Building, floors, availability and legend share a row');}

   const board=page.locator('.room-board').first();await board.scrollIntoViewIfNeeded();
   await board.evaluate(el=>{el.scrollTop=240;el.scrollLeft=250;});
   const frame=await board.boundingBox(),header=await board.locator('.room-meta').first().boundingBox(),axis=await board.locator('.time-ruler').boundingBox();
   assert(Math.abs(header.y-frame.y-1)<2,'Room headings stay visible while scrolling time');
   assert(Math.abs(axis.x-frame.x)<2,'The time column stays visible while scrolling rooms');
   await geometry(page);
   if([1440,393,320].includes(width))await page.screenshot({path:`${output}/vertical-${width}.png`});
  }
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('[data-choose="二教"]').click();await geometry(page);
  assert(await page.locator('[data-timetable-building="二教"] .room').count()>6);
  await page.locator('[data-choose="二教"]').click();await geometry(page);
  const ticks=await page.locator('.ruler-tick').evaluateAll(ts=>ts.map(t=>Number(t.dataset.time)));assert.equal(ticks[0],450);assert.equal(ticks.at(-1),1320);
  await page.locator('[data-floor="1"]').click();await page.locator('#date').selectOption('2026-09-29');await geometry(page);
  await page.locator('#range-mode').click();await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');await page.locator('.primary').click();await geometry(page);
  assert(await page.locator('.query-range').first().isVisible());
  const controls=await page.locator('.building-picker').evaluate(e=>[e.querySelector('#building-choices'),e.querySelector('.location-controls'),e.querySelector('#transfer-options')].map(el=>{const r=el.getBoundingClientRect();return r.y+r.height/2;}));assert(Math.max(...controls)-Math.min(...controls)<2,'Building, location and transfer controls share one row');
  await page.screenshot({path:`${output}/controls-1440.png`});
  await page.locator('#refresh').click();await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已刷新');await geometry(page);
  assert.equal(await page.locator('[data-floor="1"]').getAttribute('aria-pressed'),'true');
  await page.locator('#start').fill('23:00');await page.locator('#end').fill('23:30');await page.locator('.primary').click();await page.locator('#only-free').check();assert.equal(await page.locator('.room-board').count(),0);
  await page.locator('#only-free').uncheck();await geometry(page);
  await page.locator('#end').fill('22:00');await page.locator('.primary').click();assert.equal(await page.locator('.room-board').count(),0);
  await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');await page.locator('.primary').click();await geometry(page);
  await page.setViewportSize({width:393,height:852});await page.addStyleTag({content:':root{font-size:200%}'});
  await page.waitForFunction(()=>parseFloat(document.querySelector('.ruler-tick:nth-child(2)').style.top)>=32);await geometry(page);
  assert.deepEqual(errors,[]);
  const result={url:base,public_apis_mocked:true,vertical_time:true,horizontal_timestamps:true,all_boundaries:true,aligned_grid_background:true,hover_crosshair:true,hover_scroll_alignment:true,hover_cleanup_and_touch:true,compact_single_row_toolbar:true,stable_room_order:true,sticky_room_headers:true,sticky_time_column:true,aligned_room_intervals:true,no_repeated_cell_times:true,phone_320_and_393:true,text_zoom:true,single_building_all_rooms:true,two_color_textless_bars:true,filters_dates_refresh:true};
  fs.writeFileSync(output+'/result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
