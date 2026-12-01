// Read-only checks for the version notice and its interaction with onboarding.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8873';
const out=process.env.PKU_RELEASE_QA_DIR||'.runtime/release-notice-20261117/local';
const errors=[];
async function pageFor(browser,width,returning=true){
  const context=await browser.newContext({viewport:{width,height:width>760?900:844},reducedMotion:'reduce'});
  if(returning)await context.addInitScript(()=>{localStorage.setItem('xushi-guide:done','seen');for(const release of ['course-entry','course-import'])localStorage.setItem('quna:release:2026-11-16-'+release,'seen');});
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
      await page.goto(base+(width===390?'/my/':width===320?'/?mode=range':'/'));await notice.waitFor();
      assert.equal(await notice.evaluate(element=>element.tagName),'ASIDE');
      assert.equal(await notice.getAttribute('role'),'region');
      assert.equal(await notice.evaluate(element=>element.contains(document.activeElement)),false,'A notice must not take focus');
      assert.equal(await notice.locator('h2').innerText(),'版本更新');
      assert.equal(await notice.locator('#release-notice-message').innerText(),'新版本已发布，现在可以按照座位数挑教室啦\n手机端界面优化，欢迎体验～\n截图/Excel/csv 识别课表火热测试中，蹲蹲反馈！');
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
      const next=await context.newPage();
      await next.goto(base+'/?mode=range');await next.locator('.guide-entry').waitFor();
      assert.equal(await next.locator('.release-notice').count(),0,'No repeat in a new tab');
      await context.close();
    }
    {
      const {context,page,notice}=await pageFor(browser,390,false);
      await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+1000));
      await page.goto(base+'/');await page.bringToFront();await notice.waitFor();
      await page.locator('html[data-page-ready="true"]').waitFor();
      const position=await page.evaluate(()=>({focus:document.activeElement?.id||document.activeElement?.tagName,x:scrollX,y:scrollY}));
      assert(!(await page.locator('.guide-dialog').isVisible()),'The tutorial waits for the notice');
      await page.clock.runFor(4999);assert(await notice.isVisible(),'Does not close before five seconds');
      await page.clock.runFor(1);await notice.waitFor({state:'detached'});
      await page.clock.runFor(1799);assert(!(await page.locator('.guide-dialog').isVisible()),'The tutorial waits for an idle moment after the notice');
      await page.clock.runFor(1);
      await page.locator('.guide-dialog[open]').waitFor();
      assert.deepEqual(await page.evaluate(()=>({focus:document.activeElement?.id||document.activeElement?.tagName,x:scrollX,y:scrollY})),position,'Automatic onboarding preserves focus and scroll');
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
      await page.locator('#account-dialog[open]').waitFor();
      assert(await notice.isVisible(),'A background notice does not delay the requested account action');
      await page.waitForFunction(()=>document.querySelector('.release-notice')?.dataset.paused==='true');
      await page.keyboard.press('Escape');await page.locator('#account-dialog').waitFor({state:'hidden'});
      assert(await notice.isVisible(),'The notice stays available after editing');
      await notice.getByRole('button',{name:'关闭更新提示'}).click();await notice.waitFor({state:'detached'});
      await context.close();
    }
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({non_modal:true,focus_preserved:true,manual_close:true,five_second_auto_close:true,once_per_browser_version:true,previous_version_seen:true,all_three_entry_pages:true,new_tab_no_repeat:true,tutorial_idle_delay:true,existing_account:true,account_link:true,desktop_mobile_320:true,large_text:true}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
