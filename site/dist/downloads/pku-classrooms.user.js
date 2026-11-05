// ==UserScript==
// @name         燕园课表同步
// @namespace    https://github.com/Lynn07160419/pku-free-classrooms
// @version      1.1.0
// @description  按日期采集北大门户完整教室课表，上传到自己的查询服务器
// @match        https://portal.pku.edu.cn/publicQuery/*
// @connect      39.96.206.228
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @run-at       document-idle
// @noframes
// ==/UserScript==

(()=>{
"use strict";
// Shared by the Chrome collector and the Android userscript.
const PKUCollector = (()=>{
const today = () => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
function beijingTimestamp() { return new Date(Date.now()+8*3600000).toISOString().replace('Z','+08:00'); }
function failure(kind,message) { return Object.assign(new Error(message),{kind}); }
async function get(path,json=false,diagnostic=null,timeoutMs=15000) {
  let response;
  try {response=await fetch('https://portal.pku.edu.cn/publicQuery/'+path,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(timeoutMs)});}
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
  let text;
  try{text=await response.text();}
  catch(error){
    if(diagnostic)diagnostic.transport_error=error?.name==='TimeoutError'?'timeout':error?.name==='AbortError'?'aborted':'request_failed';
    throw failure('network','课表响应读取失败');
  }
  if(!json)return text;
  let value;try{value=JSON.parse(text);}catch{throw failure('access','门户未返回课表，请检查登录状态');}
  if(value.success!==true||!Array.isArray(value.rows))throw failure('format','课表结构无效');
  return value;
}
async function collect(onProgress=async()=>{},onQuery=async()=>{},options={}) {
  const day=today(),fetched_at=beijingTimestamp();
  // Default callers retain per-day publication; the server requires one complete batch.
  const maxAttempts=options.maxAttempts??1,maxDurationMs=options.maxDurationMs??180000;
  if(!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>4||!Number.isInteger(maxDurationMs)||maxDurationMs<1000||maxDurationMs>180000)throw failure('format','采集策略无效');
  const deadline=Date.now()+maxDurationMs,retryDelays=[2000,5000,10000];
  const remaining=()=>Math.max(0,deadline-Date.now());
  const pause=async ms=>{if(!remaining())return false;await new Promise(resolve=>setTimeout(resolve,Math.min(ms,remaining())));return remaining()>0;};
  const sameDay=()=>{if(today()!==day)throw failure('network','采集中跨天，稍后重新获取');};
  let template;
  for(let attempt=0;attempt<maxAttempts;attempt++){
    if(attempt&&!await pause(retryDelays[attempt-1]))break;
    sameDay();
    if(!remaining())break;
    try{template=await get('app/view/freeClassroom/freeClassroom.html?_v=20240918',false,null,Math.min(15000,remaining()));break;}
    catch(error){if(error.kind!=='network'||attempt===maxAttempts-1)throw error;}
  }
  if(template===undefined)throw failure('network','本轮采集已超时');
  const buildings=[...new Set([...template.matchAll(/changeBuilding\(\$event,'([^']+)'/g)].map(m=>m[1]))];
  const periods=[...template.matchAll(/第[^<]*?节(\d{2}:\d{2})—(\d{2}:\d{2})/g)].map((m,i)=>({period:i+1,start:m[1],end:m[2]}));
  if(buildings.length!==10||periods.length!==12)throw failure('format','楼宇或节次格式改变');
  const snapshot={schema_version:2,fetched_at,timezone:'Asia/Shanghai',periods,queries:[],errors:[]};
  const jobs=['今天','明天','后天'].flatMap((label,offset)=>{
    const date=new Date(Date.parse(day+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
    return buildings.map(building=>({date,day:label,building,query:null,attempts:0}));
  });
  let completed=0,requested=0;
  for(let round=0;round<maxAttempts&&completed<jobs.length;round++){
    if(round&&!await pause(retryDelays[round-1]))break;
    for(const job of jobs.filter(job=>!job.query)){
      if(requested&&!await pause(1000))break;
      sameDay();
      if(!remaining())break;
      const {date,day:label,building}=job;
      const started=Date.now();
      const diagnostic={date,day:label,building,requested_at:beijingTimestamp(),request_attempt:++job.attempts};
      requested++;
      try{
        const value=await get('classroomQuery/retrClassRoomFree.do?'+new URLSearchParams({buildingName:building,time:label}),true,diagnostic,Math.min(15000,remaining()));
        diagnostic.reported_results=Number.isInteger(value.results)?value.results:null;
        diagnostic.row_count=value.rows.length;
        if(value.results===0&&value.rows.length===0)diagnostic.outcome='empty';
        else{
          if(value.results!==value.rows.length||!value.rows.length||new Set(value.rows.map(r=>r.room)).size!==value.rows.length||value.rows.some(r=>!r.room||Array.from({length:12},(_,i)=>r['c'+(i+1)]).some(v=>v!==''&&v!=='占用')))throw failure('format','教室数据不完整');
          job.query={date,day:label,building,rows:value.rows.map(row=>Object.fromEntries(['room','cap',...Array.from({length:12},(_,i)=>'c'+(i+1))].map(k=>[k,row[k]])))};
          completed++;
          diagnostic.outcome='ok';
        }
      }catch(e){
        diagnostic.outcome=['access','format','network'].includes(e.kind)?e.kind:'network';
        if(e.kind!=='network')throw e;
      }finally{
        diagnostic.elapsed_ms=Math.max(0,Date.now()-started);
        // Keep diagnostics separate from published classroom data and non-fatal.
        try{await onQuery(diagnostic);}catch{}
      }
      await onProgress(completed);
    }
  }
  sameDay();
  if(options.requireAllDates&&completed!==jobs.length)throw failure('pending','本轮重试后仍未取齐三天课表，保留原课表');
  for(const date of [...new Set(jobs.map(job=>job.date))]){
    const group=jobs.filter(job=>job.date===date);
    if(group.every(job=>job.query))snapshot.queries.push(...group.map(job=>job.query));
  }
  if(!snapshot.queries.length)throw failure('pending','尚无任何一天的完整课表，稍后重试');
  return snapshot;
}
return {collect};
})();

// Runs inside the userscript manager's sandbox, only on the portal query page.
let busy=false,pending=null;
function settings(){
 const value=GM_getValue('server',null);
 if(!value)return null;
 const url=new URL(value.url);
 if(url.protocol!=='https:'||url.hostname!=='39.96.206.228'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||!/^[A-Za-z0-9_-]{32,256}$/.test(value.token||''))throw Error('请重新设置服务器地址与同步密钥');
 return {url:url.origin,token:value.token};
}
function configure(){
 if(busy)return;
 const old=GM_getValue('server',{});
 const address=prompt('查询网站的 HTTPS 地址（含端口）',old.url||'https://39.96.206.228:9443');if(address===null)return;
 const url=new URL(address.trim());
 if(url.protocol!=='https:'||url.hostname!=='39.96.206.228'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('地址须为 https://39.96.206.228，可包含端口');
 const token=prompt('填写服务器上传密钥；已设置时留空表示保留。此处不需要北大密码。','');if(token===null)return;
 const saved=token.trim()||old.token;
 if(!/^[A-Za-z0-9_-]{32,256}$/.test(saved||''))throw Error('同步密钥格式无效');
 GM_setValue('server',{url:url.origin,token:saved});
 note.textContent='已保存设置';
}
function upload(config,snapshot){
 return new Promise((resolve,reject)=>{
  GM_xmlhttpRequest({method:'POST',url:config.url+'/api/mobile/upload',
   headers:{Authorization:'Bearer '+config.token,'Content-Type':'application/json'},data:JSON.stringify(snapshot),
   anonymous:true,redirect:'error',timeout:20000,
   onload(response){
    let value;try{value=JSON.parse(response.responseText);}catch{reject(Error('服务器返回无效，请检查 HTTPS 配置'));return;}
    if(response.status===409&&value.already_newer){resolve();return;}
    if(response.status<200||response.status>=300||!value.ok){reject(Error(value.error||'上传失败'));return;}
    resolve();
   },onerror(){reject(Error('上传失败，请检查网络和 HTTPS 地址'));},ontimeout(){reject(Error('上传超时，请重试'));}
  });
 });
}
async function sync(){
 if(busy)return;
 let config;
 try{config=settings();if(!config){configure();config=settings();}if(!config)return;}catch(e){note.textContent=e.message;return;}
 busy=true;button.disabled=true;setup.disabled=true;note.textContent='请保持浏览器在前台';
 try{
  const last=GM_getValue('lastSuccess',0);
  if(!pending&&Date.now()-last<300000)throw Error('刚刚同步过，请五分钟后再试');
  if(!pending||Date.now()-Date.parse(pending.fetched_at)>9*60000){
   pending=null;button.textContent='采集 0/30';
   pending=await PKUCollector.collect(completed=>{button.textContent=`采集 ${completed}/30`;});
  }
  button.textContent='上传中…';
  await upload(config,pending);
  const days=new Set(pending.queries.map(q=>q.date)).size;
  pending=null;GM_setValue('lastSuccess',Date.now());note.textContent=days<3?`已更新 ${days} 天课表，其余日期暂缺`:'服务器课表已更新';
 }catch(e){note.textContent=e.message;}
 finally{busy=false;button.disabled=false;setup.disabled=false;button.textContent=pending?'重试上传':'同步课表';}
}
function element(tag,text){const el=document.createElement(tag);if(text)el.textContent=text;return el;}
const host=element('div');host.style.cssText='position:fixed;bottom:18px;right:12px;z-index:2147483647;max-width:calc(100vw - 24px)';
const root=host.attachShadow({mode:'closed'}),style=element('style','section{font:14px system-ui;background:white;color:#202a36;border:1px solid #ddd;border-radius:10px;padding:12px;max-width:290px;box-shadow:0 2px 12px #0002}button{font:inherit;padding:9px 13px;border:0;border-radius:6px;background:#8d2035;color:white;cursor:pointer}button:disabled{opacity:.6}button+button{background:none;color:#697382}p{margin:8px 0 0;line-height:1.5;overflow-wrap:anywhere}');
const panel=element('section'),button=element('button','同步课表'),setup=element('button','设置'),note=element('p');
note.setAttribute('role','status');note.setAttribute('aria-live','polite');
button.addEventListener('click',sync);setup.addEventListener('click',()=>{try{configure();}catch(e){note.textContent=e.message;}});
panel.append(button,setup,note);root.append(style,panel);document.body.append(host);
GM_registerMenuCommand('设置课表同步服务器',()=>{try{configure();}catch(e){note.textContent=e.message;}});

})();
