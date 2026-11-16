// Read-only checks for the version notice and its interaction with onboarding.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8873';
const out='.runtime/course-save-feedback/release';
const errors=[];
async function pageFor(browser,width,returning=true){
  const context=await browser.newContext({viewport:{width,height:width>760?900:844},reducedMotion:'reduce'});
  if(returning)await context.addInitScript(()=>{localStorage.setItem('xushi-guide:done','seen');localStorage.setItem('quna:release:2026-11-16-course-entry','seen');});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  return {context,page,notice:page.locator('.release-notice')};
}
async function mockAccount(page){
  const profile={user:{username:'notice-fixture',revision:1,has_recovery_question:true},csrf:'fixture',preferences:{proximity:'balanced',study_choices:{}}};
  await page.route('**/api/auth/session',r=>r.fulfill({json:profile}));
  await page.route('**/api/me/calendar?*',r=>r.fulfill({json:{...profile,courses:[],events:[]}}));
}
(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const width of [1440,390,320]){
      const {context,page,notice}=await pageFor(browser,width);
      if(width===390)await mockAccount(page);
      await page.goto(base+(width===390?'/my/':'/'));await notice.waitFor();
      assert.equal(await notice.locator('h2').innerText(),'新版本已发布！');
      assert.equal(await notice.locator('#release-notice-message').innerText(),'课表截图识别、Excel/CSV 导入功能正在火热测试中');
      if(width===390){
        await page.locator('#timetable').waitFor({state:'visible'});
        assert(await notice.isVisible(),'Loading an existing account must not dismiss the notice');
      }
      const box=await notice.boundingBox();assert(box.x>=0&&box.x+box.width<=width);
      await page.screenshot({path:`${out}/notice-${width}.png`});
      if(width===320){
        await page.evaluate(()=>document.documentElement.style.fontSize='200%');
        assert(await notice.evaluate(e=>e.scrollWidth<=e.clientWidth),'Large text reflows');
        await page.screenshot({path:`${out}/notice-320-large-text.png`});
      }
      await notice.getByRole('button',{name:'关闭更新提示'}).click();
      await notice.waitFor({state:'detached'});
      await page.reload();await page.locator('.guide-entry').waitFor();
      assert.equal(await notice.count(),0,'No repeat on refresh');
      await page.goto(base+'/my/');await page.locator('.guide-entry').waitFor();
      assert.equal(await notice.count(),0,'No repeat on another page');
      await context.close();
    }
    {
      const {context,page,notice}=await pageFor(browser,390,false);
      await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+1000));
      await page.goto(base+'/');await notice.waitFor();
      assert(!(await page.locator('.guide-dialog').isVisible()),'The tutorial waits for the notice');
      await page.clock.runFor(4999);assert(await notice.isVisible(),'Does not close before five seconds');
      await page.clock.runFor(1);await notice.waitFor({state:'detached'});
      await page.locator('.guide-dialog[open]').waitFor();
      await page.locator('.guide-skip').click();
      await page.reload();await page.locator('.guide-entry').waitFor();
      assert.equal(await notice.count(),0);
      assert(!(await page.locator('.guide-dialog').isVisible()));
      await page.getByRole('button',{name:'新手教程',exact:true}).click();
      await page.locator('.guide-dialog[open]').waitFor();
      await context.close();
    }
    {
      const {context,page,notice}=await pageFor(browser,1440);
      await mockAccount(page);
      await page.goto(base+'/my/?account=1');await notice.waitFor();
      await page.locator('#timetable').waitFor();
      assert(!(await page.locator('#account-dialog').isVisible()));
      await page.keyboard.press('Escape');await notice.waitFor({state:'detached'});
      await page.locator('#account-dialog[open]').waitFor();
      await context.close();
    }
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({manual_close:true,five_second_auto_close:true,once_per_browser_version:true,tutorial_order:true,existing_account:true,account_link:true,desktop_mobile_320:true,large_text:true}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
