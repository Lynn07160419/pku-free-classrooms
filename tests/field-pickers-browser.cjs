const {clickPlace,showRecurrence}=require('./experience-controls.cjs');
// Test page-owned controls and the optional recurrence end, defaulting to forever.
// All account/calendar APIs are fixtures; safe against deployed static files too.
const {returningContext}=require('./returning-visitor.cjs');
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.env.PKU_PICKER_URL||'http://127.0.0.1:8794';
const out=process.env.PKU_PICKER_OUT||'.runtime/field-pickers-qa';
const trigger=(page,id)=>page.locator('#'+id).locator('..').locator('.web-trigger');
async function pick(page,id,value){if(['frequency','repeat-end'].includes(id))await showRecurrence(page);await trigger(page,id).click();await page.locator('.field-picker [data-value="'+value+'"]').click();}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});fs.mkdirSync(out,{recursive:true});
 try{for(const width of [1440,1024,768,393,320])for(const scale of [1,2]){
  const context=await returningContext(browser, {viewport:{width,height:900},ignoreHTTPSErrors:true,hasTouch:width<760});
  const page=await context.newPage(),errors=[],saved=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{const D=Date;globalThis.Date=class extends D{constructor(...a){super(...(a.length?a:['2026-11-06T12:00:00+08:00']));}static now(){return new D('2026-11-06T12:00:00+08:00').getTime();}};HTMLInputElement.prototype.showPicker=function(){throw Error('Native picker must not open');};HTMLSelectElement.prototype.showPicker=function(){throw Error('Native picker must not open');};});
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   const profile={user:{username:'picker-test',revision:1},csrf:'mock',preferences:{proximity:'balanced'}};let json;
   if(path==='/api/access/status')json={enabled:false};
    else if(path==='/api/auth/session')json=profile;
   else if(path==='/api/me/calendar')json={...profile,courses:[],events:[]};
   else if(path==='/api/data')json={snapshot:{queries:[],periods:[]},config:{buildings:{}}};
   else if(path==='/api/collector/status')json={};
   else if(path.endsWith('/preview'))json={dates:['2026-11-12']};
   else if(path==='/api/me/courses'){saved.push(route.request().postDataJSON());json={};}
   else throw Error(path);
   return route.fulfill({json});
  });
  await page.goto(base+'/my/');await page.locator('#add-course').waitFor();
  await page.evaluate(scale=>document.documentElement.style.fontSize=16*scale+'px',scale);
  await trigger(page,'calendar-date').click();await page.locator('.picker-days [data-date="2026-11-12"]').click();
  assert.equal(await page.locator('#calendar-date').inputValue(),'2026-11-12');await page.locator('#today').click();
  await page.waitForFunction(()=>document.querySelector('#calendar-date').value==='2026-11-06');
  assert.match(await trigger(page,'calendar-date').innerText(),/2026\/11\/06/);
  await page.locator('#add-course').click();
  assert.equal(await page.locator('#start-status').inputValue(),'started');
  await page.locator('[data-choice-for="start-status"] [data-value="started"]').click();
  await page.locator('#weekdays input[value="3"]').check();
  await page.locator('[data-period="2"]').click();await page.locator('[data-period="3"]').click();
  await clickPlace(page,'[data-building="地学"]');await page.locator('#course-room').fill('206');
  await pick(page,'frequency','weekly');await showRecurrence(page);await page.locator('#interval').fill('1');
  await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);
  assert.equal(await page.locator('#repeat-end').inputValue(),'forever');
  assert.equal(await page.locator('#repeat-end').getAttribute('required'),null);
  await trigger(page,'repeat-end').click();
  const rect=await page.locator('.field-picker').boundingBox();assert(rect.x>=0&&rect.x+rect.width<=width&&rect.y>=0&&rect.y+rect.height<=900);
  assert.equal(await page.locator('.field-picker [aria-selected=true]').getAttribute('data-value'),'forever');
  await page.screenshot({path:`${out}/repeat-${width}-${scale}.png`});
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);
  await page.locator('#save-course').click();await page.waitForFunction(()=>!document.querySelector('#course-dialog').open);
  assert.equal(saved.length,1);assert.equal(saved[0].recurrence.end,'forever');assert.equal(saved[0].building,'地学');assert.equal(saved[0].room,'206');
  // Scheduled course: a real page calendar, then custom time, no browser picker.
  await page.locator('#add-course').click();await page.locator('[data-choice-for="start-status"] [data-value="scheduled"]').click();
  await trigger(page,'first-date').click();await page.locator('.picker-days [data-date="2026-11-12"]').click();
  assert.equal(await page.locator('#first-date').inputValue(),'2026-11-12');
  assert.equal(await page.locator('#weekdays input[value="3"]').isChecked(),true);
  await page.locator('#toggle-custom-time').click();await trigger(page,'course-start').click();
  await page.locator('.picker-time-grid').filter({visible:true}).getByRole('button',{name:'10',exact:true}).click();
  await page.locator('.picker-time-grid').filter({visible:true}).getByRole('button',{name:'10',exact:true}).click();
  assert.equal(await page.locator('#course-start').inputValue(),'10:10');
  await trigger(page,'course-end').click();await page.getByRole('textbox',{name:'时间，时冒号分'}).fill('1201');await page.locator('.picker-apply').click();
  assert.equal(await page.locator('#course-end').inputValue(),'12:01');
  await clickPlace(page,'[data-building="地学"]');await page.locator('#course-room').fill('206');
  await pick(page,'frequency','weekly');await showRecurrence(page);await page.locator('#interval').fill('1');await pick(page,'repeat-end','until');
  await page.locator('#save-course').click();assert(await page.locator('#course-validation').isVisible());
  await trigger(page,'until').click();await page.screenshot({path:`${out}/calendar-${width}-${scale}.png`});
  await page.locator('.picker-days [data-date="2026-11-30"]').click();
  assert.equal(await page.locator('#until').inputValue(),'2026-11-30');
  await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);
  await pick(page,'repeat-end','count');await page.locator('#save-course').click();assert(await page.locator('#course-validation').isVisible());
  await showRecurrence(page);await page.locator('#repeat-count').fill('3');await page.waitForFunction(()=>!document.querySelector('#save-course').disabled);
  // Escape closes only the picker and returns focus, preserving the course draft.
  await trigger(page,'frequency').click();await page.keyboard.press('Escape');assert(await page.locator('#course-dialog').evaluate(d=>d.open));
  assert(await trigger(page,'frequency').evaluate(b=>b===document.activeElement));
  await trigger(page,'frequency').focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('Home');await page.keyboard.press('Enter');
  assert.equal(await page.locator('#frequency').inputValue(),'none');assert(await page.locator('#repeat-end').isDisabled());
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
  await context.close();
 }
 console.log('Page pickers passed: five screen widths, 100%/200% fonts, optional recurrence end + save, dates, times, keyboard, bounded panels.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
