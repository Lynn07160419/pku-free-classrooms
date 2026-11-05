const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('extension/collector-core.js','utf8');
const template=fs.readFileSync('tests/fixtures/2026-09-28_103104/source-view.html','utf8');
const fixture=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_103104/snapshot.json','utf8'));
const policy={maxAttempts:4,maxDurationMs:180000,requireAllDates:true};

async function run(fail=()=>null,options={}){
 let clock=Date.parse('2026-11-05T00:00:05+08:00');
 const start=clock,attempts=new Map(),records=[],progress=[];
 class Clock extends Date{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}}
 const collector=vm.runInNewContext(source+'\nPKUCollector',{
  Date:Clock,Intl,URL,URLSearchParams,AbortSignal:{timeout:ms=>({ms})},location:{origin:'https://portal.pku.edu.cn'},
  setTimeout(fn,ms){clock+=ms;fn();},
  fetch:async (url,{signal})=>{
   const params=new URL(url).searchParams;
   const key=url.includes('freeClassroom.html')?'template':params.get('time')+'/'+params.get('buildingName');
   const attempt=(attempts.get(key)||0)+1;attempts.set(key,attempt);
   const mode=fail(key,attempt);
   if(mode==='timeout'){clock+=Math.min(15000,signal.ms);throw Object.assign(Error('timeout'),{name:'TimeoutError'});}
   if(mode==='network')throw Error('temporary network failure');
   if(mode==='nextDay')clock+=86400000;
   const status=mode==='http500'?500:mode==='access'?403:200;
   return {url,status,ok:status===200,headers:{get:()=>new Date(clock).toUTCString()},text:async()=>{
    if(mode==='bodyTimeout')throw Object.assign(Error('timeout'),{name:'TimeoutError'});
    if(key==='template')return template;
    if(mode==='html')return '<html>login required</html>';
    if(mode==='format')return JSON.stringify({success:false});
    const rows=mode==='empty'?[]:structuredClone(fixture.queries.find(q=>q.day===params.get('time')&&q.building===params.get('buildingName')).rows);
    return JSON.stringify({success:true,results:rows.length,rows});
   }};
  }
 });
 let snapshot,error;
 try{snapshot=await collector.collect(async n=>progress.push(n),async q=>records.push(JSON.parse(JSON.stringify(q))),{...policy,...options});}
 catch(e){error=e.kind;}
 return {snapshot,error,attempts,records,progress,elapsed:clock-start};
}

test('one transient failure retries only that date/building and publishes a full batch',async()=>{
 for(const failure of ['empty','http500','network','timeout','bodyTimeout']){
  const result=await run((key,n)=>key==='后天/一教'&&n===1?failure:null);
  assert.equal(result.error,undefined,failure);
  assert.equal(result.snapshot.queries.length,30);
  assert.equal(result.snapshot.fetched_at,'2026-11-05T00:00:05.000+08:00');
  assert.equal(result.records.length,31);
  assert.equal(result.attempts.get('后天/一教'),2);
  assert.equal([...result.attempts.values()].filter(n=>n===1).length,30);
  assert.equal(result.records.at(-1).request_attempt,2);
  assert.equal(result.records.at(-1).outcome,'ok');
  assert.equal(result.progress.at(-1),30);
  assert.ok(result.elapsed<=180000);
 }
});

test('multiple failures recover independently without duplicating successful groups',async()=>{
 const result=await run((key,n)=>key==='今天/二教'&&n<3?'empty':key==='后天/一教'&&n<4?'http500':null);
 assert.equal(result.error,undefined);
 assert.equal(result.snapshot.queries.length,30);
 assert.equal(new Set(result.snapshot.queries.map(q=>q.date+'/'+q.building)).size,30);
 assert.equal(result.records.length,35);
 assert.equal(result.attempts.get('今天/二教'),3);
 assert.equal(result.attempts.get('后天/一教'),4);
});

test('a permanently missing group exhausts its attempts without publishing partial data',async()=>{
 const result=await run(key=>key==='后天/一教'?'empty':null);
 assert.equal(result.snapshot,undefined);
 assert.equal(result.error,'pending');
 assert.equal(result.records.length,33);
 assert.equal(result.attempts.get('后天/一教'),4);
 assert.equal(result.progress.at(-1),29);
});

test('all empty responses are bounded by four attempts and the whole batch deadline',async()=>{
 const result=await run(key=>key==='template'?null:'empty');
 assert.equal(result.error,'pending');
 assert.equal(result.records.length,120);
 assert.ok(result.elapsed<=180000);
 assert.ok([...result.attempts.values()].every(n=>n<=4));
 const timed=await run(key=>key==='template'?null:'timeout');
 assert.equal(timed.error,'pending');
 assert.ok(timed.records.length<30);
 assert.ok(timed.elapsed<=180000);
});

test('a tight batch deadline stops before requesting more groups',async()=>{
 const result=await run(()=>null,{maxDurationMs:1000});
 assert.equal(result.snapshot,undefined);
 assert.equal(result.error,'pending');
 assert.equal(result.records.length,1);
 assert.equal(result.elapsed,1000);
});

test('crossing midnight never publishes mismatched relative dates',async()=>{
 const result=await run((key,n)=>key==='后天/一教'?(n===1?'empty':'nextDay'):null);
 assert.equal(result.snapshot,undefined);
 assert.equal(result.error,'network');
});

test('login and schema failures stop explicitly without repeated requests',async()=>{
 for(const failure of ['access','html','format']){
  const result=await run(key=>key==='今天/一教'?failure:null);
  assert.equal(result.snapshot,undefined);
  assert.equal(result.error,failure==='format'?'format':'access');
  assert.equal(result.records.length,1);
  assert.equal(result.attempts.get('今天/一教'),1);
 }
});

test('a transient template request is retried before the data batch',async()=>{
 const result=await run((key,n)=>key==='template'&&n===1?'http500':null);
 assert.equal(result.error,undefined);
 assert.equal(result.attempts.get('template'),2);
 assert.equal(result.snapshot.queries.length,30);
 assert.equal(result.records.length,30);
});
