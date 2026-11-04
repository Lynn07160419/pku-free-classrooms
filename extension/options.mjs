import {remoteConfig} from './remote-upload.mjs';
const $=id=>document.getElementById(id);
const {remote}=await chrome.storage.local.get('remote');
$('enabled').checked=Boolean(remote?.enabled);$('url').value=remote?.url||'';$('token').value=remote?.token||'';
let diagnosticRead=0;
async function showDiagnostics(){
 const read=++diagnosticRead;
 try{
  const s=await chrome.storage.local.get(['remote','remoteError','remoteSuccess','remoteSkipped','connectionError','status','remoteAttempt','backgroundVersion']);
  const allowed=await chrome.permissions.contains({origins:['https://39.96.206.228/*']});
  if(read!==diagnosticRead)return;
  const redact=value=>s.remote?.token?String(value).replaceAll(s.remote.token,'[已隐藏密钥]'):String(value);
  const lines=[`已保存的自动上传：${s.remote?.enabled?'开启':'关闭'}`,`服务器访问权限：${allowed?'已允许':'未允许'}`];
  lines.push(`后台版本：${s.backgroundVersion||'旧版，请重新加载扩展'}`);
  if(s.status?.message)lines.push(`采集状态：${redact(s.status.message)}`);
  if(s.remoteAttempt)lines.push(`最近尝试上传：${new Date(s.remoteAttempt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}`);
  if(s.status?.fetched_at)lines.push(`本机课表：${s.status.fetched_at.slice(0,19).replace('T',' ')}`);
  if(s.remoteSuccess)lines.push(`${s.remoteSkipped?'最近确认服务器已有较新课表':'最近上传成功'}：${new Date(s.remoteSuccess).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}`);
  else lines.push('最近上传成功：尚无记录');
  if(s.remoteError)lines.push(`上传错误：${redact(s.remoteError)}`);
  if(s.connectionError)lines.push(`本地连接错误：${redact(s.connectionError)}`);
  if(!s.remoteError&&!s.connectionError&&!s.remoteSuccess&&s.remote?.enabled)lines.push('尚未记录上传结果');
  $('sync-diagnostics').textContent=lines.join('\n');
 }catch{
  if(read===diagnosticRead)$('sync-diagnostics').textContent='状态读取失败，请重新加载扩展后刷新此页。';
 }
}
chrome.storage.onChanged.addListener(()=>void showDiagnostics());
void showDiagnostics();
$('settings').addEventListener('submit',async event=>{
 event.preventDefault();
 try{
  const value=remoteConfig({enabled:$('enabled').checked,url:$('url').value.trim(),token:$('token').value.trim()});
  if(value&&!await chrome.permissions.request({origins:['https://39.96.206.228/*']}))throw Error('需要允许扩展连接服务器');
  await chrome.storage.local.set({remote:value||{enabled:false}});
  await chrome.storage.local.remove(['remoteError','remotePending','remoteNextRetry','remoteSuccess','remoteSkipped','remoteUploadedSnapshot','remoteAttempt']);
  $('message').textContent=value?'已保存。下次采集成功将自动上传；也可从扩展点击“立即同步”。':'已关闭服务器上传';
 }catch(e){$('message').textContent=e.message;}
});
