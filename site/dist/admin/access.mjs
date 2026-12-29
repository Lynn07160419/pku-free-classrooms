const $=id=>document.getElementById(id);
const panel=$('access-admin'),feedback=$('access-feedback');
const recordStatus={verified:'有效',revoked:'已撤销',expired:'已过期',network_removed:'地址段已移除',source_disabled:'验证方式已停用'};
const recordTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
let current=null,busy=false,authVersion=0,loadVersion=0,recordsVersion=0,pendingConfirmation=null;
const refreshStatus=document.createElement('p');
refreshStatus.className='stats-note access-refresh-status';refreshStatus.setAttribute('role','status');refreshStatus.hidden=true;
panel.before(refreshStatus);
const forms=Object.fromEntries(['transition','networks'].map(name=>{
  const form=$(name+'-form'),status=document.createElement('p');
  status.className='stats-note';status.setAttribute('role','status');status.hidden=true;
  form.querySelector('button').before(status);
  const state={form,status,dirty:false,version:0};
  form.addEventListener('input',()=>{
    state.dirty=true;state.version++;status.hidden=false;status.textContent='有未保存的修改';
  });
  return [name,state];
}));
const recordLists=Object.fromEntries([['browsers','campus-browser-list'],['users','campus-user-list']].map(([key,id])=>{
  const list=$(id),status=document.createElement('p');status.className='stats-note campus-record-status-message';status.setAttribute('role','status');status.hidden=true;list.before(status);
  return [key,{list,status,loaded:false}];
}));
function setRefreshStatus(message){refreshStatus.textContent=message;refreshStatus.hidden=!message;}
function dismissConfirmation(restoreFocus=true){
  const pending=pendingConfirmation;if(!pending)return;
  pendingConfirmation=null;pending.wrapper.remove();pending.trigger.removeAttribute('aria-expanded');pending.trigger.removeAttribute('aria-controls');
  if(restoreFocus&&pending.trigger.isConnected){
    const target=pending.trigger.disabled?pending.trigger.closest('.campus-record'):pending.trigger;
    if(target){if(target!==pending.trigger)target.tabIndex=-1;target.focus();}
  }
}
function confirmAction({trigger,host,message,label,working,action}){
  if(busy||!current)return;
  dismissConfirmation(false);
  const wrapper=document.createElement('div');wrapper.className='access-confirmation';wrapper.id='access-confirmation';wrapper.setAttribute('role','group');wrapper.setAttribute('aria-label',label);
  const note=document.createElement('p');note.className='stats-note';note.textContent=message;
  const actions=document.createElement('div');actions.className='access-confirmation-actions';
  const confirm=document.createElement('button');confirm.type='button';confirm.className='quiet';confirm.textContent=label;
  const cancel=document.createElement('button');cancel.type='button';cancel.className='text-button';cancel.textContent='取消';
  actions.append(confirm,cancel);wrapper.append(note,actions);host.append(wrapper);
  const pending={trigger,wrapper};pendingConfirmation=pending;
  trigger.setAttribute('aria-expanded','true');trigger.setAttribute('aria-controls',wrapper.id);
  cancel.onclick=()=>dismissConfirmation();
  wrapper.addEventListener('keydown',event=>{if(event.key==='Escape'&&!busy){event.preventDefault();event.stopPropagation();dismissConfirmation();}});
  confirm.onclick=async()=>{
    if(busy||pendingConfirmation!==pending)return;
    const version=authVersion;confirm.disabled=true;cancel.disabled=true;confirm.textContent=working;wrapper.setAttribute('aria-busy','true');
    const saved=await action();
    if(version!==authVersion||pendingConfirmation!==pending)return;
    if(saved)dismissConfirmation();
    else{confirm.disabled=false;cancel.disabled=false;confirm.textContent=label;wrapper.setAttribute('aria-busy','false');confirm.focus();}
  };
  confirm.focus();
}
export function clearAccessAdmin(){
  authVersion++;loadVersion++;current=null;busy=false;panel.hidden=true;panel.setAttribute('aria-busy','false');
  clearExams();
  dismissConfirmation(false);feedback.textContent='';feedback.className='';setRefreshStatus('');clearRecords();
  for(const state of Object.values(forms)){
    state.dirty=false;state.version++;state.status.textContent='';state.status.hidden=true;
    state.form.reset();
    for(const field of state.form.querySelectorAll('input,textarea')){if(field.type==='checkbox')field.checked=false;else field.value='';}
  }
  $('library-verification-enabled').checked=false;$('campus-counts').textContent='';
  for(const button of panel.querySelectorAll('[data-access-mode]'))button.setAttribute('aria-pressed','false');
  for(const control of panel.querySelectorAll('button,#library-verification-enabled'))control.disabled=false;
}
function requireLogin(status){
  clearAccessAdmin();window.dispatchEvent(new CustomEvent('admin-auth-required',{detail:{status}}));
}
async function checkResponse(response,version){
  if(version!==authVersion)throw Object.assign(Error('登录状态已更新，请重试'),{stale:true});
  if([401,403].includes(response.status))requireLogin(response.status);
  const result=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(Error(result?.error||([401,403].includes(response.status)?'登录已过期，请重新登录':'暂时无法读取或保存，请重试')),{status:response.status});
  if(!result)throw Error('服务器返回内容无效，请重试');
  return result;
}
async function request(path,body,method='POST'){
  const version=authVersion;
  const options={credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)};
  if(body!==undefined){
    const session=await checkResponse(await fetch('/api/auth/session',options),version);
    if(version!==authVersion)throw Error('登录状态已改变，请重新登录');
    Object.assign(options,{method,headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrf},body:JSON.stringify(body)});
  }
  return checkResponse(await fetch(path,options),version);
}
function render(){
  if(!current)return;
  for(const button of panel.querySelectorAll('[data-access-mode]'))button.setAttribute('aria-pressed',String(button.dataset.accessMode===current.settings.mode));
  $('library-verification-enabled').checked=!!current.settings.library_verification_enabled;
  if(!forms.transition.dirty){
    const form=forms.transition.form;form.elements.transition_enabled.checked=current.settings.transition_enabled;
    for(const name of ['transition_start','transition_end'])form.elements[name].value=current.settings[name];
  }
  if(!forms.networks.dirty)forms.networks.form.elements.networks.value=current.settings.networks.map(row=>`${row.cidr} ${row.label}`).join('\n');
  if(current.counts)$('campus-counts').textContent=`当前有效：浏览器验证 ${current.counts.browsers} 条，账号绑定 ${current.counts.accounts} 个`;
}
export async function loadAccessAdmin(){
  if(busy)return;
  const version=++loadVersion,auth=authVersion;
  panel.setAttribute('aria-busy','true');setRefreshStatus(current?'正在刷新访问设置…':'正在读取访问设置…');
  try{
    const result=await request('/api/me/access-settings');if(version!==loadVersion||auth!==authVersion)return;
    current=result;render();panel.hidden=false;
    exams.hidden=false;
    if(exams.open&&!examDirty())void readExams();
    setRefreshStatus(Object.values(forms).some(state=>state.dirty)?'访问设置已更新，未保存的修改已保留。':'');
    if($('campus-records').open)await loadRecords();
  }catch(error){
    if(version!==loadVersion||auth!==authVersion)return;
    if(current)setRefreshStatus('刷新失败，已保留原设置与未保存的修改。请重试。');
    else{panel.hidden=true;setRefreshStatus('暂时无法读取访问设置，请点击页面顶部“刷新”重试。');}
  }finally{if(version===loadVersion&&auth===authVersion)panel.setAttribute('aria-busy','false');}
}
function lockControls(){
  const controls=[...panel.querySelectorAll('button,#library-verification-enabled')].map(control=>[control,control.disabled]);
  for(const [control] of controls)control.disabled=true;
  return ()=>{for(const [control,disabled] of controls)if(control.isConnected)control.disabled=disabled;};
}
async function save(changes,group){
  if(busy||!current)return false;
  busy=true;loadVersion++;stopRecordLoads();const auth=authVersion,state=forms[group],submittedVersion=state?.version;
  const unlock=lockControls();feedback.className='';feedback.textContent=changes.mode?'正在切换访问模式…':'正在保存…';
  let saved=false,conflict=false;
  try{
    const result=await request('/api/me/access-settings',{revision:current.revision,changes},'PATCH');
    if(auth!==authVersion)return false;
    current={...current,...result};saved=true;
    if(state){
      if(state.version===submittedVersion)state.dirty=false;
      state.status.hidden=false;state.status.textContent=state.dirty?'本次修改已保存，还有未保存的修改。':'已保存';
    }
    render();feedback.textContent=changes.mode?'访问模式已更新，立即生效。':'设置已保存。';
  }catch(error){
    if(auth!==authVersion)return false;
    render();feedback.textContent=error.message;feedback.className='error';conflict=error.status===409;
    if(state){state.status.hidden=false;state.status.textContent='保存失败，修改已保留，可重试。';}
  }finally{
    if(auth===authVersion){busy=false;unlock();}
  }
  if(saved||conflict)void loadAccessAdmin();
  return saved;
}
const modeImpact={public:'所有人都能访问本站。',verified:'校园网、已验证的浏览器和账号可以访问；其他访问者需先完成验证。',strict:'每次访问都须处于校园网环境，已验证的账号和浏览器也不例外。'};
for(const button of panel.querySelectorAll('[data-access-mode]'))button.onclick=()=>{
  if(busy||!current)return;
  if(button.dataset.accessMode===current.settings.mode){dismissConfirmation(false);return;}
  const host=panel.querySelector('.access-modes'),name=button.querySelector('strong').textContent;
  let after=panel.querySelector('.access-mode-confirmation');
  if(!after){after=document.createElement('div');after.className='access-mode-confirmation';host.after(after);}
  confirmAction({trigger:button,host:after,message:`将全站访问模式切换为“${name}”。${modeImpact[button.dataset.accessMode]}`,label:`切换为${name}`,working:'正在切换…',action:()=>save({mode:button.dataset.accessMode})});
};
forms.transition.form.onsubmit=event=>{
  event.preventDefault();const form=event.currentTarget;
  void save({transition_enabled:form.elements.transition_enabled.checked,transition_start:form.elements.transition_start.value,transition_end:form.elements.transition_end.value},'transition');
};
$('library-verification-enabled').onchange=event=>{void save({library_verification_enabled:event.currentTarget.checked});};
forms.networks.form.onsubmit=event=>{
  event.preventDefault();
  const networks=event.currentTarget.elements.networks.value.trim().split('\n').map(line=>{
    const [cidr,...label]=line.trim().split(/\s+/);return {cidr,label:label.join(' ')};
  });
  void save({networks},'networks');
};
function recordRow(name,status,notes){
  const row=document.createElement('div');row.className='campus-record';
  const info=document.createElement('div');info.className='campus-record-info';
  const title=document.createElement('div');title.className='campus-record-title';
  const text=document.createElement('strong');text.textContent=name;
  const state=document.createElement('span');state.className='campus-record-status';state.dataset.status=status;state.textContent=recordStatus[status]||'状态未知';
  title.append(text,state);info.append(title);
  for(const note of notes){const small=document.createElement('small');small.textContent=note;info.append(small);}
  row.append(info);return row;
}
function browserRow(browser){
  return recordRow(`浏览器 ${browser.id}`,browser.status,[
    `${browser.network_label} · ${browser.account_count?`关联 ${browser.account_count} 个账号`:'未绑定账号'}`,
    `验证于 ${recordTime.format(browser.verified_at*1000)}`,`到期于 ${recordTime.format(browser.expires*1000)}`,
  ]);
}
async function revoke(user,row,button){
  if(busy||!current)return false;
  busy=true;loadVersion++;stopRecordLoads();const auth=authVersion,unlock=lockControls();let saved=false;
  feedback.className='';feedback.textContent=`正在撤销“${user.username}”的资格…`;
  try{
    await request('/api/me/campus-revoke',{user_id:user.id});if(auth!==authVersion)return false;
    saved=true;user.status='revoked';const status=row.querySelector('.campus-record-status');status.dataset.status='revoked';status.textContent='已撤销';
    feedback.textContent=`已撤销“${user.username}”及其关联浏览器的资格。`;
  }catch(error){if(auth===authVersion){feedback.textContent=error.message;feedback.className='error';}}
  finally{if(auth===authVersion){busy=false;unlock();if(saved)button.disabled=true;}}
  if(saved)void loadAccessAdmin();return saved;
}
function accountRow(user){
  const row=recordRow(user.username,user.status,[user.network_label,`验证于 ${recordTime.format(user.verified_at*1000)}`]);
  const button=document.createElement('button');button.type='button';button.className='text-button';button.textContent='撤销资格';button.disabled=user.status==='revoked';
  button.setAttribute('aria-label',`撤销 ${user.username} 的校园网资格`);
  button.onclick=()=>confirmAction({trigger:button,host:row.querySelector('.campus-record-info'),message:`撤销“${user.username}”的校园网资格，同时撤销该账号关联的浏览器验证。回到校园网后可以重新验证。`,label:'确认撤销资格',working:'正在撤销…',action:()=>revoke(user,row,button)});
  row.append(button);return row;
}
function stopRecordLoads(){
  recordsVersion++;
  for(const {list,status} of Object.values(recordLists)){
    list.setAttribute('aria-busy','false');
    if(status.textContent.startsWith('正在')){status.textContent='';status.hidden=true;}
  }
}
function clearRecords(){
  recordsVersion++;
  for(const state of Object.values(recordLists)){state.list.replaceChildren();state.list.setAttribute('aria-busy','false');state.status.textContent='';state.status.hidden=true;state.loaded=false;}
}
async function loadRecordList(path,key,emptyMessage,renderRow,version,auth){
  const state=recordLists[key],{list,status}=state;list.setAttribute('aria-busy','true');status.hidden=false;status.textContent=state.loaded?'正在刷新记录…':'正在读取记录…';
  try{
    const result=await request(path);if(version!==recordsVersion||auth!==authVersion)return;
    const rows=result[key].map(renderRow);
    if(pendingConfirmation&&list.contains(pendingConfirmation.wrapper))dismissConfirmation(false);
    list.replaceChildren(...rows);if(!rows.length)list.textContent=emptyMessage;
    state.loaded=true;status.hidden=true;status.textContent='';
  }catch(error){
    if(version!==recordsVersion||auth!==authVersion)return;
    status.textContent=state.loaded?'刷新失败，已保留原记录。请点击页面顶部“刷新”重试。':'暂时无法读取记录，请点击页面顶部“刷新”重试。';
  }finally{if(version===recordsVersion&&auth===authVersion)list.setAttribute('aria-busy','false');}
}
async function loadRecords(){
  const version=++recordsVersion,auth=authVersion;
  await Promise.all([
    loadRecordList('/api/me/campus-browsers','browsers','还没有浏览器验证记录。',browserRow,version,auth),
    loadRecordList('/api/me/campus-users','users','还没有账号绑定记录。浏览器验证无需登录。',accountRow,version,auth),
  ]);
}
$('campus-records').ontoggle=()=>{if($('campus-records').open&&!panel.hidden&&!busy)void loadRecords();};

// Keep the reviewed schedule separate. Editing the supplement cannot erase a published exam.
const exams=$('exam-admin'),examForm=$('exam-form'),examText=$('exam-rows');
const examStatus=$('exam-status'),examSave=examForm.querySelector('button');
const examPath='/api/me/exam-schedule';
let examState=null,examOriginal='',examBusy=false;
function examDirty(){return examOriginal!==examText.value;}
function clearExams(){
  exams.hidden=true;exams.open=false;examForm.hidden=true;
  examState=null;examOriginal=examText.value=examStatus.textContent='';
  $('exam-overview').textContent=$('exam-checks').textContent='';
  examBusy=examText.disabled=false;examSave.disabled=true;
}
function showExams(result){
  const {verified,events,term,checks}=result;
  examState=result;
  examOriginal=examText.value=events.map(row=>row.join(' ')).join('\n');
  $('exam-overview').textContent=term.join(' 至 ')+'　已核对 '+verified+' 条，另补录 '+events.length+' 条。';
  $('exam-checks').textContent=checks.checked?[
    checks.checked+' 检查了 '+checks.count+' 个来源。',
    checks.changed.length?'有更新，待核对的有 '+checks.changed.join('、')+'。':'',
    checks.failed.length?'暂时无法读取 '+checks.failed.join('、')+'。':''
  ].filter(Boolean).join(' '):'';
  examForm.hidden=false;examSave.disabled=true;
}
async function readExams(){
  if(examBusy||!current||examDirty())return;
  examBusy=true;const auth=authVersion;
  examStatus.textContent='正在读取考场…';
  try{
    const result=await request(examPath);
    if(auth!==authVersion||examDirty())return;
    showExams(result);examStatus.textContent='';
  }catch(error){
    if(auth===authVersion)examStatus.textContent=error.message;
  }finally{if(auth===authVersion){examBusy=false;examSave.disabled=!examDirty();}}
}
exams.ontoggle=()=>{if(exams.open&&!exams.hidden)void readExams();};
examText.oninput=()=>{
  dismissConfirmation(false);
  examSave.disabled=examBusy||!examDirty();
  examStatus.textContent=examDirty()?'补录尚未保存。':'';
};
examForm.onsubmit=event=>{
  event.preventDefault();
  if(!examState||examBusy||!examDirty())return;
  const text=examText.value,auth=authVersion,rows=new Set(text.trim().split('\n').map(x=>x.trim()).filter(Boolean));
  const removed=examOriginal.split('\n').filter(x=>x&&!rows.has(x)).length;
  const save=async()=>{
    if(auth!==authVersion||examBusy||examText.value!==text)return false;
    examBusy=examSave.disabled=examText.disabled=true;examStatus.textContent='正在核对并保存…';
    try{
      const result=await request(examPath,{revision:examState.revision,text});
      if(auth!==authVersion)return false;
      showExams(result);
      examStatus.textContent='已保存，去重后共补录 '+result.events.length+' 条。';
      return true;
    }catch(error){
      if(auth===authVersion)examStatus.textContent=error.message;
      return false;
    }finally{
      if(auth===authVersion){examBusy=examText.disabled=false;examSave.disabled=!examDirty();}
    }
  };
  if(removed)confirmAction({trigger:examSave,host:examForm,message:'将移除或更改 '+removed+' 条原有补录，已核对的官网记录不受影响。',label:'确认保存',working:'保存中…',action:save});
  else void save();
};
