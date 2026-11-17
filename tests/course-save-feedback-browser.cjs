// Exercise missing-field feedback and first-course recommendations in an isolated DB.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const {clickPlace,showRecurrence}=require('./experience-controls.cjs');
const base=process.env.PKU_PERSONAL_TEST_URL||'http://127.0.0.1:8794';
const out='.runtime/course-save-feedback/qa';
const errors=[];
let serial=0;
async function fresh(browser,width=390){
  const context=await browser.newContext({viewport:{width,height:width>760?1000:844},reducedMotion:'reduce'});
  await context.addInitScript(()=>{
    localStorage.setItem('xushi-guide:done','seen');
    localStorage.setItem('quna:release:2026-11-17-capacity-mobile','seen');
    const D=Date;globalThis.Date=class extends D{constructor(...args){super(...(args.length?args:['2026-11-05T09:00:00+08:00']));}static now(){return new D('2026-11-05T09:00:00+08:00').getTime();}};
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/my/');await page.locator('[data-auth="register"]').click();
  await page.locator('#username').fill('save_'+Date.now().toString(36)+'_'+serial++);
  await page.locator('#auth-password').fill('local-save-feedback-test');
  await page.locator('#register-recovery-fields select').selectOption('hometown');
  await page.locator('#register-recovery-fields [name="answer"]').fill('青禾');
  const registration=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/auth/register');
  await page.locator('#auth-submit').click();
  const response=await registration;assert(response.ok(),JSON.stringify(await response.json()));
  await page.locator('#timetable').waitFor({state:'visible'});
  return {context,page};
}
async function fillCourse(page,day=null){
  await page.locator('[data-choice-for="start-status"] [data-value="started"]').click();
  if(day!==null)await page.locator(`#weekdays input[value="${day}"]`).check();
  await page.locator('[data-period="2"]').click();await page.locator('[data-period="3"]').click();
  await clickPlace(page,'[data-building="一教"]');await page.locator('#course-room').fill('107');
  await page.locator('#course-title').fill('第一门课程');
}
async function save(page){
  await page.locator('#save-course').click();await page.locator('#course-dialog').waitFor({state:'hidden'});
}
(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const width of [1440,390,320]){
      const {page,context}=await fresh(browser,width);let saves=0;
      page.on('request',r=>{if(new URL(r.url()).pathname==='/api/me/courses'&&r.method()==='POST')saves++;});
      await page.locator('#add-course').click();
      assert(!(await page.locator('#save-course').isDisabled()));
      await page.locator('#save-course').click();
      assert.match(await page.locator('#course-validation').innerText(),/是否已开始/);
      assert(await page.evaluate(()=>!!document.activeElement.closest('#start-status-label')));
      await fillCourse(page);
      await page.locator('#save-course').click();
      assert.match(await page.locator('#course-validation').innerText(),/请选择周几上课/);
      assert(await page.evaluate(()=>!!document.activeElement.closest('#weekdays')));
      assert.equal(saves,0);
      const position=await page.locator('#course-validation').boundingBox();
      const body=await page.locator('.course-form-body').boundingBox();
      assert(position.y>=body.y&&position.y+position.height<=body.y+body.height,'Error is visible in the form scroll area');
      await page.screenshot({path:`${out}/weekday-required-${width}.png`});
      if(width===390){
        let reject=true;
        await page.route('**/api/me/courses/preview',r=>{
          if(reject){reject=false;return r.fulfill({status:503,json:{error:'日期检查暂时不可用，请重试'}});}
          return r.continue();
        });
      }
      await page.locator('#weekdays input[value="3"]').check();
      if(width===1440){
        await showRecurrence(page);await page.locator('#interval').fill('0');
        await page.locator('#recurrence-details summary').click();await page.locator('#save-course').click();
        assert.match(await page.locator('#course-validation').innerText(),/重复间隔/);
        assert.notEqual(await page.locator('#recurrence-details').getAttribute('open'),null);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'interval');
        await page.locator('#interval').fill('1');await page.locator('#recurrence-details summary').click();
        let reject=true;
        await page.route('**/api/me/courses',r=>{
          if(r.request().method()==='POST'&&reject){reject=false;return r.fulfill({status:503,json:{error:'保存暂时不可用，请重试'}});}
          return r.continue();
        });
        await page.locator('#save-course').click();
        await page.locator('#course-error').filter({hasText:'保存暂时不可用'}).waitFor();
        assert.equal(await page.locator('#course-room').inputValue(),'107');
        assert(await page.locator('#first-course-result').isHidden());
      }else if(width===390){
        await page.locator('#course-validation').filter({hasText:'日期检查暂时不可用'}).waitFor();
        assert.equal(saves,0);assert(!(await page.locator('#save-course').isDisabled()));
      }
      // Two immediate submissions must still create a single course.
      const before=saves;
      await page.locator('#save-course').evaluate(b=>{b.click();b.click();});
      await page.locator('#course-dialog').waitFor({state:'hidden'});
      await page.locator('#first-course-result').waitFor({state:'visible'});
      assert.equal(saves,before+1);
      assert.equal(await page.locator('#first-course-studies button[data-study]').count(),2);
      assert.match(await page.locator('#first-course-studies').innerText(),/课前自习/);
      assert.match(await page.locator('#first-course-studies').innerText(),/课后自习/);
      assert.match(await page.locator('#first-course-description').innerText(),/第一门课程.*一教 107/);
      assert.equal(await page.locator(width>760?'#week-view':'#agenda-view').getAttribute('aria-pressed'),'true','Saving preserves the chosen view');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:`${out}/first-course-${width}.png`});
      if(width===320){
        await page.evaluate(()=>document.documentElement.style.fontSize='200%');
        assert(await page.locator('#first-course-result').evaluate(e=>e.scrollWidth<=e.clientWidth),'Recommendations reflow with enlarged text');
        await page.screenshot({path:`${out}/first-course-320-large-text.png`});
        await page.evaluate(()=>document.documentElement.style.fontSize='');
      }
      await page.locator('#first-course-studies button').first().click();
      await page.locator('#study-dialog').waitFor({state:'visible'});
      assert(await page.locator('#study-results .study-option').count()>0);
      await page.locator('#study-dialog .close-dialog').click();
      await page.reload();await page.locator('#timetable').waitFor({state:'visible'});
      assert(await page.locator('#first-course-result').isHidden(),'The save result does not reappear on refresh');
      const existing=await (await page.request.get(base+'/api/me/courses')).json();assert.equal(existing.courses.length,1);
      await page.locator('#add-course').click();await fillCourse(page,4);await save(page);
      await page.waitForFunction(()=>document.querySelector('#calendar-date').value==='2026-11-05');
      assert(await page.locator('#first-course-result').isHidden(),'Later courses do not repeat first-course feedback');
      await context.close();
    }
    for(const scenario of ['missing-data','occupied','past-date']){
      const {page,context}=await fresh(browser);
      if(scenario==='occupied'){
        await page.route('**/api/data',async r=>{
          const response=await r.fetch(),json=await response.json();
          for(const q of json.snapshot.queries)for(const row of q.rows)for(let i=1;i<=12;i++)row['c'+i]='占用';
          await r.fulfill({json});
        });
        await page.reload();await page.locator('#timetable').waitFor({state:'visible'});
      }
      await page.locator('#add-course').click();await fillCourse(page,scenario==='missing-data'?6:3);
      if(scenario==='past-date'){
        await showRecurrence(page);await page.locator('#frequency').selectOption('none');await page.locator('#first-date').fill('2026-10-30');
      }
      await save(page);
      await page.locator('#first-course-result').waitFor({state:'visible'});
      const text=await page.locator('#first-course-studies').innerText();
      assert.match(text,scenario==='missing-data'?/教室数据尚未更新/:scenario==='past-date'?/已过去的日期/:/暂无连续空闲教室/);
      assert.equal(await page.locator('#first-course-studies button[data-study]').count(),0);
      await page.screenshot({path:`${out}/${scenario}.png`});await context.close();
    }
    for(const failure of [false,true]){
      const {page,context}=await fresh(browser);
      let release;const gate=new Promise(resolve=>release=resolve);
      await page.route('**/api/me/courses',async r=>{
        if(r.request().method()!=='POST')return r.continue();
        await gate;
        return failure?r.fulfill({status:503,json:{error:'保存暂时不可用'}}):r.continue();
      });
      await page.locator('#add-course').click();await fillCourse(page,3);
      const request=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/me/courses'&&r.method()==='POST');
      await page.locator('#save-course').click();await request;
      await page.locator('#course-dialog .close-dialog').click();await page.locator('#add-course').click();
      await page.locator('#course-title').fill('另一门尚未保存的课程');
      release();await page.waitForFunction(()=>document.querySelector('#course-form').getAttribute('aria-busy')==='false');
      assert(await page.locator('#course-dialog').isVisible());
      assert.equal(await page.locator('#course-title').inputValue(),'另一门尚未保存的课程');
      assert.equal(await page.locator('#course-error').innerText(),'','Late responses do not overwrite the next draft');
      await context.close();
    }
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({desktop_mobile_320:true,missing_weekday_focus:true,hidden_recurrence_errors:true,preview_retry:true,save_retry:true,double_submit_prevented:true,first_course_recommendations:true,no_data_distinguished:true,refresh_preserves_course:true}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
