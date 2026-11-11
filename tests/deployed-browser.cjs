// Read-only deployment acceptance, against the real nginx and current server data.
// NODE_PATH=<playwright installation> node tests/deployed-browser.cjs
const {returningPage}=require('./returning-visitor.cjs');
const {openQueryLocation}=require('./experience-controls.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.PKU_SITE_URL||'https://39.96.206.228';
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  for(const viewport of [{width:1440,height:1050},{width:393,height:852}]){
   const page=await returningPage(browser, {viewport,isMobile:viewport.width<500});
   const errors=[],modules=[],requests=[];
   page.on('request',r=>requests.push({path:new URL(r.url()).pathname,method:r.method()}));
   page.on('pageerror',e=>errors.push(e.message));
   page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
   page.on('response',r=>{if(new URL(r.url()).pathname.endsWith('.mjs'))modules.push({url:r.url(),status:r.status(),type:r.headers()['content-type']||''});});
   const dataResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/data'&&r.ok());
   await page.goto(base+'/',{waitUntil:'networkidle'});
   const {snapshot}=await (await dataResponse).json();
   assert(modules.length>0,'No modules requested');
   for(const m of modules){assert.equal(m.status,200,m.url);assert.match(m.type,/^(application|text)\/javascript\b/,m.url);}
   assert.deepEqual(errors,[],'Browser console must have no errors');
   await page.waitForSelector('#building-choices button[data-choose="一教"]',{state:'attached',timeout:10000});
   const dateOptions=await page.locator('#date option').evaluateAll(options=>options.map(o=>({value:o.value,text:o.textContent})));
   for(const label of ['今天','明天','后天'])assert.equal(dateOptions.filter(o=>o.text.startsWith(label+' ')).length,1);
   // Older snapshots may also supply historical dates; the three-day window stays selectable.
   assert.equal(new Set(dateOptions.map(o=>o.value)).size,dateOptions.length);
   assert.equal(await page.locator('#building-choices button').count(),11);
   assert.equal(await page.locator('.site-nav #range-mode').getAttribute('href'),'/?mode=range');
   assert(!/正在加载|正在读取/.test(await page.locator('#results').innerText()));
   assert.equal(await page.locator('#building-current').innerText(),'不限教学楼');
   assert.equal(await page.locator('[data-choose="all"]').getAttribute('aria-pressed'),'true');
   if(await page.locator('#building-count').isHidden()){
    const queryDate=dateOptions.find(option=>!option.text.includes('暂无数据'));
    assert(queryDate,'The server must have a date with classroom data');
    await page.locator('#date').selectOption(queryDate.value);
   }
   const roomNames=await page.locator('.room-name,.room-result-heading > strong').allTextContents();
   const date=await page.locator('#date').inputValue();
   const total=snapshot.queries.filter(query=>query.date===date).reduce((count,query)=>count+query.rows.length,0);
   assert(roomNames.every(name=>/^\S+ \S+$/.test(name)),'The default results must identify each room by building and number');
   assert.equal(roomNames.length,Math.min(total,viewport.width<=760?6:8));
   assert.match(await page.locator('#building-count').innerText(),new RegExp(`/ ${total} 间可用`));
   assert.equal(await page.locator('#floor-picker').getAttribute('hidden'),'');
   await openQueryLocation(page);
   await page.locator('#building-choices button[data-choose="一教"]').click();
   await page.waitForSelector('#floor-choices button[data-floor="1"]');
   assert.equal(await page.locator('#building').inputValue(),'一教');
   await page.locator('[data-floor="1"]').click();
   assert.equal(await page.locator('#refresh').innerText(),'刷新数据');
   const priorReads=requests.filter(r=>r.path==='/api/data').length;
   await page.locator('#refresh').click();
   await page.waitForFunction(()=>document.querySelector('#refresh').textContent==='已刷新');
   assert(requests.filter(r=>r.path==='/api/data').length>priorReads,'Manual refresh must read server data');
   assert.equal(requests.filter(r=>r.method!=='GET').length,0,'Public visitors must not trigger collection');
   assert.equal(await page.locator('#building').inputValue(),'一教');
   assert.equal(await page.locator('[data-floor="1"]').getAttribute('aria-pressed'),'true');
   assert.equal(await page.locator('#form-error').innerText(),'');
   assert.doesNotMatch(await page.locator('body').innerText(),/Via|Chrome|Firefox|自动上传服务器/);
   console.log(JSON.stringify({viewport,modules:modules.length,dates:dateOptions.length,allBuildingRooms:total,renderedRooms:roomNames.length,result:'passed'}));
   await page.close();
  }
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
