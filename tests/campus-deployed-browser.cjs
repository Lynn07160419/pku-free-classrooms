// Read-only production smoke test. Never switch live policy or create accounts.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'https://39.96.206.228';
const out='.runtime/campus-qa/live';fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const errors=[];
 try{
  for(const [width,path] of [[1440,'/'],[390,'/?mode=range'],[320,'/my/']]){
   const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
   await context.addInitScript(()=>localStorage.setItem('xushi-guide:done','seen'));
   const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
   await page.goto(base+path);const notice=page.locator('.release-notice');await notice.waitFor();
   assert.equal(await notice.locator('#release-notice-title').innerText(),'期末自习提醒');
   assert.equal(await notice.locator('#release-notice-message').innerText(),require('./release-copy.cjs'));
   assert.equal(await page.locator('.campus-entry,.campus-feedback,.campus-bind').count(),0);
   const box=await notice.boundingBox();assert(box.x>=0&&box.x+box.width<=width);
   await page.screenshot({path:out+`/notice-${width}.png`});
   if(width===1440){
    await page.mouse.move(0,0);
    const start=Date.now();
    await notice.waitFor({state:'detached',timeout:24500});
    assert(Date.now()-start>=18000,'Notice auto-closed too early');
    await page.reload();await notice.waitFor();
   }
   await notice.getByRole('button',{name:'关闭公告'}).click();await notice.waitFor({state:'detached'});
   const status=await (await context.request.get(base+'/api/access/status')).json();
   assert.equal(status.mode,'public');assert(status.allowed&&status.transition.active);assert.equal(status.transition.auto_close_seconds,20);assert.equal(status.transition.after_end,'manual');
   assert.equal(status.transition.title,'期末自习提醒');
   assert.equal(status.transition.message,require('./release-copy.cjs'));
   const spoof=await (await context.request.get(base+'/api/access/status',{headers:{'X-Real-IP':'162.105.2.3','X-Forwarded-For':'162.105.2.3'}})).json();
   assert(!spoof.on_campus&&!spoof.browser_verified);
   assert.equal((await context.request.get(base+'/api/me/access-settings')).status(),401);
   const data=await (await context.request.get(base+'/api/data')).json();assert(data.snapshot.queries.length>=10);
   if(path==='/my/')await page.locator('#auth').waitFor();
   else {assert(await page.locator('.query-panel').isVisible());assert(!await page.locator('.campus-gate').count());}
   await context.close();
  }
  assert.deepEqual(errors,[]);console.log('Production public mode verified: all 3 pages, real 20-second close, manual close, reload, anonymous classrooms, untrusted IP headers rejected, admin protected.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
