const $=id=>document.getElementById(id);
const panel=$('access-admin'),feedback=$('access-feedback');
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
  form.elements.transition_enabled.checked=current.settings.transition_enabled;
  for(const name of ['transition_start','transition_end'])form.elements[name].value=current.settings[name];
  $('networks-form').elements.networks.value=current.settings.networks.map(row=>`${row.cidr} ${row.label}`).join('\n');
  if(current.counts)$('campus-counts').textContent=`已识别 ${current.counts.browsers} 个浏览器，已绑定 ${current.counts.accounts} 个账号`;
}
export async function loadAccessAdmin(){
  try{current=await request('/api/me/access-settings');render();panel.hidden=false;}
  catch(error){panel.hidden=true;}
}
async function save(changes){
  if(busy||!current)return;
  busy=true;feedback.className='';feedback.textContent='正在保存…';
  for(const button of panel.querySelectorAll('button'))button.disabled=true;
  try{
    current={...current,...await request('/api/me/access-settings',{revision:current.revision,changes},'PATCH')};
    render();feedback.textContent=changes.mode?'访问模式已更新，立即生效。':'设置已保存。';
  }catch(error){
    feedback.textContent=error.message;feedback.className='error';
    if(error.status===409)await loadAccessAdmin();
    if([401,403].includes(error.status))panel.hidden=true;
  }finally{busy=false;for(const button of panel.querySelectorAll('button'))button.disabled=false;}
}
for(const button of panel.querySelectorAll('[data-access-mode]'))button.onclick=()=>{
  if(button.dataset.accessMode!==current?.settings.mode)void save({mode:button.dataset.accessMode});
};
$('transition-form').onsubmit=event=>{
  event.preventDefault();const form=event.currentTarget;
  void save({transition_enabled:form.elements.transition_enabled.checked,transition_start:form.elements.transition_start.value,transition_end:form.elements.transition_end.value});
};
$('networks-form').onsubmit=event=>{
  event.preventDefault();
  const networks=event.currentTarget.elements.networks.value.trim().split('\n').map(line=>{
    const [cidr,...label]=line.trim().split(/\s+/);return {cidr,label:label.join(' ')};
  });
  void save({networks});
};
async function loadUsers(){
  const list=$('campus-user-list');list.textContent='正在读取…';
  try{
    const {users}=await request('/api/me/campus-users');list.replaceChildren();
    if(!users.length){list.textContent='还没有绑定账号的验证记录。';return;}
    for(const user of users){
      const row=document.createElement('div');row.className='campus-user';
      const text=document.createElement('span');text.textContent=user.username;
      const note=document.createElement('small');note.textContent=user.revoked_at?'已撤销':`${user.network} 验证通过`;
      const button=document.createElement('button');button.type='button';button.className='text-button';button.textContent='撤销资格';button.disabled=!!user.revoked_at;
      button.onclick=async()=>{
        button.disabled=true;
        try{await request('/api/me/campus-revoke',{user_id:user.id});await loadUsers();await loadAccessAdmin();}
        catch(error){feedback.textContent=error.message;feedback.className='error';button.disabled=false;}
      };
      text.append(note);row.append(text,button);list.append(row);
    }
  }catch(error){list.textContent=error.message;}
}
$('campus-users').ontoggle=()=>{if($('campus-users').open)void loadUsers();};
