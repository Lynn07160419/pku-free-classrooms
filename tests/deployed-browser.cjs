// Read-only deployment acceptance, against the real nginx and current server data.
// NODE_PATH=<playwright installation> node tests/deployed-browser.cjs
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.PKU_SITE_URL||'https://39.96.206.228';
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  for(const viewport of [{width:1440,height:1050},{width:393,height:852}]){
   const page=await browser.newPage({viewport,isMobile:viewport.width<500});
   const errors=[],modules=[];
   page.on('pageerror',e=>errors.push(e.message));
   page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
   page.on('response',r=>{if(new URL(r.url()).pathname.endsWith('.mjs'))modules.push({url:r.url(),status:r.status(),type:r.headers()['content-type']||''});});
   await page.goto(base+'/',{waitUntil:'networkidle'});
   assert(modules.length>0,'No modules requested');
   for(const m of modules){assert.equal(m.status,200,m.url);assert.match(m.type,/^(application|text)\/javascript\b/,m.url);}
   assert.deepEqual(errors,[],'Browser console must have no errors');
   await page.waitForSelector('#building-choices button[data-choose="一教"]',{timeout:10000});
   assert.equal(await page.locator('#date option').count(),3);
   assert.equal(await page.locator('#building-choices button').count(),11);
   assert(!(await page.locator('.primary').isDisabled()));
   assert(!/正在加载|正在读取/.test(await page.locator('#results').innerText()));
   await page.locator('#building-choices button[data-choose="一教"]').click();
   await page.waitForSelector('#floor-choices button[data-floor="1"]');
   assert.equal(await page.locator('#building').inputValue(),'一教');
   console.log(JSON.stringify({viewport,modules:modules.length,dates:3,buildings:10,result:'passed'}));
   await page.close();
  }
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
