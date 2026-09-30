import {remoteConfig} from './remote-upload.mjs';
const $=id=>document.getElementById(id);
const {remote}=await chrome.storage.local.get('remote');
$('enabled').checked=Boolean(remote?.enabled);$('url').value=remote?.url||'';$('token').value=remote?.token||'';
$('settings').addEventListener('submit',async event=>{
 event.preventDefault();
 try{
  const value=remoteConfig({enabled:$('enabled').checked,url:$('url').value.trim(),token:$('token').value.trim()});
  if(value&&!await chrome.permissions.request({origins:['https://39.96.206.228/*']}))throw Error('需要允许扩展连接服务器');
  await chrome.storage.local.set({remote:value||{enabled:false}});
  await chrome.storage.local.remove(['remoteError','remotePending','remoteNextRetry','remoteSuccess','remoteSkipped']);
  $('message').textContent=value?'已保存。下次采集成功将自动上传；也可从扩展点击“立即同步”。':'已关闭服务器上传';
 }catch(e){$('message').textContent=e.message;}
});
