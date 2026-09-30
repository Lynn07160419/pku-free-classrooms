async function show(){const {status,connectionError,remote,remoteError,remoteSuccess}=await chrome.storage.local.get(['status','connectionError','remote','remoteError','remoteSuccess']);document.getElementById('remote-status').textContent=remote?.enabled?(remoteError|| (remoteSuccess?'服务器已同步 · '+new Date(remoteSuccess).toLocaleTimeString():'服务器同步已开启')):'';document.getElementById('status').textContent=connectionError||status?.message||'请启动本地预览服务';}
document.getElementById('sync').onclick=async()=>{const b=document.getElementById('sync');b.disabled=true;document.getElementById('status').textContent='正在同步…';try{const r=await chrome.runtime.sendMessage({type:'sync'});if(r?.error)document.getElementById('status').textContent=r.error;else await show();}finally{b.disabled=false;}};void show();

document.getElementById('settings').onclick=event=>{event.preventDefault();void chrome.runtime.openOptionsPage();};
chrome.storage.onChanged.addListener(()=>void show());
