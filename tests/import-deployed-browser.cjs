// Exercise the deployed JS, workers and models without writing production data.
// All authenticated API calls are intercepted; public data and assets are real.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const XLSX=require('../site/dist/vendor/sheetjs/xlsx.full.min.js');
const base=process.env.PKU_SITE_URL||'http://127.0.0.1:8879';
const out=process.env.PKU_IMPORT_OUT||'.runtime/import-release/browser';
const columns=['课程名称','星期','开始时间','结束时间','地点','教室号','周数','单双周'];
const values=[columns,['导入验收','周一','08:00','09:50','一教','101','1-16','每周']];
const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(values),'课程');
const xlsx={name:'课程.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(XLSX.write(book,{type:'array',bookType:'xlsx'}))};
const csv={name:'课程.csv',mimeType:'text/csv',buffer:Buffer.from('\ufeff'+XLSX.utils.sheet_to_csv(book.Sheets['课程']))};
async function review(page,count){
  await page.waitForFunction(n=>document.getElementById('import-review').getAttribute('aria-busy')==='false'&&(document.querySelectorAll('.import-course').length===n||document.getElementById('import-error').textContent),count,{timeout:180000});
  assert.equal(await page.locator('#import-error').innerText(),'');
  assert.equal(await page.locator('.import-course').count(),count);
}
(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),errors=[];
  await context.addInitScript(()=>{localStorage.setItem('xushi-guide:done','seen');localStorage.setItem('quna:release:2026-11-17-capacity-mobile','seen');});
  try{
    const publicProfile=await context.request.get(base+'/api/auth/session');
    assert.equal(publicProfile.status(),200);
    const actual=await publicProfile.json();
    assert.equal(actual.features?.course_image_import,true,'The real server enables imports');
    assert.equal(actual.user,null);
    const denied=await context.request.post(base+'/api/me/import/courses',{data:{courses:[]},headers:{Origin:base,'X-CSRF-Token':actual.csrf}});
    assert.equal(denied.status(),401,'Anonymous visitors cannot import');
    for(const width of [1440,390]){
      const page=await context.newPage();await page.setViewportSize({width,height:width===1440?1000:844});
      page.on('pageerror',error=>errors.push(error.message));
      const requests=[],batches=[];
      page.on('request',request=>requests.push({url:request.url(),method:request.method()}));
      const profile={user:{username:'deployment-fixture',revision:1,has_recovery_question:true},csrf:'test-fixture',features:{course_image_import:true},preferences:{proximity:'balanced',study_choices:{}}};
      await page.route('**/api/auth/**',route=>route.fulfill({json:profile}));
      await page.route('**/api/me**',route=>{
        const request=route.request(),url=new URL(request.url());
        if(url.pathname==='/api/me/import/courses'){
          const courses=request.postDataJSON().courses;batches.push(courses);
          return route.fulfill({json:{imported:courses.length,skipped:0,ids:courses.map((_,i)=>'fixture-'+i),first_date:courses[0].start_date}});
        }
        if(request.method()!=='GET')throw Error('Unexpected personal write: '+url.pathname);
        return route.fulfill({json:{...profile,courses:[],events:[]}});
      });
      await page.goto(base+'/my/');await page.locator('#add-course').click();
      for(const selector of ['#import-image small','#import-table small'])assert.equal(await page.locator(selector).innerText(),'正在测试中，欢迎反馈');
      await page.screenshot({path:`${out}/choices-${width}.png`});
      await page.locator('#import-image').click();assert.equal(await page.locator('.import-beta').innerText(),'正在测试中，欢迎反馈');
      const start=requests.length;
      await page.locator('#course-image').setInputFiles('tests/fixtures/timetable-import.png');await review(page,5);
      assert(requests.slice(start).every(r=>r.method==='GET'&&(r.url.startsWith(base)||r.url.startsWith('blob:'+base))),'OCR stays on origin and uploads nothing');
      await page.screenshot({path:`${out}/screenshot-${width}.png`});
      await page.locator('#import-semester').fill('2026-09-07');await page.locator('#confirm-import').click();
      await page.locator('#course-import-dialog').waitFor({state:'hidden'});
      assert.equal(batches[0].length,5);assert.equal(batches[0][0].title,'高等数学');
      await page.locator('#add-course').click();await page.locator('#import-image').click();
      assert.equal(await page.locator('.import-select:disabled').count(),5);
      assert(await page.locator('#confirm-import').isHidden());
      await page.locator('#import-close').click();await page.locator('#course-import-dialog').waitFor({state:'hidden'});
      assert.equal(batches.length,1,'Reviewing saved rows does not submit another batch');
      for(const file of [xlsx,csv]){
        await page.locator('#add-course').click();await page.locator('#import-table').click();
        assert.equal(await page.locator('.import-beta').innerText(),'正在测试中，欢迎反馈');
        const before=requests.length;
        await page.locator('#course-table').setInputFiles(file);await review(page,1);
        assert.equal(await page.locator('.import-course [name=title]').inputValue(),'导入验收');
        assert.equal(await page.locator('.import-course [name=room]').inputValue(),'101');
        assert(requests.slice(before).every(r=>r.method==='GET'&&r.url.startsWith(base)),'Spreadsheet parsing sends no file');
        assert(await page.locator('.course-import-body').evaluate(e=>e.scrollWidth<=e.clientWidth));
        await page.screenshot({path:`${out}/${file.name.endsWith('.csv')?'csv':'excel'}-${width}.png`});
        await page.locator('#import-semester').fill('2026-09-07');await page.locator('#confirm-import').click();
        await page.locator('#course-import-dialog').waitFor({state:'hidden'});
      }
      assert.equal(batches.length,3);assert(batches.slice(1).every(batch=>batch.length===1&&batch[0].end_time==='09:50'));
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      console.log(JSON.stringify({width,ocr:true,xlsx:true,csv:true,beta_labels:true,file_uploads:0,production_course_writes:0}));
      await page.close();
    }
    assert.deepEqual(errors,[]);
  }finally{await context.close();await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
