// HTTPS acceptance: only creates/edits/deletes its own randomly named synthetic account.
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'https://39.96.206.228';
const username='qa_'+crypto.randomBytes(6).toString('hex'),password=crypto.randomBytes(24).toString('base64url');
async function save(page){await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);await page.locator('#save-course').click();await page.waitForFunction(()=>!document.querySelector('#course-dialog').open);}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const desktopContext=await returningContext(browser, {viewport:{width:1440,height:1050}}),mobileContext=await returningContext(browser, {viewport:{width:393,height:852},isMobile:true});
 const desktop=await desktopContext.newPage(),mobile=await mobileContext.newPage(),errors=[];
 for(const page of [desktop,mobile])page.on('pageerror',e=>errors.push(e.message));
 let created=false,deleted=false;
 try{
  await desktop.goto(base+'/my/');await desktop.locator('#auth').waitFor({state:'visible'});
  await desktop.locator('[data-auth="register"]').click();await desktop.locator('#username').fill(username);await desktop.locator('#auth-password').fill(password);
  await desktop.locator('#register-recovery-fields select').selectOption('hometown');
  await desktop.locator('#register-recovery-fields [name="answer"]').fill(crypto.randomBytes(16).toString('base64url'));
  const registration=desktop.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/register');
  await desktop.locator('#auth-submit').click();created=(await registration).ok();assert(created);
  await desktop.locator('#timetable').waitFor({state:'visible'});
  const cookies=await desktopContext.cookies(base),sessionCookie=cookies.find(c=>c.name==='__Host-pku_session');
  assert(sessionCookie&&sessionCookie.secure&&sessionCookie.httpOnly&&sessionCookie.sameSite==='Lax','Secure, HttpOnly, same-site cookie required');
  const today=await desktop.locator('#calendar-date').inputValue();
  for(const [start,end,title] of [['10:10','12:00','上线验证 · 上午'],['15:10','17:00','上线验证 · 下午']]){
   await desktop.locator('#add-course').click();await desktop.locator('#course-title').fill(title);await desktop.locator('#course-room').fill('203');await desktop.locator('#toggle-custom-time').click();await desktop.locator('#course-start').fill(start);await desktop.locator('#course-end').fill(end);await save(desktop);
  }
  await desktop.waitForFunction(()=>document.querySelectorAll('.course-item').length===2);
  await desktop.locator('.study-item').filter({hasText:'13:00–15:02'}).first().click();
  assert.match(await desktop.locator('#study-results').innerText(),/13:00–15:02/);
  await desktop.locator('#study-dialog .close-dialog').click();
  await mobile.goto(base+'/my/');await mobile.locator('#username').fill(username);await mobile.locator('#auth-password').fill(password);await mobile.locator('#auth-submit').click();
  await mobile.waitForFunction(()=>document.querySelectorAll('.course-item').length===2);
  assert.equal(await mobile.locator('.day-column').count(),7);
  await mobile.locator('.course-item').filter({hasText:'上午'}).click();await mobile.locator('#edit-scope').selectOption('all');await mobile.locator('#edit-course').click();
  await mobile.locator('#course-title').fill('上线验证 · 手机已同步');await save(mobile);
  await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await desktop.locator('.course-item').filter({hasText:'手机已同步'}).waitFor();
  const publicResult=await desktop.evaluate(async()=>{const r=await fetch('/api/data',{cache:'no-store'});return r.json();});
  assert(!JSON.stringify(publicResult).includes('上线验证'),'Public classroom data must exclude personal titles');
  assert.equal(new Set(publicResult.snapshot.queries.filter(q=>q.date===today).map(q=>q.building)).size,10);
  for(const page of [desktop,mobile])assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  fs.mkdirSync('.runtime/personal-qa',{recursive:true});
  await desktop.screenshot({path:'.runtime/personal-qa/live-desktop.png',fullPage:true});await mobile.screenshot({path:'.runtime/personal-qa/live-mobile.png',fullPage:true});
  await mobile.locator('#account-button').click();await mobile.locator('#delete-account > summary').click();await mobile.locator('#delete-form input[type="password"]').fill(password);await mobile.locator('#delete-form input[type="checkbox"]').check();await mobile.locator('#delete-form button').click();
  await mobile.locator('#auth').waitFor({state:'visible'});deleted=true;
  await desktop.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await desktop.locator('#auth').waitFor({state:'visible'});
  assert.deepEqual(errors,[]);
  const result={checked_at:new Date().toISOString(),url:base+'/my/',date:today,https:true,secure_cookie:true,account_sync:true,personal_data_isolated:true,temporary_account_deleted:true,public_fetched_at:publicResult.snapshot.fetched_at};
  fs.writeFileSync('.runtime/personal-qa/live-result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{
  if(created&&!deleted){
   // Use only this test's session and credentials; never enumerate or delete other users.
   const cleanup=await desktop.evaluate(async({password})=>{const s=await (await fetch('/api/auth/session')).json();if(!s.user)return false;const r=await fetch('/api/auth/delete',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':s.csrf},body:JSON.stringify({password})});return r.ok;},{password}).catch(()=>false);
   if(!cleanup)console.error('Synthetic account cleanup requires retry; account:',username);
  }
  await browser.close();
 }
})().catch(e=>{console.error(e);process.exit(1);});
