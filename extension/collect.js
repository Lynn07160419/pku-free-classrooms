// Shared by the Chrome collector and the Android userscript.
const PKUCollector = (()=>{
const today = () => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
function beijingTimestamp() { return new Date(Date.now()+8*3600000).toISOString().replace('Z','+08:00'); }
function failure(kind,message) { return Object.assign(new Error(message),{kind}); }
async function get(path,json=false,diagnostic=null) {
  let response;
  try {response=await fetch('https://portal.pku.edu.cn/publicQuery/'+path,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(15000)});}
  catch (error) {
    if(diagnostic)diagnostic.transport_error=error?.name==='TimeoutError'?'timeout':error?.name==='AbortError'?'aborted':'request_failed';
    throw failure('network','网络连接失败');
  }
  if(diagnostic){
    diagnostic.http_status=response.status;
    const sourceDate=Date.parse(response.headers?.get?.('Date'));
    if(Number.isFinite(sourceDate))diagnostic.response_date=new Date(sourceDate).toISOString();
  }
  if(response.status===401||response.status===403||new URL(response.url).origin!==location.origin||response.url.includes('/login'))throw failure('access','门户需要登录或拒绝访问');
  if(!response.ok)throw failure('network','门户暂不可用');
  const text=await response.text();
  if(!json)return text;
  let value;try{value=JSON.parse(text);}catch{throw failure('access','门户未返回课表，请检查登录状态');}
  if(value.success!==true||!Array.isArray(value.rows))throw failure('format','课表结构无效');
  return value;
}
async function collect(onProgress=async()=>{},onQuery=async()=>{}) {
  const day=today(),fetched_at=beijingTimestamp();
  const template=await get('app/view/freeClassroom/freeClassroom.html?_v=20240918');
  const buildings=[...new Set([...template.matchAll(/changeBuilding\(\$event,'([^']+)'/g)].map(m=>m[1]))];
  const periods=[...template.matchAll(/第[^<]*?节(\d{2}:\d{2})—(\d{2}:\d{2})/g)].map((m,i)=>({period:i+1,start:m[1],end:m[2]}));
  if(buildings.length!==10||periods.length!==12)throw failure('format','楼宇或节次格式改变');
  const snapshot={schema_version:2,fetched_at,timezone:'Asia/Shanghai',periods,queries:[],errors:[]};
  let checked=0;
  for(const [offset,label] of ['今天','明天','后天'].entries()) {
    const date=new Date(Date.parse(day+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
    const queries=[];
    let missing=false;
    for(const building of buildings) {
      if(today()!==day)throw failure('network','采集中跨天，稍后重新获取');
      const started=Date.now();
      const diagnostic={date,day:label,building,requested_at:beijingTimestamp()};
      try{
        const value=await get('classroomQuery/retrClassRoomFree.do?'+new URLSearchParams({buildingName:building,time:label}),true,diagnostic);
        diagnostic.reported_results=Number.isInteger(value.results)?value.results:null;
        diagnostic.row_count=value.rows.length;
        if(value.results===0&&value.rows.length===0){missing=true;diagnostic.outcome='empty';}
        else{
          if(value.results!==value.rows.length||!value.rows.length||new Set(value.rows.map(r=>r.room)).size!==value.rows.length||value.rows.some(r=>!r.room||Array.from({length:12},(_,i)=>r['c'+(i+1)]).some(v=>v!==''&&v!=='占用')))throw failure('format','教室数据不完整');
          queries.push({date,day:label,building,rows:value.rows.map(row=>Object.fromEntries(['room','cap',...Array.from({length:12},(_,i)=>'c'+(i+1))].map(k=>[k,row[k]])))});
          diagnostic.outcome='ok';
        }
      }catch(e){
        diagnostic.outcome=['access','format','network'].includes(e.kind)?e.kind:'network';
        if(e.kind!=='network')throw e;
        missing=true;
      }finally{
        diagnostic.elapsed_ms=Math.max(0,Date.now()-started);
        // Keep diagnostics separate from published classroom data and non-fatal.
        try{await onQuery(diagnostic);}catch{}
      }
      await onProgress(++checked);
      if(checked<30)await new Promise(resolve=>setTimeout(resolve,1000));
    }
    if(!missing&&queries.length===buildings.length)snapshot.queries.push(...queries);
  }
  if(today()!==day)throw failure('network','采集中跨天，稍后重新获取');
  if(!snapshot.queries.length)throw failure('pending','尚无任何一天的完整课表，稍后重试');
  return snapshot;
}
return {collect};
})();

// Browser-specific message bridge.
let busy=false;
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(message?.type!=='collect'||sender.id!==chrome.runtime.id||busy)return;
  busy=true;
  PKUCollector.collect(async completed=>{const r=await chrome.runtime.sendMessage({type:'progress',job_id:message.job_id,completed});if(r?.error)throw Error(r.error);}).then(snapshot=>respond({snapshot})).catch(e=>respond({error:{kind:e.kind||'network',message:e.message}})).finally(()=>{busy=false;});
  return true;
});
chrome.runtime.sendMessage({type:'portal-ready'}).catch(()=>{});
