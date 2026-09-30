import {config} from './local-config.mjs';
const BASE='http://127.0.0.1:8791',PORTAL='https://portal.pku.edu.cn/publicQuery/#/freeClassroom';
let running=false,active=null;
async function api(path,body,timeout=15000){const r=await fetch(BASE+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+config.token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(timeout)});const value=await r.json();if(!r.ok)throw Error(value.error||'本地服务不可用');return value;}
async function badge(text){await chrome.action.setBadgeText({text});await chrome.action.setBadgeBackgroundColor({color:'#8d2035'});}
async function remember(status){await chrome.storage.local.remove('connectionError');await chrome.storage.local.set({status});await badge(status.status==='blocked'?'!':'');}
async function collectJob(job){
 let tab;
 try{
  await badge('…');
  tab=await chrome.tabs.create({url:PORTAL,active:false});
  active={jobId:job.id,tabId:tab.id};
  let result;
  for(let attempt=0;attempt<30;attempt++){
   try{result=await chrome.tabs.sendMessage(tab.id,{type:'collect',job_id:job.id});if(result)break;}
   catch{ /* Wait for the portal content script to load. */ }
   await new Promise(resolve=>setTimeout(resolve,500));
  }
  if(!result){
   const page=await chrome.tabs.get(tab.id);
   result={error:{kind:page.url&&!page.url.startsWith('https://portal.pku.edu.cn/publicQuery/')?'access':'network'}};
  }
  await remember(await api('/api/collector/result',{job_id:job.id,...result}));
 }catch(e){
  try{await remember(await api('/api/collector/result',{job_id:job.id,error:{kind:'network'}}));}catch{}
  throw e;
 }finally{active=null;if(tab)try{await chrome.tabs.remove(tab.id);}catch{}}
}
async function tick(){
 if(running)return;
 running=true;
 try{
  while(true){
   // A bounded local wait wakes immediately on a manual request, in any browser.
   // Chrome API calls after each response keep this listener active while Chrome runs.
   const claim=await api('/api/collector/claim',{wait:true},25000);
   if(claim.job)await collectJob(claim.job);
   else await remember(claim.collector);
  }
 }catch(e){await chrome.storage.local.set({connectionError:e.message});await badge('!');}
 finally{running=false;}
}
async function setup(){if(!await chrome.alarms.get('check'))await chrome.alarms.create('check',{periodInMinutes:1});void tick();}
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='check')void tick();});
chrome.runtime.onStartup.addListener(()=>void setup());
chrome.runtime.onInstalled.addListener(()=>void setup());
chrome.runtime.onMessage.addListener((m,s,respond)=>{
 if(s.id!==chrome.runtime.id)return;
 if(m?.type==='progress'){
  if(!active||s.tab?.id!==active.tabId||m.job_id!==active.jobId){respond({error:'采集任务不匹配'});return;}
  api('/api/collector/progress',{job_id:active.jobId,completed:m.completed})
   .then(status=>chrome.storage.local.set({status})).then(()=>respond({ok:true}))
   .catch(e=>respond({error:e.message}));
  return true;
 }
 if(m?.type==='sync'&&!s.tab){
  api('/api/collector/request',{}).then(()=>{void tick();respond({ok:true});}).catch(e=>respond({error:e.message}));
  return true;
 }
});
void setup();
