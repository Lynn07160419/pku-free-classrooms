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
   await page.goto(base+path);const notice=page.locator('.campus-notice');await notice.waitFor();
   assert.equal(await notice.locator('#campus-notice-title').innerText(),'访问方式调整');
   assert.equal(await notice.locator('#campus-notice-message').innerText(),'去哪儿自习即将启用北大访问限制。请在 12 月 8 日前连接 PKU/My BJMU 校园网，然后打开本站。系统将自动完成身份识别\n\n发布之后全力修复了校园网认证的问题，若你在 PKU/My BJMU 环境内，本对话框弹出 30s 内仍无法验证成功，请私信开发者\n微信：w15016451147\n邮箱：w.n.j@stu.pku.edu.cn\n\n批量优化了操作问题，欢迎使用&反馈～');
   assert.equal(await page.locator('.campus-entry,.campus-feedback,.campus-bind').count(),0);
   const box=await notice.boundingBox();assert(box.x>=0&&box.x+box.width<=width);
   await page.screenshot({path:out+`/notice-${width}.png`});
   if(width===1440){
    await notice.waitFor({state:'detached',timeout:32000});
    await page.reload();await notice.waitFor();
   }
   await notice.getByRole('button',{name:'关闭访问提示'}).click();await notice.waitFor({state:'detached'});
   const status=await (await context.request.get(base+'/api/access/status')).json();
   assert.equal(status.mode,'public');assert(status.allowed&&status.transition.active);assert.equal(status.transition.auto_close_seconds,30);assert.equal(status.transition.after_end,'manual');
   assert(!status.on_campus,'Test client is off campus');
   const spoof=await (await context.request.get(base+'/api/access/status',{headers:{'X-Real-IP':'162.105.2.3','X-Forwarded-For':'162.105.2.3'}})).json();
   assert(!spoof.on_campus&&!spoof.browser_verified);
   assert.equal((await context.request.get(base+'/api/me/access-settings')).status(),401);
   const data=await (await context.request.get(base+'/api/data')).json();assert(data.snapshot.queries.length>=10);
   if(path==='/my/')await page.locator('#auth').waitFor();
   else {assert(await page.locator('.query-panel').isVisible());assert(!await page.locator('.campus-gate').count());}
   await context.close();
  }
  assert.deepEqual(errors,[]);console.log('Production public mode verified: all 3 pages, real 30-second close, manual close, reload, anonymous classrooms, untrusted IP headers rejected, admin protected.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
