import {onCommittedInput} from './text-input.mjs';
import {announce} from './motion.mjs';

const MAX_FILE=5*1024*1024,MAX_TOTAL=10*1024*1024,DRAFT='quna:feedback-draft';
const dialog=document.createElement('dialog');
dialog.id='feedback-dialog';dialog.setAttribute('aria-labelledby','feedback-title');
dialog.innerHTML=`<div class="feedback-heading"><h2 id="feedback-title">反馈一下</h2><button type="button" class="text-button feedback-close" aria-label="关闭反馈">×</button></div>
<form id="feedback-form" novalidate>
  <div class="feedback-body"><fieldset>
    <p class="feedback-intro">哪里不顺手，或有什么想法，都可以告诉我。</p>
    <label for="feedback-message">想说什么</label>
    <textarea id="feedback-message" maxlength="5000" rows="5" placeholder="比如：哪一步出了问题，或希望增加什么功能…" aria-describedby="feedback-error"></textarea>
    <div class="feedback-attachments"><button type="button" class="quiet" id="feedback-add">添加图片或文件</button><span>也可以直接粘贴截图</span></div>
    <input id="feedback-files" type="file" multiple hidden>
    <p class="feedback-hint">最多 3 个附件，每个不超过 5 MB，总计不超过 10 MB。</p>
    <ul id="feedback-file-list" aria-label="已添加的附件"></ul>
    <label for="feedback-contact">联系方式 <span class="feedback-hint">选填，方便回复你</span></label>
    <input id="feedback-contact" type="text" maxlength="200" placeholder="微信或邮箱" autocomplete="off">
    <p id="feedback-error" class="feedback-error" role="alert"></p>
    <p id="feedback-upload" role="status" aria-live="polite"></p>
  </fieldset></div>
  <div class="feedback-actions"><div class="feedback-wechat"><span>也可以加微信 <strong>w15016451147</strong></span><button type="button" class="text-button" id="feedback-copy">复制微信</button></div><button class="primary" id="feedback-submit" type="submit">发送反馈</button></div>
</form>
<section class="feedback-success" hidden tabindex="-1"><h3>收到啦，感谢反馈！</h3><p id="feedback-receipt"></p><button type="button" class="quiet" id="feedback-another">再写一条</button><button type="button" class="primary feedback-close">完成</button></section>`;
document.body.append(dialog);
const find=id=>dialog.querySelector('#'+id),form=find('feedback-form'),body=dialog.querySelector('fieldset');
const message=find('feedback-message'),contact=find('feedback-contact'),input=find('feedback-files'),list=find('feedback-file-list');
const error=find('feedback-error'),status=find('feedback-upload'),submit=find('feedback-submit'),success=dialog.querySelector('.feedback-success');
let files=[],requestId=null,sending=false,opener;
const size=bytes=>bytes>=1024*1024?`${(bytes/1024/1024).toFixed(1)} MB`:`${Math.max(1,Math.ceil(bytes/1024))} KB`;
function saveDraft(){
  try{sessionStorage.setItem(DRAFT,JSON.stringify({message:message.value,contact:contact.value,attachments:files.length}));}catch{}
}
try{
  const saved=JSON.parse(sessionStorage.getItem(DRAFT)||'null');
  if(saved){message.value=String(saved.message||'').slice(0,5000);contact.value=String(saved.contact||'').slice(0,200);if(saved.attachments)status.textContent='上次的文字已保留，请重新添加附件。';}
}catch{}
function changed(){requestId=null;error.textContent='';saveDraft();}
onCommittedInput(message,changed);
onCommittedInput(contact,changed);
function renderFiles(){
  list.replaceChildren(...files.map(item=>{
    const row=document.createElement('li');
    if(item.preview){const image=document.createElement('img');image.src=item.preview;image.alt='';row.append(image);}
    const name=document.createElement('span');name.className='feedback-file-name';name.textContent=item.file.name;
    const meta=document.createElement('small');meta.textContent=size(item.file.size);name.append(meta);
    const remove=document.createElement('button');remove.type='button';remove.className='text-button';remove.textContent='移除';remove.setAttribute('aria-label',`移除 ${item.file.name}`);
    remove.addEventListener('click',()=>{if(item.preview)URL.revokeObjectURL(item.preview);files=files.filter(other=>other!==item);changed();renderFiles();find('feedback-add').focus();});
    row.append(name,remove);return row;
  }));
}
function addFiles(incoming){
  if(sending)return;
  const additions=Array.from(incoming).filter(file=>!files.some(item=>item.file.name===file.name&&item.file.size===file.size&&item.file.lastModified===file.lastModified));
  let problem='';
  if(files.length+additions.length>3)problem='一次最多添加 3 个附件，请先移除不需要的文件。';
  else if(additions.some(file=>file.size>MAX_FILE))problem='每个文件不能超过 5 MB，请换一个小一点的文件。';
  else if([...files.map(item=>item.file),...additions].reduce((sum,file)=>sum+file.size,0)>MAX_TOTAL)problem='附件总计不能超过 10 MB，请先移除不需要的文件。';
  else if(additions.some(file=>file.name.length>180))problem='附件名称太长，请缩短文件名后重试。';
  if(problem){error.textContent=problem;return;}
  files.push(...additions.map(file=>({file,preview:/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type)?URL.createObjectURL(file):null})));
  changed();renderFiles();
}
find('feedback-add').addEventListener('click',()=>input.click());
input.addEventListener('change',()=>{addFiles(input.files);input.value='';});
message.addEventListener('paste',event=>{if(event.clipboardData?.files.length){event.preventDefault();addFiles(event.clipboardData.files);}});
// Notices can add a feedback shortcut after the initial page has loaded.
document.addEventListener('click',event=>{
  const trigger=event.target.closest('[data-open-feedback]');
  if(!trigger)return;
  opener=trigger;
  dialog.showModal();
  if(!success.hidden)success.focus();
});
for(const button of dialog.querySelectorAll('.feedback-close'))button.addEventListener('click',()=>dialog.close());
dialog.addEventListener('close',()=>{const target=opener?.getClientRects().length?opener:document.querySelector('.mobile-menu > summary');target?.focus({preventScroll:true});});
window.addEventListener('beforeunload',event=>{if(sending||files.length){event.preventDefault();event.returnValue='';}});
find('feedback-copy').addEventListener('click',async()=>{
  const button=find('feedback-copy');
  try{await navigator.clipboard.writeText('w15016451147');button.textContent='已复制';announce('微信号已复制');}
  catch{button.textContent='请长按微信号复制';}
});
function readFile(file){return new Promise((resolve,reject)=>{
  const reader=new FileReader();reader.onload=()=>resolve({name:file.name,data:String(reader.result).split(',')[1]});reader.onerror=()=>reject(new Error('附件读取失败，请重新添加后再试。'));reader.readAsDataURL(file);
});}
function upload(payload,csrf){return new Promise((resolve,reject)=>{
  const xhr=new XMLHttpRequest();xhr.open('POST','/api/feedback');xhr.timeout=90000;
  xhr.setRequestHeader('Content-Type','application/json');xhr.setRequestHeader('X-CSRF-Token',csrf);
  xhr.upload.onprogress=event=>{if(event.lengthComputable)status.textContent=event.loaded<event.total?`正在上传 ${Math.round(event.loaded/event.total*100)}%…`:'上传完成，正在保存…';};
  xhr.onload=()=>{let result;try{result=JSON.parse(xhr.responseText);}catch{}
    if(xhr.status>=200&&xhr.status<300&&result?.ok)resolve(result);
    else reject(new Error(result?.error||(xhr.status===413?'附件太大，请减少附件后重试。':'暂时无法发送，内容已保留，请重试。')));
  };
  xhr.onerror=xhr.ontimeout=()=>reject(new Error('网络不太顺畅，内容已保留，请重试发送。'));
  xhr.send(JSON.stringify(payload));
});}
form.addEventListener('submit',async event=>{
  event.preventDefault();if(sending)return;
  error.textContent='';
  if(!message.value.trim()&&!files.length){error.textContent='写点内容或添加一个附件，再发送吧。';message.focus();return;}
  sending=true;body.disabled=true;submit.disabled=true;submit.textContent='发送中…';form.setAttribute('aria-busy','true');status.textContent='正在准备发送…';
  try{
    const response=await fetch('/api/feedback/session',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000)});
    const session=await response.json();if(!response.ok)throw new Error(session.error||'暂时无法发送，请重试。');
    requestId||=crypto.randomUUID().replaceAll('-','');
    const page=location.pathname==='/'&&new URLSearchParams(location.search).get('mode')==='range'?'/?mode=range':location.pathname;
    const result=await upload({request_id:requestId,message:message.value,contact:contact.value,page,files:await Promise.all(files.map(item=>readFile(item.file)))},session.csrf);
    for(const item of files)if(item.preview)URL.revokeObjectURL(item.preview);files=[];renderFiles();form.reset();requestId=null;
    try{sessionStorage.removeItem(DRAFT);}catch{}
    status.textContent='';form.hidden=true;success.hidden=false;find('feedback-receipt').textContent=`反馈编号 #${result.id}。内容已送到开发者后台。`;
    if(dialog.open)success.focus();else announce('反馈已发送，感谢！');
  }catch(problem){error.textContent=problem.message||'暂时无法发送，内容已保留，请重试。';status.textContent='';}
  finally{sending=false;body.disabled=false;submit.disabled=false;submit.textContent='发送反馈';form.removeAttribute('aria-busy');}
});
find('feedback-another').addEventListener('click',()=>{success.hidden=true;form.hidden=false;message.focus();});
