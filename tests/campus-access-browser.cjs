const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_CAMPUS_URL||'http://127.0.0.1:8898';
const out='.runtime/campus-qa';fs.mkdirSync(out,{recursive:true});
const errors=[];
const update=require('./release-copy.cjs');
async function noticeMessage(page){
  await page.locator('.release-notice').waitFor();
  assert.equal(await page.locator('#release-notice-message').innerText(),update);
  assert.equal(await page.locator('#release-notice-title').innerText(),'版本更新');
  assert.equal(await page.locator('.release-notice').count(),1);
  assert.equal(await page.locator('.release-notice').evaluate(element=>element.tagName),'ASIDE');
  assert.equal(await page.locator('dialog.release-notice[open]').count(),0);
  assert.equal(await page.locator('.release-notice').evaluate(element=>element.contains(document.activeElement)),false,'Update must not take focus');
  assert.equal(await page.locator('.campus-entry,.campus-feedback,.campus-bind').count(),0);
}
async function state(page){return page.evaluate(async()=>{const module=await import('/campus-access.mjs');return module.campusStatus(true);});}
async function network(page,network){await page.evaluate(network=>fetch('/__preview__/network',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({network})}),network);return state(page);}
async function json(page,path,body,method){return page.evaluate(async({path,body,method})=>{
  const session=await (await fetch('/api/auth/session')).json();
  const response=await fetch(path,{method:method||(body?'POST':'GET'),headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrf},body:body?JSON.stringify(body):undefined});
  return {status:response.status,data:await response.json()};
},{path,body,method});}
async function skip(page){const notice=page.locator('.release-notice');if(await notice.count()){await notice.getByRole('button',{name:'关闭更新提示'}).click();await notice.waitFor({state:'detached'});}}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  // IP-mode tests must not depend on whether the developer is on campus.
  await context.route('https://thesis.lib.pku.edu.cn/**',route=>route.abort());
  await context.addInitScript(()=>localStorage.setItem('xushi-guide:done','seen'));
  const studentName='student_'+Date.now();
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  const admin=await context.newPage();await admin.goto(base+'/admin/');
  await admin.locator('[name=username]').fill('preview_admin');await admin.locator('[name=password]').fill('preview-campus-2026');
  await admin.getByRole('button',{name:'登录',exact:true}).click();await admin.locator('#access-admin').waitFor();
  async function mode(value){
    const button=admin.locator(`[data-access-mode=${value}]`);
    if(await button.getAttribute('aria-pressed')==='true')return;
    await button.click();
    const confirmation=admin.locator('.access-mode-confirmation .access-confirmation');
    await confirmation.waitFor();assert.match(await confirmation.innerText(),/全站访问模式/);
    assert.equal(await button.getAttribute('aria-pressed'),'false','Opening confirmation does not change the mode');
    await confirmation.locator('button.quiet').click();
    await admin.waitForFunction(value=>document.querySelector(`[data-access-mode=${value}]`).getAttribute('aria-pressed')==='true',value);
  }
  await mode('public');
  await admin.locator('[data-access-mode=verified]').click();
  await admin.locator('.access-mode-confirmation .access-confirmation').getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(await admin.locator('[data-access-mode=public]').getAttribute('aria-pressed'),'true');
  assert.equal((await json(admin,'/api/me/access-settings')).data.settings.mode,'public','Cancelling a mode switch does not write settings');
  await page.goto(base);await page.locator('.release-notice').waitFor();
  await noticeMessage(page);
  assert.match(await page.locator('.release-notice-countdown').innerText(),/20 秒/);
  await page.screenshot({path:out+'/notice-desktop.png'});
  await skip(page);await page.mouse.move(0,0);await page.clock.install();await page.reload();await page.locator('.release-notice').waitFor();
  await page.clock.fastForward(19000);assert(await page.locator('.release-notice').isVisible());
  await page.clock.fastForward(1000);await page.locator('.release-notice').waitFor({state:'detached'});
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await page.goto(base+(width===390?'/?mode=range':'/my/'));
    await page.locator('.release-notice').waitFor();
    const box=await page.locator('.release-notice').boundingBox();assert(box.x>=0&&box.x+box.width<=width);
    await page.screenshot({path:out+`/notice-${width}.png`});
    if(width===320){await page.evaluate(()=>document.documentElement.style.fontSize='200%');assert(await page.locator('.release-notice').evaluate(e=>e.scrollWidth<=e.clientWidth));await page.evaluate(()=>document.documentElement.style.fontSize='');}
    await page.keyboard.press('Escape');await page.locator('.release-notice').waitFor({state:'detached'});
  }
  await page.goto(base);await page.locator('.release-notice').waitFor();
  assert.equal((await state(page)).browser_verified,false);
  let result=await network(page,'pku');assert(result.browser_verified&&result.on_campus);
  // Recognition leaves the open notice and its timer alone.
  await noticeMessage(page);await skip(page);await state(page);
  assert.equal(await page.locator('.release-notice').count(),0);
  await network(page,'off');
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:900});await page.reload();await noticeMessage(page);
    assert.match(await page.locator('.release-notice-countdown').innerText(),/20 秒/);
    await page.screenshot({path:out+`/recognized-${width}.png`});
    if(width===320){await page.mouse.move(0,0);await page.clock.fastForward(19000);assert(await page.locator('.release-notice').isVisible());await page.clock.fastForward(1000);await page.locator('.release-notice').waitFor({state:'detached'});}
    else await skip(page);
  }
  await network(page,'off');await mode('verified');result=await state(page);assert(result.allowed&&result.browser_verified);
  assert.equal((await json(page,'/api/data')).status,200);
  // A separate browser has no inherited browser or account proof.
  const fresh=await browser.newContext({viewport:{width:390,height:844}});await fresh.addInitScript(()=>localStorage.setItem('xushi-guide:done','seen'));
  await fresh.route('https://thesis.lib.pku.edu.cn/**',route=>route.abort());
  const visitor=await fresh.newPage();visitor.on('pageerror',error=>errors.push(error.message));
  await visitor.goto(base);await visitor.locator('.release-notice').waitFor();await skip(visitor);
  assert.equal((await state(visitor)).allowed,false);assert.equal((await json(visitor,'/api/data')).status,403);
  await visitor.getByRole('heading',{name:'请先完成校园网识别'}).waitFor();
  assert(await visitor.locator('.query-panel').isHidden());
  assert.equal((await json(visitor,'/api/me/access-settings')).status,401);
  await network(visitor,'bjmu');await visitor.locator('.query-panel').waitFor();
  assert.equal(await visitor.locator('.release-notice,.campus-entry,.campus-feedback,.campus-bind').count(),0);
  assert((await state(visitor)).on_campus);await network(visitor,'off');assert((await state(visitor)).allowed);
  // Bind an actual test account, then regain access in another browser by logging in.
  assert.equal((await json(visitor,'/api/auth/register',{username:studentName,password:'campus-student-2026',question_id:'hometown',answer:'北京'})).status,200);
  assert((await state(visitor)).account_verified);
  await fresh.clearCookies();assert.equal((await state(visitor)).allowed,false);
  assert.equal((await json(visitor,'/api/auth/login',{username:studentName,password:'campus-student-2026'})).status,200);
  result=await state(visitor);assert(result.account_verified&&result.allowed);assert.equal(result.browser_verified,false);
  await visitor.goto(base+'/my/');await noticeMessage(visitor);await skip(visitor);await visitor.locator('#timetable').waitFor();
  await mode('strict');result=await state(visitor);assert(!result.allowed);await visitor.locator('#campus-gate').waitFor();assert(await visitor.locator('#timetable').isHidden());
  assert.equal((await json(visitor,'/api/me/courses')).status,403);
  await network(visitor,'pku');await visitor.locator('#timetable').waitFor();
  await network(visitor,'off');await visitor.locator('#campus-gate').waitFor();
  await mode('public');await state(visitor);await visitor.locator('#timetable').waitFor();
  await admin.reload();await admin.locator('#access-admin').waitFor();assert.equal(await admin.locator('[data-access-mode=public]').getAttribute('aria-pressed'),'true');
  await admin.setViewportSize({width:390,height:844});await admin.screenshot({path:out+'/admin-mobile.png'});
  assert(await admin.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  // Expiring the reminder never switches access modes.
  const settings=await json(admin,'/api/me/access-settings');
  assert.equal((await json(admin,'/api/me/access-settings',{revision:settings.data.revision,changes:{transition_start:'2026-11-01T00:00',transition_end:'2026-11-02T00:00'}},'PATCH')).status,200);
  result=await state(visitor);assert.equal(result.mode,'public');assert.equal(result.transition.active,false);assert(result.allowed);
  await visitor.reload();await visitor.locator('html[data-page-ready="true"]').waitFor();
  assert.equal(await visitor.locator('.release-notice').count(),0,'An expired update must not reveal an old notice');
  const latest=await json(admin,'/api/me/access-settings');
  await json(admin,'/api/me/access-settings',{revision:latest.data.revision,changes:{transition_start:settings.data.settings.transition_start,transition_end:settings.data.settings.transition_end}},'PATCH');
  const newcomer=await browser.newContext({viewport:{width:390,height:844}});const first=await newcomer.newPage();
  await newcomer.route('https://thesis.lib.pku.edu.cn/**',route=>route.abort());
  await first.goto(base);await first.bringToFront();await first.locator('.release-notice').waitFor();assert(!await first.locator('.guide-dialog').isVisible());
  await skip(first);assert(!await first.locator('.guide-dialog').isVisible(),'Closing a notice does not immediately interrupt with onboarding');
  await first.locator('.guide-dialog').waitFor();await first.locator('.guide-skip').click();
  await first.reload();await first.locator('.release-notice').waitFor();await skip(first);assert(!await first.locator('.guide-dialog').isVisible());
  await newcomer.close();
  assert.deepEqual(errors,[]);console.log('Campus preview: same update for all visitors, no extra verification UI, 3 sizes, auto-close, network proof, account binding, 3 modes, protected APIs, admin and manual deadline passed.');
  await fresh.close();await context.close();
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
