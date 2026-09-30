// Browser-specific message bridge.
let busy=false;
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(message?.type!=='collect'||sender.id!==chrome.runtime.id||busy)return;
  busy=true;
  PKUCollector.collect(async completed=>{const r=await chrome.runtime.sendMessage({type:'progress',job_id:message.job_id,completed});if(r?.error)throw Error(r.error);}).then(snapshot=>respond({snapshot})).catch(e=>respond({error:{kind:e.kind||'network',message:e.message}})).finally(()=>{busy=false;});
  return true;
});
chrome.runtime.sendMessage({type:'portal-ready'}).catch(()=>{});
