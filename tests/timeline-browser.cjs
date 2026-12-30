// Mock public APIs only. Safe against deployed static assets without account access.
const {returningPage}=require('./returning-visitor.cjs');
const {selectQueryBuilding:building,selectQueryFloor:floor}=require('./experience-controls.cjs');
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
   return {axis:rect(axis),labels:[...axis.querySelectorAll('.ruler-label')].filter(e=>getComputedStyle(e).visibility==='visible').map(e=>({...rect(e),time:Number(e.parentElement.dataset.time)})),ticks:[...axis.querySelectorAll('.ruler-tick')].map(t=>({time:Number(t.dataset.time),x:rect(t).x})),rooms:[...board.querySelectorAll('.room:not([hidden]) .timeline')].map(chart=>({rect:rect(chart),segments:[...chart.querySelectorAll('.segment')].map(s=>({rect:rect(s),text:s.textContent,color:getComputedStyle(s).backgroundColor,backgroundImage:getComputedStyle(s).backgroundImage,start:Number(s.dataset.start),end:Number(s.dataset.end)}))}))};
  })};
 });
 assert(result.pageWidth<=result.width,'Only individual room boards may scroll horizontally');
 for(const board of result.boards){
  const x=new Map(board.ticks.map(t=>[t.time,t.x]));
  for(const [i,label] of board.labels.entries()){
   assert(label.width>label.height*2,'Times must be ordinary horizontal text');
   assert(Math.abs(label.x+label.width/2-x.get(label.time))<1);
   if(i)assert(label.x>=board.labels[i-1].right+3,'Adjacent boundary labels must not overlap');
  }
  for(const room of board.rooms){
   assert(Math.abs(room.rect.x-board.axis.x)<1);assert(Math.abs(room.rect.width-board.axis.width)<1);
   for(const segment of room.segments){assert.equal(segment.text,'');assert.equal(segment.rect.height,13);assert(['rgb(77, 157, 134)','rgb(217, 145, 153)'].includes(segment.color));assert.equal(segment.backgroundImage,'none');assert(Math.abs(segment.rect.x-x.get(segment.start))<1);assert(Math.abs(segment.rect.right-x.get(segment.end))<1);}
  }
 }
}
async function disclosure(page,width){
 await page.setViewportSize({width,height:900});
 const board=page.locator('.room-board'),toggle=page.locator('.room-toggle'),limit=width<=760?6:8;
 const total=Number(await page.locator('#building-count').getAttribute('data-total'));assert(total>limit);
 await page.waitForFunction(limit=>document.querySelectorAll('.room').length===limit,limit);
 assert.equal(await toggle.getAttribute('aria-expanded'),'false');
 assert.equal(await board.locator('.room:visible').count(),limit);
 assert.equal(await board.getByRole('img').count(),limit,'Collapsed rooms are excluded from accessibility navigation');
 async function singleScroll(){
  assert(await page.evaluate(()=>[...document.querySelectorAll('.room-board,.room-scroll,.ruler-scroll')].every(el=>{
   el.scrollTop=100;return el.scrollTop===0&&el.scrollHeight<=el.clientHeight+1;
  })),'No inner vertical scroll range, including after expansion');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 await singleScroll();await toggle.focus();
 const firstRow=await board.locator('.room').first().elementHandle(),scroller=page.locator('.room-scroll');
 const initialLeft=await scroller.evaluate(el=>el.scrollLeft);
 const before=await page.evaluate(()=>scrollY);await toggle.press('Enter');
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await toggle.getAttribute('aria-expanded'),'true');
 assert.equal(await board.locator('.room:visible').count(),total);await singleScroll();
 assert(await firstRow.evaluate(row=>row.isConnected),'Expanding appends rows without rebuilding the board');
 assert.equal(await scroller.evaluate(el=>el.scrollLeft),initialLeft);
 assert(Math.abs(await page.evaluate(()=>scrollY)-before)<2,'Expanding does not jump to the end of the full list');
 await board.evaluate(el=>el.scrollIntoView({block:'start'}));
 const top=await page.evaluate(()=>scrollY);await page.mouse.move(width-50,200);await page.mouse.wheel(0,160);
 await page.waitForFunction(y=>scrollY>y,top);await singleScroll();
 const navOffset=width<=760?(await page.locator('body > header').boundingBox()).height:0;
 assert(Math.abs((await page.locator('.ruler-scroll').boundingBox()).y-navOffset)<2);
 if(await scroller.evaluate(el=>el.scrollWidth-el.clientWidth>=96)){
  await scroller.evaluate(el=>{el.scrollLeft=48;});
  await page.waitForFunction(()=>document.querySelector('.ruler-scroll').scrollLeft===48);
  await page.locator('.ruler-scroll').evaluate(el=>{el.scrollLeft=96;});
  await page.waitForFunction(()=>document.querySelector('.room-scroll').scrollLeft===96);
 }
 await page.locator('#refresh').click();await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已刷新');
 assert.equal(await toggle.getAttribute('aria-expanded'),'true');assert.equal(await board.locator('.room:visible').count(),total);
 await toggle.focus();await toggle.press('Enter');assert.equal(await board.locator('.room').count(),limit);await singleScroll();
 const button=await toggle.boundingBox();assert(button.y>=0&&button.y+button.height<=900,'The collapse control stays in view');
 if([1440,393,320].includes(width))await page.screenshot({path:`${output}/collapsed-${width}.png`});
}
async function crosshair(page,width){
 await page.setViewportSize({width,height:760});
 await page.waitForFunction(()=>!document.querySelector('#building-selector').open);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const board=page.locator('.room-board');
 if(await page.locator('.room-toggle').getAttribute('aria-expanded')==='false')await page.locator('.room-toggle').click();
 await board.evaluate(el=>{el.scrollIntoView({block:'start'});el.querySelector('.room-scroll').scrollLeft=0;});
 await page.waitForFunction(()=>document.querySelector('.ruler-scroll').scrollLeft===0);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const point=await board.evaluate(el=>{
  const chart=el.querySelectorAll('.timeline')[2].getBoundingClientRect();
  const a=el.querySelector('[data-time="480"]').getBoundingClientRect(),b=el.querySelector('[data-time="530"]').getBoundingClientRect();
  return {x:(a.x+b.x)/2,y:chart.y+chart.height/2};
 });
 await page.mouse.move(point.x,point.y);await page.locator('.has-crosshair').waitFor();
 assert.deepEqual(await page.locator('.crosshair-time').evaluateAll(es=>es.map(e=>Number(e.dataset.time))),[480,530]);
 assert.equal(await page.locator('.crosshair-room').count(),1);
 async function aligned(){
  const found=await board.evaluate((el,p)=>{
   const room=document.elementFromPoint(p.x,p.y)?.closest('.room'),ticks=[...el.querySelectorAll('.crosshair-time')];
   const axis=el.querySelector('.ruler-axis'),grid=el.querySelector('.timeline-highlight');
   const a=getComputedStyle(axis,'::before'),g=getComputedStyle(grid,'::after');
   return {correctRoom:room?.classList.contains('crosshair-room'),timeInside:ticks.length===2&&p.x>=ticks[0].getBoundingClientRect().x&&p.x<ticks[1].getBoundingClientRect().x,
    overlaysAlign:a.left===g.left&&a.width===g.width,clickThrough:a.pointerEvents==='none'&&g.pointerEvents==='none'};
  },point);
  assert.deepEqual(found,{correctRoom:true,timeInside:true,overlaysAlign:true,clickThrough:true});
 }
 await aligned();
 await page.screenshot({path:`${output}/crosshair-${width}.png`});
 if(await page.locator('.room-scroll').evaluate(el=>el.scrollWidth-el.clientWidth>=48)){
  await page.locator('.room-scroll').evaluate(el=>{el.scrollLeft=48;});
  await page.waitForFunction(()=>document.querySelector('.crosshair-time')?.dataset.time!=='480');await aligned();
 }
 const room=await page.locator('.crosshair-room .room-name').innerText();
 await page.evaluate(()=>window.scrollBy(0,88));
 await page.waitForFunction(name=>document.querySelector('.crosshair-room .room-name')?.textContent!==name,room);await aligned();
 const header=await board.evaluate(el=>{const top=el.querySelector('.time-ruler').getBoundingClientRect().bottom;return [...el.querySelectorAll('.room-meta')].map(e=>e.getBoundingClientRect().toJSON()).find(r=>r.y>=top&&r.bottom<innerHeight);});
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
  const page=await returningPage(browser, {viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-09-28T10:15:00+08:00']));}static now(){return new D('2026-09-28T10:15:00+08:00').getTime();}};});
  await page.route('**/api/access/status',r=>r.fulfill({json:{enabled:false}}));
  await page.route('**/api/data',r=>r.fulfill({json:fixture}));await page.route('**/api/collector/status',r=>r.fulfill({json:fixture.collector}));
  await page.goto(base+'/');await page.locator('.room-board').first().waitFor();
  assert.equal(await page.locator('.room-board').count(),1);assert.equal(await page.locator('.time-ruler').count(),1);
  assert.equal(await page.locator('#sources,#source-content,#floor-note').count(),0);
  assert.equal(await page.locator('#building-choices button').count(),11);assert.equal(await page.locator('[data-choose="all"]').getAttribute('aria-pressed'),'true');
  await building(page,'一教');
  const availability=await page.locator('.room-meta .status').evaluateAll(nodes=>nodes.map(n=>Number(n.classList.contains('free'))));
  assert(availability.includes(1));assert.deepEqual(availability,[...availability].sort((a,b)=>b-a));
  assert.match(await page.locator('.timeline').first().getAttribute('aria-label'),/\d{2}:\d{2}–\d{2}:\d{2} (可自习|课表占用|未开放|未确认)/);
  const expected=[...new Set([...fixture.snapshot.periods.flatMap(p=>[minute(p.start),minute(p.end)]),420,1350])].sort((a,b)=>a-b);
  assert.deepEqual(await page.locator('.ruler-axis').first().locator('.ruler-tick').evaluateAll(ts=>ts.map(t=>Number(t.dataset.time))),expected);
  assert((await page.locator('.segment').allTextContents()).every(text=>text===''));
  for(const width of [1440,1024,768,393,320])await disclosure(page,width);
  for(const width of [1440,393])await crosshair(page,width);
  for(const width of [1440,1024,768,393,320]){
   await page.setViewportSize({width,height:900});await page.waitForFunction(()=>!document.querySelector('#building-selector').open);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await geometry(page);
   if(width>=1440)assert(await page.locator('#floor-picker').isHidden(),'Floor options stay collapsed on desktop');

   const board=page.locator('.room-board').first();
   await board.evaluate(el=>{window.scrollTo(0,el.getBoundingClientRect().top+scrollY+240);el.querySelector('.room-scroll').scrollLeft=250;});
   await page.waitForFunction(()=>document.querySelector('.ruler-scroll').scrollLeft===document.querySelector('.room-scroll').scrollLeft);
   const frame=await board.boundingBox(),header=await board.locator('.room-meta').first().boundingBox(),axis=await board.locator('.time-ruler').boundingBox();
   assert(Math.abs(header.x-frame.x)<2,'Room labels stay visible while scrolling time');
   const navOffset=width<=760?(await page.locator('body > header').boundingBox()).height:0;
   assert(Math.abs(axis.y-navOffset)<2,'The time header stays visible below the sticky navigation');
   await geometry(page);
   if([1440,393,320].includes(width))await page.screenshot({path:`${output}/horizontal-${width}.png`});
  }
  await page.setViewportSize({width:1440,height:1000});
  await building(page,'二教');await geometry(page);
  assert(await page.locator('[data-timetable-building="二教|all"] .room').count()>6);
  await building(page,'二教');await geometry(page);
  const ticks=await page.locator('.ruler-tick').evaluateAll(ts=>ts.map(t=>Number(t.dataset.time)));assert.equal(ticks[0],450);assert.equal(ticks.at(-1),1320);
  await floor(page,'1');await page.locator('#date').selectOption('2026-09-29');await geometry(page);
  await page.locator('#range-mode').click();await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');await geometry(page);
  assert(await page.locator('.query-range').first().isVisible());
  assert(await page.locator('#plans #transfer-options').isVisible());assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:`${output}/controls-1440.png`});
  await page.locator('#refresh').click();await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已刷新');await geometry(page);
  assert.equal(await page.locator('[data-floor="1"]').getAttribute('aria-pressed'),'true');
  await page.locator('#start').fill('23:00');await page.locator('#end').fill('23:30');await page.locator('#only-free').check();assert.equal(await page.locator('.room-board').count(),0);
  await page.locator('#only-free').uncheck();await geometry(page);
  await page.locator('#end').fill('22:00');assert.equal(await page.locator('.room-board').count(),0);
  await page.locator('#start').fill('13:00');await page.locator('#end').fill('18:00');await geometry(page);
  await page.setViewportSize({width:393,height:852});await page.addStyleTag({content:':root{font-size:200%}'});
  await page.waitForFunction(()=>parseFloat(document.querySelector('.ruler-tick:nth-child(2)').style.left)>=80);await geometry(page);
  assert.deepEqual(errors,[]);
  const result={url:base,public_apis_mocked:true,horizontal_time:true,horizontal_timestamps:true,all_boundaries:true,hover_crosshair:true,hover_scroll_alignment:true,page_vertical_scroll:true,expand_collapse:true,keyboard_disclosure:true,refresh_keeps_expansion:true,hover_cleanup_and_touch:true,compact_single_row_toolbar:true,stable_room_order:true,sticky_room_column:true,sticky_time_header:true,aligned_room_intervals:true,no_repeated_cell_times:true,phone_320_and_393:true,text_zoom:true,single_building_all_rooms:true,two_color_textless_bars:true,filters_dates_refresh:true};
  fs.writeFileSync(output+'/result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
