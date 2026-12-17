// Use tests/personal_fixture_server.py --image-import. No feedback is sent.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
const {clickPlace}=require('./experience-controls.cjs');
const base=process.env.PKU_PERSONAL_TEST_URL||'http://127.0.0.1:8879';
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname));

// Exercise both event orders, including keyboards that never send a final input.
async function begin(field,text){
  await field.focus();
  await field.evaluate((el,text)=>{
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    el.value=text;
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
  },text);
}
async function commit(field,text,extraInput=false){
  await field.evaluate((el,[text,extraInput])=>{
    el.value=text;
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
    el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:text}));
    if(extraInput)el.dispatchEvent(new InputEvent('input',{bubbles:true}));
  },[text,extraInput]);
}
async function checkCandidateKeys(field){
  assert(await field.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{
    key:'Enter',bubbles:true,isComposing:true,cancelable:true
  }))));
  await field.press('Escape');
}
async function checkPendingSubmit(field){
  assert(await field.evaluate(el=>{
    let reached=false;
    const mark=()=>{reached=true;};
    el.form.addEventListener('submit',mark);
    el.form.requestSubmit();
    el.form.removeEventListener('submit',mark);
    return !reached;
  }));
}
async function check(browser,width){
  const mobile=width<760;
  const ctx=await browser.newContext({viewport:{width,height:844},isMobile:mobile,hasTouch:mobile,
    locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  await ctx.addInitScript(()=>localStorage.setItem('xushi-guide:done','seen'));
  const p=await ctx.newPage(),errors=[],previews=[],feedback=[];
  p.setDefaultTimeout(6000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.clock.setFixedTime(new Date('2026-11-05T09:00:00+08:00'));
  await p.route('**/api/feedback/session',r=>r.fulfill({json:{csrf:'local'}}));
  await p.route('**/api/feedback',r=>{feedback.push(r.request().postDataJSON());return r.fulfill({json:{ok:true,id:1}});});
  p.on('request',r=>{if(r.url().endsWith('/api/me/courses/preview'))previews.push(r.postDataJSON());});
  await p.goto(base+'/');
  await p.locator('#start').locator('..').locator('.web-trigger').click();
  const time=p.locator('.picker-time-entry input');
  await begin(time,'1234');await checkCandidateKeys(time);
  assert(await time.isVisible());
  await commit(time,'１３：２５');await time.press('Enter');
  assert.equal(await p.locator('#start').inputValue(),'13:25');

  await p.locator('footer [data-open-feedback]').click();
  const draft=()=>p.evaluate(()=>JSON.parse(sessionStorage.getItem('quna:feedback-draft')||'{}'));
  const message=p.locator('#feedback-message'),contact=p.locator('#feedback-contact');
  await message.fill('反馈');await begin(message,'shouji');
  assert.equal((await draft()).message,'反馈');
  await commit(message,'手机\n反馈');
  if(browser.browserType().name()==='chromium'){
    // Native Enter can dispatch change and implicit submit BEFORE compositionend.
    const ime=await ctx.newCDPSession(p);
    await contact.focus();
    await ime.send('Input.imeSetComposition',{text:'tongxue',selectionStart:7,selectionEnd:7});
    await p.keyboard.press('Enter');await p.keyboard.press('Escape');
    assert(await contact.isVisible());assert.equal((await draft()).contact,'');
    await ime.send('Input.insertText',{text:'同学'});await ime.detach();
  }else{
    await begin(contact,'tongxue');await checkPendingSubmit(contact);
    assert.equal((await draft()).contact,'');
    await commit(contact,'同学',true);
  }
  assert.deepEqual(await draft(),{message:'手机\n反馈',contact:'同学',attachments:0});
  await p.locator('#feedback-submit').click();await p.locator('.feedback-success').waitFor();
  assert.equal(feedback.length,1);assert.equal(feedback[0].message,'手机\n反馈');assert.equal(feedback[0].contact,'同学');
  assert.deepEqual(await draft(),{});

  await p.goto(base+'/my/');await p.locator('[data-auth=register]').click();
  await p.locator('#username').fill('ime_'+width+'_'+Date.now().toString(36));
  await p.locator('#auth-password').fill('local-fixture-123');
  const fields=p.locator('#register-recovery-fields');
  await fields.locator('select').selectOption('custom');
  const question=fields.locator('[name=custom_question]'),answer=fields.locator('[name=answer]');
  await begin(question,'difang');await commit(question,'喜欢的地方');
  await begin(answer,'hupan');await checkPendingSubmit(answer);await commit(answer,'湖畔');
  await p.locator('#auth-submit').click();
  await p.locator('#add-course').click();await p.locator('#manual-course').click();
  await p.locator('#weekdays input[value="3"]').check();await p.locator('[data-period="2"]').click();
  await clickPlace(p,'[data-building="一教"]');
  const room=p.locator('#course-room'),title=p.locator('#course-title');
  await begin(room,'jieti');await p.waitForTimeout(220);
  assert.equal(previews.length,0,'Do not preview pinyin even after the preview debounce');
  await commit(room,'阶梯',true);
  await p.waitForFunction(()=>document.querySelector('#course-form').getAttribute('aria-busy')==='false');
  assert.deepEqual(previews.map(item=>item.room),['阶梯']);
  await clickPlace(p,'[data-building="其他地点"]');
  const place=p.locator('#course-place');
  await begin(place,'jiangtang');await commit(place,'讲堂');
  await begin(title,'shehui');await checkPendingSubmit(title);await commit(title,'社会学');
  await p.locator('#save-course').click();await p.locator('#course-dialog').waitFor({state:'hidden'});
  const saved=(await (await p.request.get(base+'/api/me/courses')).json()).courses;
  assert.deepEqual(saved.map(c=>[c.title,c.room,c.place]),[['社会学','阶梯','讲堂']]);

  await p.locator('#add-course').click();await p.locator('#import-table').click();
  await p.locator('#course-table').setInputFiles({name:'test.csv',mimeType:'text/csv',
    buffer:Buffer.from('课程名称,星期,开始时间,结束时间,地点,教室号,周数\n旧课,周一,10:10,12:00,三教,302,1-16\n课程二,周四,10:10,12:00,三教,302,1-16')});
  const names=p.locator('.import-row-caption'),first=p.locator('.import-course').first(),edit=first.locator('[name=title]');
  await edit.waitFor();
  const unchanged=await names.nth(1).evaluateHandle(el=>el.firstChild);
  await begin(edit,'shuxue');assert.match(await names.first().innerText(),/^旧课/);
  await commit(edit,'数学',true);assert.match(await names.first().innerText(),/^数学/);
  assert(await unchanged.evaluate(node=>node.isConnected),'Editing the first row rewrote a different row');
  await edit.evaluate(el=>{el.value='数学分析';el.dispatchEvent(new Event('change',{bubbles:true}));});
  assert.match(await names.first().innerText(),/^数学分析/);
  await first.locator('.import-select').uncheck();assert.match(await p.locator('#confirm-import').innerText(),/1 门/);
  assert.deepEqual(errors,[]);
  await ctx.close();
  console.log(browser.browserType().name(),width,'time, feedback, registration, course save and import OK');
}
(async()=>{
  const b=await (process.env.PKU_BROWSER_CHANNEL==='webkit'?webkit.launch():chromium.launch({channel:'chrome'}));
  try{for(const w of [390,320,1440])await check(b,w);}finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
