const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('extension/collector-core.js','utf8');
const template=fs.readFileSync('tests/fixtures/2026-09-28_100728/source-view.html','utf8');
const fixture=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json','utf8'));

async function collect(mode,failDiagnostic=false){
 let clock=Date.parse('2026-11-05T00:00:05+08:00');
 const records=[];
 class Clock extends Date{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}}
 const collector=vm.runInNewContext(source+'\nPKUCollector',{
  Date:Clock,Intl,URL,URLSearchParams,AbortSignal,location:{origin:'https://portal.pku.edu.cn'},
  setTimeout(fn){fn();},
  fetch:async url=>{
   const query=new URL(url).searchParams;
   const target=query.get('buildingName')==='一教'&&query.get('time')==='后天';
   if(target&&mode==='timeout'){
    clock+=15000;
    throw Object.assign(Error('private network detail'),{name:'TimeoutError'});
   }
   const status=target&&mode==='http500'?500:target&&mode==='access'?403:200;
   return {url,status,ok:status>=200&&status<300,headers:{get:()=>new Date(clock).toUTCString()},
    text:async()=>{
     if(url.includes('freeClassroom.html'))return template;
     if(target&&mode==='html')return '<html>private login body</html>';
     const selected=fixture.queries.find(q=>q.day===query.get('time')&&q.building===query.get('buildingName'));
     const rows=target&&mode==='empty'?[]:structuredClone(selected.rows);
     return JSON.stringify({success:true,results:rows.length,rows,token:'private upstream value'});
    }};
  }
 });
 let snapshot,error;
 try{snapshot=await collector.collect(async()=>{},async record=>{
  if(failDiagnostic)throw Error('private disk error');
  records.push(JSON.parse(JSON.stringify(record)));
 });}catch(e){error=e.kind;}
 return {snapshot,error,records};
}

test('a single empty building is recorded even when its whole date is withheld',async()=>{
 const {snapshot,records}=await collect('empty');
 assert.equal(snapshot.queries.length,20);
 assert.equal(records.length,30);
 const missing=records.filter(r=>r.outcome!=='ok');
 assert.equal(missing.length,1);
 assert.equal(missing[0].date,'2026-11-07');
 assert.equal(missing[0].building,'一教');
 assert.equal(missing[0].outcome,'empty');
 assert.equal(missing[0].http_status,200);
 assert.equal(missing[0].row_count,0);
 assert.equal(missing[0].reported_results,0);
 assert.doesNotMatch(JSON.stringify(records),/private|token|Cookie/);
});

test('HTTP errors and timeouts are distinguishable from successful empty responses',async()=>{
 for(const mode of ['http500','timeout']){
  const {snapshot,records}=await collect(mode);
  assert.equal(snapshot.queries.length,20);
  const issue=records.find(r=>r.outcome!=='ok');
  assert.equal(issue.outcome,'network');
  if(mode==='http500')assert.equal(issue.http_status,500);
  else{
   assert.equal(issue.transport_error,'timeout');
   assert.equal(issue.elapsed_ms,15000);
   assert.equal(issue.http_status,undefined);
  }
 }
});

test('access failures record evidence before aborting without logging login HTML',async()=>{
 for(const mode of ['access','html']){
  const {snapshot,error,records}=await collect(mode);
  assert.equal(snapshot,undefined);
  assert.equal(error,'access');
  assert.equal(records.at(-1).outcome,'access');
  assert.equal(records.at(-1).http_status,mode==='access'?403:200);
  assert.doesNotMatch(JSON.stringify(records),/private|token|Cookie/);
 }
});

test('unavailable diagnostics do not change collection or snapshot format',async()=>{
 const {snapshot,error}=await collect('full',true);
 assert.equal(error,undefined);
 assert.equal(snapshot.queries.length,30);
 assert.equal(snapshot.schema_version,2);
 assert.deepEqual(Array.from(snapshot.errors),[]);
 assert.equal(snapshot.diagnostics,undefined);
});
