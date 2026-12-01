const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const XLSX=require('../site/dist/vendor/sheetjs/xlsx.full.min.js');
const base=process.env.PKU_PERSONAL_TEST_URL||'http://127.0.0.1:8879';
const out='.runtime/table-import-qa';fs.mkdirSync(out,{recursive:true});
const columns=['课程名称','星期','开始时间','结束时间','地点','教室号','周数','单双周'];
const list=[columns,['高等数学','周一',8/24,(9*60+50)/1440,'理教','203','1-16','单周'],['体育','周三','13:00','14:50','邱德拔','','1-16','每周'],['大学英语','周四','10:10','12:00','三教','302','1-16','双周']];
function workbook(type='xlsx'){
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['说明：选择课程或周课表工作表']]),'说明');
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(list),'课程');
  const grid=XLSX.utils.aoa_to_sheet([['节次','周一','周二','周三'],['第1节','高等数学\n理教203\n1-16周(单周)','',''],['第2节','','体育\n邱德拔\n1-16周',''],['第3-4节','','','大学英语\n三教302\n1-16周(双周)']]);
  grid['!merges']=[{s:{r:1,c:1},e:{r:2,c:1}}];XLSX.utils.book_append_sheet(book,grid,'周课表');
  return {name:type==='xlsx'?'测试课表.xlsx':'测试课表.xls',mimeType:'application/octet-stream',buffer:Buffer.from(XLSX.write(book,{type:'buffer',bookType:type}))};
}
async function openTable(page){
  await page.locator('#add-course').click();
  await page.locator('#import-table').click();
  assert.equal(await page.locator('.import-beta').innerText(),'正在测试中，欢迎反馈');
}
async function load(page,file){
  await page.locator('#course-table').setInputFiles(file);
  await page.waitForFunction(name=>document.getElementById('import-review').getAttribute('aria-busy')==='false'&&(document.getElementById('import-error').textContent||(document.getElementById('import-file-name').textContent===name&&document.querySelectorAll('.import-course').length>0)),file.name);
  assert.equal(await page.locator('#import-error').innerText(),'');
}
async function confirm(page){await page.locator('#import-semester').fill('2026-09-07');await page.locator('#confirm-import').click();}
async function close(page){
  const count=await page.locator('.import-course').count();
  await page.locator('#import-close').click();await page.locator('#course-import-dialog').waitFor({state:'hidden'});
  assert.equal(await page.locator('.import-course').count(),count,'Closing retains the in-memory draft');
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true}),errors=[];
  try{
    for(const width of [1440,390,320]){
      const context=await browser.newContext({viewport:{width,height:width>760?1000:844},reducedMotion:'reduce'});
      await context.addInitScript(()=>{localStorage.setItem('xushi-guide:done','seen');localStorage.setItem('quna:release:2026-11-17-capacity-mobile','seen');});
      const page=await context.newPage(),requests=[];page.on('pageerror',e=>errors.push(e.message));
      page.on('request',r=>requests.push({url:r.url(),method:r.method(),size:r.postData()?.length||0}));
      await page.goto(base+'/my/');await page.locator('[data-auth=register]').click();
      await page.locator('#username').fill('table_'+width+'_'+Date.now().toString(36));await page.locator('#auth-password').fill('table-test-password');
      await page.locator('#register-recovery-fields select').selectOption('hometown');await page.locator('#register-recovery-fields [name=answer]').fill('青禾');
      await page.locator('#auth-submit').click();await page.locator('#add-course').waitFor({state:'visible'});
      assert.equal(await page.locator('#import-image').isVisible(),false,'No second import button in the toolbar');
      await page.locator('#add-course').click();assert.equal(await page.locator('.course-entry-options button').count(),3);
      await page.screenshot({path:`${out}/chooser-${width}.png`});
      await page.locator('#manual-course').click();await page.locator('#course-dialog').waitFor({state:'visible'});
      await page.locator('#course-dialog .close-dialog').click();
      await openTable(page);const requestStart=requests.length;
      await load(page,workbook());
      assert.equal(await page.locator('#import-sheet').inputValue(),'1','Find the first usable sheet');
      assert.equal(await page.locator('.import-course').count(),3);
      assert.equal(await page.locator('.import-course').first().locator('[name=start_time]').inputValue(),'08:00');
      assert.equal(await page.locator('.import-course').first().locator('[name=parity]').inputValue(),'odd');
      await page.locator('.import-course').first().locator('[name=title]').fill('高等数学（核对）');
      await page.locator('#import-sheet').selectOption('2');
      assert.equal(await page.locator('.import-course').first().locator('[name=end_time]').inputValue(),'09:50','Merged cells span both periods');
      await page.locator('#import-sheet').selectOption('0');assert.match(await page.locator('#import-error').innerText(),/表头/);
      assert.equal(await page.locator('#confirm-import').isVisible(),false);
      await page.locator('#import-sheet').selectOption('1');
      assert.equal(await page.locator('.import-course').first().locator('[name=title]').inputValue(),'高等数学（核对）','Sheet changes preserve edits');
      await close(page);await openTable(page);
      assert.equal(await page.locator('.import-course').first().locator('[name=title]').inputValue(),'高等数学（核对）','Reopening retains reviewed fields');
      assert.equal(await page.locator('#import-sheet').inputValue(),'1');
      await page.locator('.import-course').first().locator('[name=title]').fill('高等数学');
      assert(requests.slice(requestStart).every(r=>r.method==='GET'&&r.url.startsWith(base)),'Only same-origin public assets fetched');
      assert.equal((await (await page.request.get(base+'/api/me/courses')).json()).courses.length,0,'Reading never saves');
      await page.locator('#confirm-import').click();assert.equal(await page.evaluate(()=>document.activeElement.id),'import-semester');
      await page.locator('#import-semester').fill('2026-09-07');
      const day=page.locator('.import-course').first().locator('[name=weekday]');await day.selectOption('');await page.locator('#confirm-import').click();
      assert.match(await page.locator('#import-error').innerText(),/周几/);assert.equal(await day.inputValue(),'');await day.selectOption('0');
      assert.equal(await page.locator('#confirm-import').innerText(),'导入 3 门课程');
      assert(await page.locator('#confirm-import').isEnabled(),'Validated selections can be imported directly');
      if(width===1440){
        let failed=false;await page.route('**/api/me/import/courses',route=>{if(!failed){failed=true;return route.fulfill({status:503,json:{error:'临时保存失败'}});}return route.continue();});
        await confirm(page);await page.waitForFunction(()=>document.getElementById('import-error').textContent==='临时保存失败');
        assert.equal(await page.locator('.import-course').count(),3);
      }
      await page.locator('.course-import-body').evaluate(e=>e.scrollTop=0);
      assert(await page.locator('.course-import-body').evaluate(e=>e.scrollWidth<=e.clientWidth));
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:`${out}/review-${width}.png`});
      if(width===320){
        await page.evaluate(()=>document.documentElement.style.fontSize='200%');
        assert(await page.locator('.course-import-body').evaluate(e=>e.scrollWidth<=e.clientWidth));
        await page.screenshot({path:`${out}/review-320-large.png`});await page.evaluate(()=>document.documentElement.style.fontSize='');
      }
      await confirm(page);await page.locator('#course-import-dialog').waitFor({state:'hidden'});
      const saved=(await (await page.request.get(base+'/api/me/courses')).json()).courses;
      assert.equal(saved.length,3);assert.equal(saved.find(c=>c.title==='大学英语').start_date,'2026-09-17');assert.equal(saved.find(c=>c.title==='体育').room,'');
      if(width===1440){
        await openTable(page);
        assert.equal(await page.locator('.import-select:disabled').count(),3,'Saved rows remain marked when the draft reopens');
        assert(await page.locator('#confirm-import').isHidden());
        await load(page,workbook('biff8'));await confirm(page);await page.locator('#course-import-dialog').waitFor({state:'hidden'});
        assert.match(await page.locator('#notice').innerText(),/跳过 3 条/);
        await openTable(page);
        const csv=fs.readFileSync('site/dist/downloads/course-template.csv');
        await load(page,{name:'课程.csv',mimeType:'text/csv',buffer:csv});assert.equal(await page.locator('.import-course').count(),3);await close(page);
        await openTable(page);const corrupt={name:'损坏.xlsx',mimeType:'application/octet-stream',buffer:Buffer.from([0x50,0x4b,0x03,0x04,0,0])};
        await page.locator('#course-table').setInputFiles(corrupt);await page.waitForFunction(()=>document.getElementById('import-error').textContent);
        assert.match(await page.locator('#import-error').innerText(),/无法读取/);
        assert.equal(await page.locator('#import-file-name').innerText(),'课程.csv','Failed replacement retains the accepted filename');
        assert.equal(await page.locator('.import-course').count(),3,'Failed replacement retains the previous review');
        await load(page,{name:'重试.csv',mimeType:'text/csv',buffer:csv});await close(page);
        const gb=Buffer.from('课程名称,星期,节次,地点,教室号,周数\n中文课程,周二,3-4,一教,101,1-16');
        await openTable(page);await load(page,{name:'课程.csv',mimeType:'text/csv',buffer:gb});
        assert.equal(await page.locator('.import-course').first().locator('[name=title]').inputValue(),'中文课程');
        await page.locator('#import-back').click();await page.locator('#course-entry-dialog').waitFor({state:'visible'});await page.locator('#manual-course').click();
        await page.locator('#course-dialog .close-dialog').click();
        await openTable(page);
        assert.equal(await page.locator('.import-course').first().locator('[name=title]').inputValue(),'中文课程','Changing entry method retains the table draft');
        await close(page);
      }
      console.log(JSON.stringify({width,imported:saved.length,format:'xlsx',fileUploads:0}));await context.close();
    }
    assert.deepEqual(errors,[]);console.log('Entry chooser, XLSX/XLS/CSV, multi-sheet review, validation, retry and responsive layout passed');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
