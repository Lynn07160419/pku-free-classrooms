const panel=document.getElementById('feedback-inbox'),list=document.getElementById('feedback-records');
const status=document.getElementById('feedback-admin-status'),more=document.getElementById('feedback-more'),refresh=document.getElementById('feedback-refresh');
const count=document.getElementById('feedback-unhandled');
const dates=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'});
let next=null,version=0;
const el=(tag,text,className='')=>{const node=document.createElement(tag);node.textContent=text;node.className=className;return node;};
async function request(path,options={},ticket=version){
  const response=await fetch(path,{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(15000),...options});
  const data=await response.json();
  if(response.status===401||response.status===403){if(ticket===version)window.dispatchEvent(new CustomEvent('admin-auth-required',{detail:{status:response.status}}));throw new Error('请重新登录管理员账号');}
  if(!response.ok)throw new Error(data.error||'读取反馈失败，请重试');
  return data;
}
export function clearFeedbackAdmin(){version++;panel.hidden=true;panel.open=false;list.replaceChildren();status.textContent='';count.textContent='';more.hidden=true;next=null;}
function record(item){
  const row=el('article','','feedback-record'),heading=el('div','','feedback-record-heading');
  const time=el('time',dates.format(new Date(item.created*1000)));time.dateTime=new Date(item.created*1000).toISOString();
  heading.append(el('strong',`#${item.id} · ${item.username||'未登录访客'}`),time);row.append(heading);
  if(item.message)row.append(el('p',item.message,'feedback-record-message'));
  if(item.contact)row.append(el('p',`联系方式：${item.contact}`,'feedback-record-contact'));
  const pages={'/':'空闲教室','/?mode=range':'安排一段时间','/my/':'我的课表','/admin/':'后台'};
  if(pages[item.page])row.append(el('p',`提交页面：${pages[item.page]}`,'stats-note'));
  if(item.files.length){
    const files=el('ul','','feedback-record-files');
    for(const file of item.files){const link=el('a',`${file.name}（${Math.max(1,Math.ceil(file.size/1024))} KB）`);link.href='/api/feedback/admin/files/'+file.id;link.download=file.name;const li=el('li','');li.append(link);files.append(li);}
    row.append(files);
  }
  const button=el('button','','text-button');button.type='button';
  const feedback=el('span','','stats-note');feedback.setAttribute('role','status');
  const render=()=>{button.textContent=item.handled?'恢复未处理':'标记已处理';button.setAttribute('aria-pressed',String(Boolean(item.handled)));};render();
  button.addEventListener('click',async()=>{
    if(button.disabled)return;button.disabled=true;feedback.textContent='';const ticket=version;
    try{
      const {csrf}=await request('/api/feedback/session',{},ticket);
      if(ticket!==version)return;
      const result=await request('/api/feedback/admin/'+item.id,{method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({handled:!item.handled})},ticket);
      if(ticket!==version)return;
      count.dataset.count=String(Math.max(0,Number(count.dataset.count)+(result.handled?-1:1)));count.textContent=`${count.dataset.count} 条未处理`;
      item.handled=result.handled;render();feedback.textContent=result.handled?'已处理':'已恢复未处理';
    }catch(error){if(ticket===version)feedback.textContent=error.message;}
    finally{button.disabled=false;}
  });
  const actions=el('div','','feedback-record-heading');actions.append(button,feedback);row.append(actions);return row;
}
async function load(append=false){
  const ticket=++version;panel.hidden=false;refresh.disabled=more.disabled=true;status.textContent='正在读取反馈…';
  try{
    const data=await request('/api/feedback/admin'+(append&&next?'?before='+next:''));
    if(ticket!==version)return;
    if(!append)list.replaceChildren();list.append(...data.items.map(record));next=data.next;more.hidden=!next;
    count.dataset.count=String(data.unhandled);count.textContent=`${data.unhandled} 条未处理`;status.textContent=list.children.length?'':'还没有收到反馈。';
  }catch(error){if(ticket===version)status.textContent=error.message;}
  finally{if(ticket===version)refresh.disabled=more.disabled=false;}
}
export function loadFeedbackAdmin(){return load();}
refresh.addEventListener('click',()=>void load());more.addEventListener('click',()=>void load(true));
