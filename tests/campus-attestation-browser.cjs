// Isolated browser integration: real UI modules, Worker and SQLite-backed API.
// Network addresses are test fixtures. No live account or production DB is used.
const {chromium}=require(process.env.PKU_PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');

const origin='https://test.local', endpoint='https://witness.test/attest';
const secret='a1'.repeat(32);
const python=spawn(process.env.PKU_TEST_PYTHON||'.runtime/personal-venv/bin/python',['-B','-u','-c',String.raw`
import io,json,sys,tempfile,time
from pathlib import Path
sys.path.insert(0,'scripts')
from campus_access import CampusAccess
from personal_api import PersonalAPI
with tempfile.TemporaryDirectory(prefix='campus-browser-test-') as tmp:
    personal=PersonalAPI(Path(tmp)/'test.sqlite3','https://test.local')
    def base(env,start):
        start('200 OK',[('Content-Type','application/json')])
        return [b'{"classrooms":"available"}']
    app=CampusAccess(base,personal,attestation_config={
        'url':'https://witness.test/attest','secret':'a1'*32})
    def configure(changes):
        with personal.db() as db:
            settings=json.loads(db.execute('SELECT payload FROM campus_settings').fetchone()[0])
            settings.update(changes)
            db.execute('UPDATE campus_settings SET payload=?',(json.dumps(settings),))
    configure({'transition_enabled':True,'transition_start':'2020-01-01T00:00','transition_end':'2099-01-01T00:00'})
    for line in sys.stdin:
        q=json.loads(line)
        if 'settings' in q:
            configure(q['settings']); print('{}',flush=True); continue
        body=q.get('body','').encode()
        env={'PATH_INFO':q['path'],'REQUEST_METHOD':q['method'],'HTTP_HOST':'test.local',
             'REMOTE_ADDR':q['ip'],'CONTENT_LENGTH':str(len(body)),'wsgi.input':io.BytesIO(body)}
        env.update({'HTTP_'+k.upper().replace('-','_'):v for k,v in q['headers'].items()})
        result={}
        def start(status,headers):
            result.update(status=int(status.split()[0]),headers=dict(headers))
        result['body']=b''.join(app(env,start)).decode()
        print(json.dumps(result),flush=True)
`],{stdio:['pipe','pipe','inherit'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
const queue=[];
createInterface({input:python.stdout}).on('line',line=>queue.shift()?.resolve(JSON.parse(line)));
python.on('exit',code=>{for(const pending of queue.splice(0))pending.reject(Error('test backend exited: '+code));});
function api(payload){return new Promise((resolve,reject)=>{queue.push({resolve,reject});python.stdin.write(JSON.stringify(payload)+'\n');});}
let source='203.0.113.25', observed='240c:c001:1234::10', failed=false, hold=null, witnessCalls=0;
const pageErrors=[];

(async()=>{
  const {default:worker}=await import(pathToFileURL(resolve('deployment/campus-verifier/worker.mjs')));
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    async function context(width=390){
      const c=await browser.newContext({viewport:{width,height:844}});
      // This suite isolates signed network proofs from the library fallback.
      await c.route('https://thesis.lib.pku.edu.cn/**',route=>route.abort());
      await c.route('https://test.local/**',async route=>{
        const request=route.request(), path=new URL(request.url()).pathname;
        if(path.startsWith('/api/'))return route.fulfill(await api({path,method:request.method(),
          headers:await request.allHeaders(),body:request.postData()||'',ip:source}));
        if(path.endsWith('.mjs'))return route.fulfill({contentType:'text/javascript',
          body:readFileSync(resolve('site/dist',path.slice(1)),'utf8')});
        return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
          <h1>教室查询</h1><p id="content">查询结果仍可使用</p><input id="ongoing-input" aria-label="正在输入"><output id="state"></output>
          <script type="module">import {showStartupNotices,watchCampusStatus} from '/campus-access.mjs';
          import {showReleaseNotice} from '/release-notice.mjs';
          watchCampusStatus(s=>document.querySelector('#state').textContent=JSON.stringify(s));
          void showStartupNotices(showReleaseNotice);</script>`});
      });
      await c.route('https://witness.test/**',async route=>{
        const request=route.request(); witnessCalls++;
        if(hold)await hold;
        if(failed)return route.abort('failed');
        const headers={...await request.allHeaders(),'CF-Connecting-IP':observed};
        const response=await worker.fetch(new Request(request.url(),{method:request.method(),headers,
          ...(request.method()==='POST'?{body:request.postData()}:{} )}),
          {ALLOWED_ORIGIN:origin,ATTESTATION_SECRET:secret});
        return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
      });
      return c;
    }
    const c=await context(), page=await c.newPage();
    page.on('pageerror',error=>pageErrors.push(error.message));
    // Slow verification: dismiss the notice first, then receive actual success.
    let release; hold=new Promise(resolve=>{release=resolve;});
    await page.goto(origin);
    await page.getByRole('heading',{name:'期末自习提醒'}).waitFor();
    assert.equal(await page.locator('.release-notice').evaluate(element=>element.tagName),'ASIDE');
    await page.getByRole('button',{name:'关闭公告'}).click();
    await page.locator('.release-notice').waitFor({state:'detached'});
    assert.equal(await page.locator('dialog').count(),0);
    await page.locator('#ongoing-input').fill('继续输入');
    release();hold=null;
    await page.waitForFunction(()=>JSON.parse(document.querySelector('#state').textContent).browser_verified);
    assert.doesNotMatch(await page.locator('body').textContent(),/校园网验证成功|访问方式调整/);
    assert.equal(await page.locator('.release-notice,dialog,.motion-announcement').count(),0,'Late verification stays silent');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'ongoing-input');
    assert.equal(await page.locator('#ongoing-input').inputValue(),'继续输入');
    const grant=(await c.cookies(origin)).find(cookie=>cookie.name==='__Host-pku_campus');
    assert(grant?.httpOnly&&grant?.secure&&grant.sameSite==='Lax');
    assert.equal(await page.evaluate(()=>JSON.parse(document.querySelector('#state').textContent).signed_in),false);
    // Leave campus, keep browser grant and avoid redundant third-party requests.
    source='198.51.100.42';observed='198.51.100.42';
    await api({settings:{mode:'verified'}});
    const previousCalls=witnessCalls;
    await page.reload();
    await page.getByRole('heading',{name:'期末自习提醒'}).waitFor();
    await page.waitForFunction(()=>document.querySelector('#state').textContent.length>0);
    const remembered=await page.evaluate(()=>JSON.parse(document.querySelector('#state').textContent));
    assert(remembered.allowed&&remembered.browser_verified&&!remembered.on_campus);
    assert.equal(witnessCalls,previousCalls);
    assert.equal(await page.evaluate(async()=> (await fetch('/api/data')).status),200);
    // Fresh browser cannot inherit the other browser's proof.
    const fresh=await context(320), visitor=await fresh.newPage();
    visitor.on('pageerror',error=>pageErrors.push(error.message));
    const rejectedProof=visitor.waitForResponse(response=>response.url()===origin+'/api/access/verify');
    await visitor.goto(origin);
    await visitor.waitForFunction(()=>document.querySelector('#state').textContent.length>0);
    await rejectedProof;
    const unverified=await visitor.evaluate(()=>JSON.parse(document.querySelector('#state').textContent));
    assert(!unverified.allowed&&!unverified.browser_verified);
    assert.equal((await fresh.cookies(origin)).some(cookie=>cookie.name==='__Host-pku_campus'),false);
    // A failed external endpoint keeps the public page usable, no false success.
    await api({settings:{mode:'public'}}); failed=true;
    await visitor.reload();
    await visitor.getByRole('heading',{name:'期末自习提醒'}).waitFor();
    await visitor.getByRole('button',{name:'关闭公告'}).click();
    await visitor.locator('.release-notice').waitFor({state:'detached'});
    assert(await visitor.locator('#content').isVisible());
    assert.equal((await fresh.cookies(origin)).some(cookie=>cookie.name==='__Host-pku_campus'),false);
    // Reconnect to campus: the online event retries without another user step.
    failed=false;observed='2001:da8:201:12::34';
    await visitor.locator('#ongoing-input').fill('继续查询');
    await visitor.evaluate(()=>dispatchEvent(new Event('online')));
    await visitor.waitForFunction(()=>JSON.parse(document.querySelector('#state').textContent).browser_verified);
    assert.doesNotMatch(await visitor.locator('body').textContent(),/校园网验证成功|访问方式调整/);
    assert.equal(await visitor.locator('.release-notice,dialog,.motion-announcement').count(),0);
    assert.equal(await visitor.evaluate(()=>document.activeElement.id),'ongoing-input');
    assert.equal(await visitor.locator('#ongoing-input').inputValue(),'继续查询');
    assert.deepEqual(pageErrors,[]);
    await fresh.close();await c.close();
    console.log('Browser integration passed: anonymous automatic proof, late success, secure cookie, off-campus reuse, fresh browser isolation, failure and online retry.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>python.stdin.end());
