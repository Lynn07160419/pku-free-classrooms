// Requires the optional browser assets and personal_fixture_server.py --image-import.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_PERSONAL_TEST_URL||'http://127.0.0.1:8879';
const out='.runtime/ocr-research/qa';fs.mkdirSync(out,{recursive:true});
const image='tests/fixtures/timetable-import.png';
async function recognize(page,file=image){
  await page.locator('#course-image').setInputFiles(file);
  await page.waitForFunction(()=>document.getElementById('import-review').getAttribute('aria-busy')==='false'&&(document.querySelectorAll('.import-course').length===5||document.getElementById('import-error').textContent),null,{timeout:120000});
  assert.equal(await page.locator('#import-error').innerText(),'');
  assert.equal(await page.locator('.import-course').count(),5);
}
async function adjacentFixture(page){
  // Synthetic, period-by-period export. The first course should merge; the
  // other two change room or teaching weeks and must remain separate.
  const data=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=900;canvas.height=380;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,900,380);
    ctx.fillStyle='#222';ctx.font='24px sans-serif';ctx.textBaseline='middle';ctx.textAlign='center';
    for(const [i,day] of ['周一','周二','周三'].entries())ctx.fillText(day,270+i*240,45);
    for(const [i,period] of ['第10节','第11节'].entries())ctx.fillText(period,75,145+i*150);
    const cells=[['社会研究','理教102','1-16周'],['物理实验','二教201','1-16周'],['文学阅读','文史301','1-8周'],
      ['社会研究','理教102','1-16周'],['物理实验','二教202','1-16周'],['文学阅读','文史301','9-16周']];
    ctx.textAlign='left';
    cells.forEach((lines,i)=>{const x=150+(i%3)*240,y=70+Math.floor(i/3)*150;
      ctx.fillStyle='#edf5fb';ctx.fillRect(x+1,y+1,238,148);ctx.fillStyle='#222';
      lines.forEach((text,j)=>ctx.fillText(text,x+16,y+36+j*36));
    });
    ctx.strokeStyle='#aaa';ctx.lineWidth=2;ctx.beginPath();
    for(const y of [70,220,370]){ctx.moveTo(0,y);ctx.lineTo(870,y);}
    for(const x of [0,150,390,630,870]){ctx.moveTo(x,10);ctx.lineTo(x,370);}ctx.stroke();
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return {name:'adjacent-periods.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')};
}
async function confirm(page){await page.locator('#import-semester').fill('2026-09-07');await page.locator('#confirm-import').click();}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});const errors=[];
  try{
    for(const width of [1440,390,320]){
      const context=await browser.newContext({viewport:{width,height:width>760?1000:844},reducedMotion:'reduce'});
      await context.addInitScript(()=>{localStorage.setItem('xushi-guide:done','seen');localStorage.setItem('quna:release:2026-11-17-capacity-mobile','seen');});
      const page=await context.newPage(),requests=[];page.on('pageerror',e=>errors.push(e.message));
      page.on('request',r=>requests.push({url:r.url(),method:r.method(),size:r.postData()?.length||0}));
      await page.goto(base+'/my/');await page.locator('[data-auth="register"]').click();
      await page.locator('#username').fill('image_'+width+'_'+Date.now().toString(36));await page.locator('#auth-password').fill('image-test-password');
      await page.locator('#register-recovery-fields select').selectOption('hometown');await page.locator('#register-recovery-fields [name="answer"]').fill('青禾');
      await page.locator('#auth-submit').click();await page.locator('#add-course').waitFor({state:'visible'});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:`${out}/toolbar-${width}.png`});
      await page.locator('#add-course').click();
      assert.equal(await page.locator('#import-image small').innerText(),'正在测试中，欢迎反馈');
      await page.locator('#import-image').click();
      assert.equal(await page.locator('.import-beta').innerText(),'正在测试中，欢迎反馈');
      const start=requests.length;
      const started=Date.now();await recognize(page);const elapsed=Date.now()-started;
      const rows=await page.locator('.import-course').evaluateAll(items=>items.map(item=>Object.fromEntries([...item.querySelectorAll('[name]')].map(el=>[el.name,el.value]))));
      assert.deepEqual(rows.map(x=>x.title),['高等数学','中国文学','体育','大学英语','计算机基础']);
      assert.equal(rows[0].room,'203');assert.equal(rows[2].place,'邱德拔');assert.equal(rows[3].parity,'even');assert.equal(rows[4].parity,'odd');
      const recognitionRequests=requests.slice(start);
      assert(recognitionRequests.every(x=>x.method==='GET'),'No image POST during recognition');
      assert(recognitionRequests.every(x=>x.url.startsWith(base)||x.url.startsWith('blob:'+base)),'No third-party request');
      assert.equal((await (await page.request.get(base+'/api/me/courses')).json()).courses.length,0,'Recognition alone must not save courses');
      await page.locator('#confirm-import').click();assert.match(await page.locator('#import-error').innerText(),/周一/);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'import-semester');
      await page.locator('#import-semester').fill('2026-09-08');await page.locator('#confirm-import').click();assert.match(await page.locator('#import-error').innerText(),/周一/);
      await page.locator('#import-semester').fill('2026-09-07');
      const room=page.locator('.import-course').first().locator('[name=room]');await room.fill('');await page.locator('#confirm-import').click();assert.match(await page.locator('#import-error').innerText(),/教室号/);await room.fill('203');
      assert.equal(await page.locator('#confirm-import').innerText(),'导入 5 门课程');
      assert(await page.locator('#confirm-import').isEnabled(),'Editing a valid field keeps import available');
      if(width===1440){
        // The initialized browser engine continues without any network connection.
        await context.setOffline(true);await recognize(page);await context.setOffline(false);
        let fail=true;await page.route('**/api/me/import/courses',r=>{if(fail){fail=false;return r.fulfill({status:503,json:{error:'临时保存失败'}});}return r.continue();});
        await confirm(page);await page.waitForFunction(()=>document.getElementById('import-error').textContent==='临时保存失败');
        assert.equal(await page.locator('.import-course').count(),5,'Failure preserves all reviewed rows');
      }
      await page.locator('.course-import-body').evaluate(e=>e.scrollTop=0);
      assert(await page.locator('.course-import-body').evaluate(e=>e.scrollWidth<=e.clientWidth),'No horizontal scroll in the editor');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:`${out}/review-${width}.png`});
      if(width===320){
        await page.evaluate(()=>document.documentElement.style.fontSize='200%');
        assert(await page.locator('.course-import-body').evaluate(e=>e.scrollWidth<=e.clientWidth),'Enlarged text reflows');
        await page.screenshot({path:`${out}/review-320-large.png`});await page.evaluate(()=>document.documentElement.style.fontSize='');
      }
      await confirm(page);await page.locator('#course-import-dialog').waitFor({state:'hidden'});
      const saved=(await (await page.request.get(base+'/api/me/courses')).json()).courses;assert.equal(saved.length,5);
      assert.equal(saved.find(c=>c.title==='大学英语').start_date,'2026-09-17');
      assert.equal(saved.find(c=>c.title==='计算机基础').recurrence.until,'2026-12-18');
      assert.equal(saved.find(c=>c.title==='体育').room,'');
      await page.screenshot({path:`${out}/saved-${width}.png`});
      if(width===1440){
        await page.locator('#add-course').click();await page.locator('#import-image').click();
        assert.equal(await page.locator('.import-select:disabled').count(),5,'Reopening keeps already-saved rows out of the next batch');
        assert(await page.locator('#confirm-import').isHidden());
        await recognize(page);await confirm(page);await page.locator('#course-import-dialog').waitFor({state:'hidden'});
        assert.match(await page.locator('#notice').innerText(),/跳过 5 条/);
        assert.equal((await (await page.request.get(base+'/api/me/courses')).json()).courses.length,5);
      }
      await page.locator('#add-course').click();await page.locator('#import-image').click();
      const fixture=await adjacentFixture(page),mergeRequestStart=requests.length;
      await recognize(page,fixture);
      const combined=await page.locator('.import-course').evaluateAll(items=>items.map(item=>Object.fromEntries([...item.querySelectorAll('[name]')].map(el=>[el.name,el.value]))));
      assert.deepEqual(combined.map(c=>[c.title,c.start_time,c.end_time,c.room,c.weeks]),[
        ['社会研究','18:40','20:30','102','1-16'],['物理实验','18:40','19:30','201','1-16'],['物理实验','19:40','20:30','202','1-16'],
        ['文学阅读','18:40','19:30','301','1-8'],['文学阅读','19:40','20:30','301','9-16']]);
      assert(requests.slice(mergeRequestStart).every(r=>r.method==='GET'&&(r.url.startsWith(base)||r.url.startsWith('blob:'+base))));
      assert(await page.locator('.course-import-body').evaluate(e=>e.scrollWidth<=e.clientWidth));
      await page.screenshot({path:`${out}/merged-${width}.png`});
      await confirm(page);await page.locator('#course-import-dialog').waitFor({state:'hidden'});
      const mergedSaved=(await (await page.request.get(base+'/api/me/courses')).json()).courses.filter(c=>c.title==='社会研究');
      assert.equal(mergedSaved.length,1);assert.equal(mergedSaved[0].start_time,'18:40');assert.equal(mergedSaved[0].end_time,'20:30');
      console.log(JSON.stringify({width,recognized:rows.length,ms:elapsed,imageUploads:0}));await context.close();
    }
    assert.deepEqual(errors,[]);console.log('Browser OCR, offline recognition, review, atomic import and responsive layout passed');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
