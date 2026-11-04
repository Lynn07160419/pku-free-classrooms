const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');
const uploadSource=fs.readFileSync('extension/remote-upload.mjs','utf8').replaceAll('export ','');
const source=uploadSource+'\n'+fs.readFileSync('extension/background.mjs','utf8').replace("import {config} from './local-config.mjs';","const config={token:'test-only'};").replace("import {uploadSnapshot} from './remote-upload.mjs';",'');
const drain=async()=>{for(let i=0;i<12;i++)await new Promise(setImmediate);};
function create(overrides={}){
 const state={alarm:null,stored:{},requests:[],removed:[],created:[],due:true,result:{snapshot:{queries:['test']}},...overrides};let alarmListener,messageListener,wake;
 const runtime={onStartup:{addListener:()=>{}},onInstalled:{addListener:()=>{}},onMessage:{addListener:fn=>messageListener=fn},id:'test-extension'};
 const chrome={runtime,alarms:{get:async()=>state.alarm,create:async(name,options)=>{state.alarm={name,...options};},onAlarm:{addListener:fn=>alarmListener=fn}},action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},storage:{local:{get:async()=>state.stored,set:async obj=>Object.assign(state.stored,obj),remove:async keys=>{for(const key of (Array.isArray(keys)?keys:[keys]))delete state.stored[key];}}},tabs:{create:async options=>{state.created.push(options);return {id:state.created.length};},sendMessage:async()=>{if(state.wait)await state.wait;return state.result;},remove:async id=>state.removed.push(id),get:async()=>({url:'https://portal.pku.edu.cn/publicQuery/'})}};
 const fetch=async(url,opts)=>{
  state.requests.push({url,opts});const body=JSON.parse(opts.body||'{}');if(state.offline)throw Error('offline');let result;
  if(url.startsWith('https://39.96.206.228')){assert(state.stored.remotePending,'persist upload before sending');if(state.pauseUpload)await new Promise(()=>{});if(state.remoteFail)throw Error('offline');return {ok:true,status:200,json:async()=>({ok:true})};}
  if(url.endsWith('/api/data'))return {ok:true,json:async()=>({snapshot:state.localSnapshot})};
  if(url.endsWith('/claim')){
   assert.equal(body.wait,true);
   if(!state.due)await new Promise(resolve=>wake=resolve);
   if(state.offline)throw Error('offline');
   result={job:state.due?{id:'job-'+state.created.length}:null,collector:{status:'ready'}};state.due=false;
  }else if(url.endsWith('/result')){if(body.snapshot)state.localSnapshot=body.snapshot;result={status:body.error?'retry':'ready',message:'同步成功'};}
  else if(url.endsWith('/progress'))result={status:'collecting',completed:body.completed,total:30};
  else {state.due=true;wake?.();result={queued:true};}
  return {ok:true,json:async()=>result};
 };
 vm.runInNewContext(source,{chrome,fetch,AbortSignal,URL,Error,JSON,Promise,setTimeout});
 return {state,alarm:()=>alarmListener({name:'check'}),wake:()=>wake?.(),message:(m,s={id:'test-extension'})=>new Promise(resolve=>messageListener(m,s,resolve))};
}
test('manual request wakes waiting extension without an alarm; no overlapping listeners',async()=>{
 const c=create();await drain();assert.equal(c.state.alarm.periodInMinutes,1);assert.equal(c.state.created.length,1);assert.deepEqual(c.state.removed,[1]);assert.equal(c.state.stored.status.status,'ready');
 const claims=c.state.requests.filter(x=>x.url.endsWith('/claim')).length;c.alarm();await drain();assert.equal(c.state.requests.filter(x=>x.url.endsWith('/claim')).length,claims);
 await c.message({type:'sync'});await drain();assert.equal(c.state.created.length,2);assert.deepEqual(c.state.removed,[1,2]);
 assert(c.state.requests.every(x=>x.url.startsWith('http://127.0.0.1:8791/api/collector/')));
});
test('progress is bound to active job and owned tab; overlapping alarm does not collect twice',async()=>{
 const c=create();let release;c.state.wait=new Promise(r=>release=r);await drain();c.alarm();await drain();assert.equal(c.state.created.length,1);
 assert((await c.message({type:'progress',job_id:'job-0',completed:5},{id:'test-extension',tab:{id:99}})).error);
 assert((await c.message({type:'progress',job_id:'stale',completed:5},{id:'test-extension',tab:{id:1}})).error);
 assert.equal(c.state.requests.filter(x=>x.url.endsWith('/progress')).length,0);
 assert((await c.message({type:'progress',job_id:'job-0',completed:5},{id:'test-extension',tab:{id:1}})).ok);
 assert.equal(c.state.stored.status.completed,5);
 release();await drain();assert.equal(c.state.removed.length,1);
 assert((await c.message({type:'progress',job_id:'job-0',completed:30},{id:'test-extension',tab:{id:1}})).error);
});
test('offline service creates no portal tab and alarm reconnects later',async()=>{
 const c=create();c.state.offline=true;await drain();assert.equal(c.state.created.length,0);assert.match(c.state.stored.connectionError,/offline/);
 c.state.offline=false;c.alarm();await drain();assert.equal(c.state.created.length,1);assert(!c.state.stored.connectionError);
});

test('successful collection uploads automatically; remote failure preserves local success and retries',async()=>{
 const c=create();
 c.state.stored.remote={enabled:true,url:'https://39.96.206.228:9443',token:'test-'+'a'.repeat(40)};
 c.state.result={snapshot:JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json'))};
 c.state.result.snapshot.fetched_at=new Date().toISOString();
 c.state.remoteFail=true;await drain();
 assert.equal(c.state.stored.status.status,'ready');assert(c.state.stored.remoteError);assert(c.state.stored.remotePending);
 assert.equal(c.state.requests.filter(r=>r.url.startsWith('https://')).length,1);
 c.state.remoteFail=false;c.state.stored.remoteNextRetry=0;c.wake();await drain();
 assert.equal(c.state.requests.filter(r=>r.url.startsWith('https://')).length,2);
 assert(!c.state.stored.remoteError);assert(!c.state.stored.remotePending);assert(c.state.stored.remoteSuccess);
 assert.equal(c.state.created.length,1);
});

const remote={enabled:true,url:'https://39.96.206.228',token:'test-'+'a'.repeat(40)};
const freshSnapshot=()=>({...JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json')),fetched_at:new Date().toISOString()});
test('startup uploads a recent local snapshot without collecting again; subsequent polls deduplicate',async()=>{
 const snapshot=freshSnapshot();const c=create({due:false,stored:{remote},localSnapshot:snapshot});await drain();
 assert.equal(c.state.requests.filter(r=>r.url.startsWith('https://')).length,1);
 assert.equal(c.state.created.length,0);assert.equal(c.state.stored.remoteUploadedSnapshot,snapshot.fetched_at);
 assert.equal(c.state.stored.backgroundVersion,'1.3.0');assert(c.state.stored.remoteAttempt);
 c.wake();await drain();assert.equal(c.state.requests.filter(r=>r.url.startsWith('https://')).length,1);
});
test('worker restart resumes an upload persisted before a stalled network request',async()=>{
 const c=create({due:false,stored:{remote},localSnapshot:freshSnapshot(),pauseUpload:true});await drain();
 assert(c.state.stored.remotePending);assert(!c.state.stored.remoteSuccess);
 const resumed=create({due:false,stored:structuredClone(c.state.stored)});await drain();
 assert.equal(resumed.state.requests.filter(r=>r.url.startsWith('https://')).length,1);
 assert(resumed.state.stored.remoteSuccess);assert(!resumed.state.stored.remotePending);
});
test('enabling upload later catches up; stale or already uploaded snapshots are never resent',async()=>{
 const snapshot=freshSnapshot();const c=create({due:false,localSnapshot:snapshot});await drain();
 assert.equal(c.state.requests.filter(r=>r.url.startsWith('https://')).length,0);
 c.state.stored.remote=remote;c.wake();await drain();assert(c.state.stored.remoteSuccess);
 const stale={...snapshot,fetched_at:new Date(Date.now()-11*60000).toISOString()};
 const old=create({due:false,stored:{remote},localSnapshot:stale});await drain();
 assert.equal(old.state.requests.filter(r=>r.url.startsWith('https://')).length,0);
});
