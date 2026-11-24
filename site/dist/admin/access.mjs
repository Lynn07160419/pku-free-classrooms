const $=id=>document.getElementById(id);
const panel=$('access-admin'),feedback=$('access-feedback');
const recordStatus={verified:'有效',revoked:'已撤销',expired:'已过期',network_removed:'地址段已移除',source_disabled:'验证方式已停用'};
const recordTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
let current=null,busy=false;
async function request(path,body,method='POST'){
  const options={credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)};
  if(body!==undefined){
    const response=await fetch('/api/auth/session',options);
    if(!response.ok)throw Error('登录已过期，请刷新后登录');
    const session=await response.json();
    Object.assign(options,{method,headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrf},body:JSON.stringify(body)});
  }
  const response=await fetch(path,options),result=await response.json();
  if(!response.ok)throw Object.assign(Error(result.error||'暂时无法保存，请重试'),{status:response.status});
  return result;
}
function render(){
  for(const button of panel.querySelectorAll('[data-access-mode]'))button.setAttribute('aria-pressed',String(button.dataset.accessMode===current.settings.mode));
  const form=$('transition-form');
  $('library-verification-enabled').checked=!!current.settings.library_verification_enabled;
  form.elements.transition_enabled.checked=current.settings.transition_enabled;
  for(const name of ['transition_start','transition_end'])form.elements[name].value=current.settings[name];
  $('networks-form').elements.networks.value=current.settings.networks.map(row=>`${row.cidr} ${row.label}`).join('\n');
  if(current.counts)$('campus-counts').textContent=`当前有效：浏览器验证 ${current.counts.browsers} 条，账号绑定 ${current.counts.accounts} 个`;
}
export async function loadAccessAdmin(){
  try{
    current=await request('/api/me/access-settings');render();panel.hidden=false;
    if($('campus-records').open)await loadRecords();
  }catch(error){panel.hidden=true;current=null;clearRecords();}
}
async function save(changes){
  if(busy||!current)return;
  busy=true;feedback.className='';feedback.textContent='正在保存…';
  const controls=panel.querySelectorAll('.access-modes button,.access-form button,#library-verification-enabled');
  for(const button of controls)button.disabled=true;
  try{
    current={...current,...await request('/api/me/access-settings',{revision:current.revision,changes},'PATCH')};
    render();feedback.textContent=changes.mode?'访问模式已更新，立即生效。':'设置已保存。';
    await loadAccessAdmin();
  }catch(error){
    render();
    feedback.textContent=error.message;feedback.className='error';
    if(error.status===409)await loadAccessAdmin();
    if([401,403].includes(error.status))panel.hidden=true;
  }finally{busy=false;for(const button of controls)button.disabled=false;}
}
for(const button of panel.querySelectorAll('[data-access-mode]'))button.onclick=()=>{
  if(button.dataset.accessMode!==current?.settings.mode)void save({mode:button.dataset.accessMode});
};
$('transition-form').onsubmit=event=>{
  event.preventDefault();const form=event.currentTarget;
  void save({transition_enabled:form.elements.transition_enabled.checked,transition_start:form.elements.transition_start.value,transition_end:form.elements.transition_end.value});
};
$('library-verification-enabled').onchange=event=>{
  void save({library_verification_enabled:event.currentTarget.checked});
};
$('networks-form').onsubmit=event=>{
  event.preventDefault();
  const networks=event.currentTarget.elements.networks.value.trim().split('\n').map(line=>{
    const [cidr,...label]=line.trim().split(/\s+/);return {cidr,label:label.join(' ')};
  });
  void save({networks});
};
function recordRow(name,status,notes){
  const row=document.createElement('div');row.className='campus-record';
  const info=document.createElement('div');info.className='campus-record-info';
  const title=document.createElement('div');title.className='campus-record-title';
  const text=document.createElement('strong');text.textContent=name;
  const state=document.createElement('span');state.className='campus-record-status';
  state.dataset.status=status;state.textContent=recordStatus[status]||'状态未知';
  title.append(text,state);info.append(title);
  for(const note of notes){const small=document.createElement('small');small.textContent=note;info.append(small);}
  row.append(info);return row;
}
function browserRow(browser){
  return recordRow(`浏览器 ${browser.id}`,browser.status,[
    `${browser.network_label} · ${browser.account_count?`关联 ${browser.account_count} 个账号`:'未绑定账号'}`,
    `验证于 ${recordTime.format(browser.verified_at*1000)}`,
    `到期于 ${recordTime.format(browser.expires*1000)}`,
  ]);
}
function accountRow(user){
  const row=recordRow(user.username,user.status,[user.network_label,`验证于 ${recordTime.format(user.verified_at*1000)}`]);
  const button=document.createElement('button');button.type='button';button.className='text-button';
  button.textContent='撤销资格';button.disabled=user.status==='revoked';
  button.setAttribute('aria-label',`撤销 ${user.username} 的校园网资格`);
  button.onclick=async()=>{
    button.disabled=true;
    try{await request('/api/me/campus-revoke',{user_id:user.id});await loadAccessAdmin();}
    catch(error){feedback.textContent=error.message;feedback.className='error';button.disabled=false;}
  };
  row.append(button);return row;
}
let recordsVersion=0;
function clearRecords(){
  recordsVersion++;
  $('campus-browser-list').replaceChildren();$('campus-user-list').replaceChildren();
}
async function loadRecordList(path,key,listId,emptyMessage,renderRow,version){
  const list=$(listId);list.textContent='正在读取…';
  try{
    const result=await request(path);
    if(version!==recordsVersion)return;
    list.replaceChildren(...result[key].map(renderRow));
    if(!result[key].length)list.textContent=emptyMessage;
  }catch(error){
    if(version!==recordsVersion)return;
    if([401,403].includes(error.status)){
      panel.hidden=true;current=null;clearRecords();
    }else{
      list.textContent='暂时无法读取记录，请点击页面顶部“刷新”重试。';
    }
  }
}
async function loadRecords(){
  const version=++recordsVersion;
  await Promise.all([
    loadRecordList('/api/me/campus-browsers','browsers','campus-browser-list','还没有浏览器验证记录。',browserRow,version),
    loadRecordList('/api/me/campus-users','users','campus-user-list','还没有账号绑定记录。浏览器验证无需登录。',accountRow,version),
  ]);
}
$('campus-records').ontoggle=()=>{if($('campus-records').open&&!panel.hidden)void loadRecords();};
