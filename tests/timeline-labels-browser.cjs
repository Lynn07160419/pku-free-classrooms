// Public APIs are mocked; exercises the deployed UI without personal accounts.
const {returningContext}=require('./returning-visitor.cjs');
const {selectQueryBuilding}=require('./experience-controls.cjs');
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8794';
const output=process.env.PKU_LABEL_QA_DIR||'.runtime/sparse-ticks/labels-qa';
const fixture={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),config:JSON.parse(fs.readFileSync('config/opening_hours.json')),sync_mode:'mobile'};
fixture.collector={mode:'mobile',status:'ready',fetched_at:fixture.snapshot.fetched_at};
const primary=[480,610,780,910,1120],errors=[];
async function setup(browser,width,touch=false){
 const context=await returningContext(browser, {viewport:{width,height:760},hasTouch:touch,isMobile:touch});
 await context.addInitScript(()=>{const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-09-28T10:15:00+08:00']));}static now(){return new D('2026-09-28T10:15:00+08:00').getTime();}};});
 await context.route('**/api/data',r=>r.fulfill({json:fixture}));await context.route('**/api/collector/status',r=>r.fulfill({json:fixture.collector}));
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(base+'/');await page.locator('.room-board').waitFor();
 await selectQueryBuilding(page,'一教');
 if(await page.locator('.room-toggle').isVisible())await page.locator('.room-toggle').click();
 return {context,page};
}
const visible=page=>page.locator('.ruler-tick').evaluateAll(es=>es.filter(e=>getComputedStyle(e.querySelector('.ruler-label')).visibility==='visible').map(e=>Number(e.dataset.time)));
const shape=page=>page.locator('.room-board').evaluate(el=>JSON.stringify({width:el.querySelector('.ruler-axis').clientWidth,ticks:[...el.querySelectorAll('.ruler-tick')].map(t=>t.style.left),bars:[...el.querySelectorAll('.segment')].map(s=>[s.style.left,s.style.width])}));
async function baseline(page){
 const ticks=await page.locator('.ruler-tick').evaluateAll(es=>es.map(e=>Number(e.dataset.time)));
 assert.deepEqual(await visible(page),[...new Set([ticks[0],...primary,ticks.at(-1)])].sort((a,b)=>a-b));
}
async function selection(page,times){
 await page.waitForFunction(expected=>JSON.stringify([...document.querySelectorAll('.crosshair-time')].map(e=>Number(e.dataset.time)))===JSON.stringify(expected),times,{timeout:5000}).catch(async error=>{console.error('Selection mismatch',times,await page.locator('.crosshair-time').evaluateAll(es=>es.map(e=>e.dataset.time)));throw error;});
 const shown=await visible(page);
 if(page.viewportSize().width<=760){
  const label=page.locator('.crosshair-interval');assert(await label.isVisible());
  const clock=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
  assert.equal(await label.textContent(),times.map(clock).join('–'));
  const bounds=await label.boundingBox(),board=await page.locator('.room-board').boundingBox(),corner=await page.locator('.ruler-corner').boundingBox();
  assert(bounds.x>=corner.x+corner.width&&bounds.x+bounds.width<=board.x+board.width,'Exact interval stays inside the visible time area');
 }else for(const time of times)assert(shown.includes(time),'Precise endpoints must be visible');
 assert.equal(new Set(shown).size,shown.length,'An anchor that is also an endpoint appears only once');
}
async function spaced(page){
 const boxes=await page.locator('.ruler-label,.crosshair-interval').evaluateAll(es=>es.filter(e=>getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).display!=='none').map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right};}).sort((a,b)=>a.left-b.left));
 for(let i=1;i<boxes.length;i++)assert(boxes[i].left>=boxes[i-1].right+3.9,'Visible labels retain at least four pixels between them');
}
async function pointFor(page,start,end,index=2){
 const board=page.locator('.room-board');
 await page.locator('.room').nth(index).evaluate(el=>el.scrollIntoView({block:'center'}));
 await board.evaluate((el,{start,index})=>{
  el.querySelector('.room-scroll').scrollLeft=Math.max(0,el.querySelector(`[data-time="${start}"]`).offsetLeft-24);
 },{start,index});
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 return board.evaluate((el,{start,end,index})=>{
  const chart=el.querySelectorAll('.timeline')[index].getBoundingClientRect();
  const a=el.querySelector(`[data-time="${start}"]`).getBoundingClientRect(),b=el.querySelector(`[data-time="${end}"]`).getBoundingClientRect();
  return {x:(a.x+b.x)/2,y:chart.y+chart.height/2};
 },{start,end,index});
}
async function touchGesture(page,context,start,axis='y'){
 const client=await context.newCDPSession(page);
 await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x:start.x,y:start.y}]});
 for(const dy of [20,40,60,80]){await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:1,x:start.x-(axis==='x'?dy:0),y:start.y-(axis==='y'?dy:0)}]});await new Promise(resolve=>setTimeout(resolve,30));}
 await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await client.detach();
 // Wait for native momentum scrolling to settle before issuing another gesture.
 await page.evaluate(async()=>{let previous='',stable=0;for(let frame=0;frame<150;frame++){await new Promise(requestAnimationFrame);const current=scrollY+'|'+document.querySelector('.room-scroll').scrollLeft;if(current===previous)stable++;else stable=0;if(stable>=4)return;previous=current;}throw Error('Touch scrolling did not settle');});
}
(async()=>{
 fs.mkdirSync(output,{recursive:true});const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const {page,context}=await setup(browser,1440);await baseline(page);const original=await shape(page);
  let p=await pointFor(page,530,540);await page.mouse.move(p.x,p.y);await selection(page,[530,540]);await spaced(page);
  assert.equal(await shape(page),original,'Revealing precise labels must not move or resize the timeline');
  await page.screenshot({path:output+'/desktop-precise.png'});
  await page.mouse.move(1,1);await page.locator('.has-crosshair').waitFor({state:'detached'});await baseline(page);
  await page.screenshot({path:output+'/desktop-sparse.png'});
  // A wider adjacent anchor must yield to the exact endpoint labels.
  const enlarged=await page.addStyleTag({content:'.ruler-tick[data-time="610"] .ruler-label{font-size:1.25rem}'});
  p=await pointFor(page,540,590);await page.mouse.move(p.x,p.y);await selection(page,[540,590]);await spaced(page);
  assert(!(await visible(page)).includes(610),'The nearby 10:10 anchor yields to the precise endpoints');
  await page.mouse.move(1,1);await page.locator('.has-crosshair').waitFor({state:'detached'});await baseline(page);await enlarged.evaluate(el=>el.remove());
  for(const name of await page.locator('[data-choose]').evaluateAll(es=>es.map(e=>e.dataset.choose))){await selectQueryBuilding(page,name);await baseline(page);}
  await context.close();
  for(const width of [393,320]){
   const {page,context}=await setup(browser,width,true);await baseline(page);const board=page.locator('.room-board'),original=await shape(page);
   let p=await pointFor(page,530,540);await page.touchscreen.tap(p.x,p.y);await selection(page,[530,540]);await spaced(page);
   assert.equal(await shape(page),original);await page.screenshot({path:`${output}/touch-${width}.png`});
   p=await pointFor(page,540,590,3);await page.touchscreen.tap(p.x,p.y);await selection(page,[540,590]);
   await page.touchscreen.tap(2,2);await page.locator('.has-crosshair').waitFor({state:'detached'});await baseline(page);
   p=await pointFor(page,530,540);await page.touchscreen.tap(p.x,p.y);await selection(page,[530,540]);
   await page.evaluate(()=>window.scrollBy(0,16));await page.locator('.has-crosshair').waitFor({state:'detached'});await baseline(page);
   // Native touch scrolling must work, and must not turn a swipe into a selection.
   p=await pointFor(page,530,540);const before=await page.evaluate(()=>scrollY);
   await touchGesture(page,context,{x:p.x,y:p.y+100});
   await page.waitForFunction(top=>scrollY>top,before);
   assert.equal(await board.evaluate(el=>el.scrollTop),0,'Vertical swipes scroll the page');
   assert.equal(await page.locator('.has-crosshair').count(),0);await baseline(page);
   p=await pointFor(page,530,540);const beforeLeft=await page.locator('.room-scroll').evaluate(el=>el.scrollLeft);
   await touchGesture(page,context,{x:p.x+40,y:p.y},'x');
   await page.waitForFunction(left=>document.querySelector('.room-scroll').scrollLeft>left,beforeLeft);
   assert.equal(await page.locator('.has-crosshair').count(),0);await baseline(page);
   // Check the exact tap slop and a drag that returns to its starting point.
   p=await pointFor(page,540,590);
   p={x:Math.round(p.x),y:Math.round(p.y)};
   const send=(type,dx=0,dy=0)=>board.dispatchEvent(type,{pointerType:'touch',pointerId:77,isPrimary:true,clientX:p.x+dx,clientY:p.y+dy});
   await send('pointerdown');await send('pointermove',8);await send('pointerup',8);await selection(page,[540,590]);
   await send('pointerdown');await send('pointermove',9);await send('pointermove');await send('pointerup');assert.equal(await page.locator('.has-crosshair').count(),0);
   await send('pointerdown');await send('pointermove',6,6);await send('pointerup',6,6);assert.equal(await page.locator('.has-crosshair').count(),0);
   await send('pointerdown');await page.evaluate(()=>window.scrollBy(0,10));await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await send('pointerup');assert.equal(await page.locator('.has-crosshair').count(),0);
   p=await pointFor(page,530,540);await page.touchscreen.tap(p.x,p.y);await selection(page,[530,540]);
   await page.locator('#building-selector summary').tap();
   await page.locator('[data-choose="二教"]').tap();
   await page.locator('[data-choose="一教"]').tap();
   await page.locator('#building-selector summary').tap();
   assert.equal(await page.locator('#building-current').innerText(),'二教');
   assert.equal(await page.locator('.has-crosshair').count(),0);await baseline(page);
   await page.addStyleTag({content:':root{font-size:200%}'});
   await page.waitForFunction(()=>parseFloat(document.querySelector('.ruler-tick:nth-child(2)').style.left)>=80);await baseline(page);
   p=await pointFor(page,530,540,0);await page.touchscreen.tap(p.x,p.y);await selection(page,[530,540]);await spaced(page);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.screenshot({path:`${output}/touch-zoom-${width}.png`});await context.close();
  }
  assert.deepEqual(errors,[]);
  const result={url:base,public_apis_mocked:true,sparse_period_labels:true,all_building_endpoints:true,unchanged_timeline_geometry:true,precise_short_break_labels:true,neighbor_labels_yield:true,native_touch_tap:true,touch_switch_and_clear:true,native_swipe_scroll:true,eight_pixel_tap_slop:true,zoom_200_percent:true,phone_320_and_393:true};
  fs.writeFileSync(output+'/result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
