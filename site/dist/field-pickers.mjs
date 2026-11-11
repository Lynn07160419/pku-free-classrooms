// Shared page-owned selectors. Native fields keep values and validation only.
const fields=new Map(),nativePopover=typeof HTMLElement.prototype.showPopover==='function';let active=null,panel=null,serial=0;
const button=(text,action,cls='')=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.className=cls;b.onclick=action;return b;};
const localToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const dateOf=s=>new Date(s+'T12:00:00');
const nameOf=el=>{if(el.getAttribute('aria-label'))return el.getAttribute('aria-label');const label=el.labels?.[0]?.cloneNode(true);label?.querySelectorAll('input,select,button,.web-field,.field-help,small').forEach(n=>n.remove());return label?.textContent.trim()||({date:'选择日期',time:'选择时间'}[el.type])||'请选择';};

function sync(entry){
  const {el,trigger,wrap}=entry;
  const text=el.tagName==='SELECT'?(el.selectedOptions[0]?.textContent||'请选择'):
    el.value?(el.type==='date'?el.value.replaceAll('-','/'):el.value):el.type==='date'?'请选择日期':'请选择时间';
  if(trigger.firstElementChild.textContent!==text)trigger.firstElementChild.textContent=text;
  trigger.disabled=el.disabled;wrap.hidden=el.hidden;
  trigger.classList.toggle('placeholder',!el.value);
  trigger.setAttribute('aria-label',`${nameOf(el)}：${text}`);
  trigger.setAttribute('aria-required',String(el.required));
  trigger.setAttribute('aria-invalid',el.getAttribute('aria-invalid')||'false');
}
export function syncPickers(){for(const entry of fields.values())sync(entry);}
function close(restore=true){
  const previous=active;active=null;
  if(panel){if(nativePopover&&panel.matches(':popover-open'))panel.hidePopover();panel.remove();panel=null;}
  if(previous){previous.trigger.setAttribute('aria-expanded','false');if(restore)previous.trigger.focus();}
}
function choose(value){
  const entry=active;if(!entry)return;
  entry.el.value=value;
  entry.el.dispatchEvent(new Event('input',{bubbles:true}));
  entry.el.dispatchEvent(new Event('change',{bubbles:true}));
  syncPickers();close();
}
function position(){
  if(!panel||!active)return;
  const stickyOffset=active.trigger.closest('dialog')?0:parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)||0;
  const topInset=Math.max(8,stickyOffset);
  panel.style.maxHeight=stickyOffset?`min(420px, calc(100dvh - ${topInset+8}px))`:'';
  const r=active.trigger.getBoundingClientRect(),p=panel.getBoundingClientRect();
  const top=r.bottom+p.height+14<=innerHeight?r.bottom+6:r.top-p.height-6;
  panel.style.left=Math.max(8,Math.min(r.left,innerWidth-p.width-8))+'px';
  panel.style.top=Math.max(topInset,Math.min(top,innerHeight-p.height-8))+'px';
}
function options(entry){
  panel.setAttribute('role','listbox');
  for(const option of entry.el.options){
    if(option.disabled||option.hidden)continue;
    const b=button(option.textContent,()=>choose(option.value),'picker-option');
    b.setAttribute('role','option');b.setAttribute('aria-selected',String(option.selected));
    b.dataset.value=option.value;panel.append(b);
  }
  panel.addEventListener('keydown',e=>{
    const choices=[...panel.querySelectorAll('.picker-option')],index=choices.indexOf(document.activeElement);
    const next=e.key==='ArrowDown'?(index+1)%choices.length:e.key==='ArrowUp'?(index-1+choices.length)%choices.length:
      e.key==='Home'?0:e.key==='End'?choices.length-1:null;
    if(next!==null){e.preventDefault();choices[next]?.focus();}
  });
}
function calendar(entry){
  panel.setAttribute('role','dialog');panel.classList.add('calendar-picker');
  let month=dateOf(entry.el.value||localToday());month.setDate(1);
  const allowed=value=>(!entry.el.min||value>=entry.el.min)&&(!entry.el.max||value<=entry.el.max);
  function draw(focusDate){
    panel.replaceChildren();const heading=document.createElement('div');heading.className='picker-heading';
    const prev=button('‹',()=>{month.setMonth(month.getMonth()-1);draw();},'picker-month');prev.setAttribute('aria-label','上个月');
    const next=button('›',()=>{month.setMonth(month.getMonth()+1);draw();},'picker-month');next.setAttribute('aria-label','下个月');
    const label=document.createElement('strong');label.textContent=`${month.getFullYear()}年 ${month.getMonth()+1}月`;
    heading.append(prev,label,next);panel.append(heading);
    const week=document.createElement('div');week.className='picker-week';
    for(const text of ['一','二','三','四','五','六','日']){const s=document.createElement('span');s.textContent=text;week.append(s);}panel.append(week);
    const grid=document.createElement('div');grid.className='picker-days';grid.setAttribute('role','grid');
    const start=new Date(month);start.setDate(1-(start.getDay()+6)%7);
    for(let i=0;i<42;i++){
      const day=new Date(start);day.setDate(start.getDate()+i);const value=iso(day);
      const b=button(String(day.getDate()),()=>choose(value));b.dataset.date=value;b.disabled=!allowed(value);
      b.classList.toggle('outside-month',day.getMonth()!==month.getMonth());b.classList.toggle('selected',value===entry.el.value);
      b.setAttribute('role','gridcell');b.setAttribute('aria-selected',String(value===entry.el.value));b.setAttribute('aria-label',value);
      if(value===localToday())b.setAttribute('aria-current','date');
      b.onkeydown=e=>{const step={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];if(step){e.preventDefault();const d=new Date(day);d.setDate(d.getDate()+step);if(!allowed(iso(d)))return;month=new Date(d.getFullYear(),d.getMonth(),1);draw(iso(d));}};
      grid.append(b);
    }
    panel.append(grid);const today=button('今天',()=>choose(localToday()),'picker-today');today.disabled=!allowed(localToday());panel.append(today);
    if(focusDate)grid.querySelector(`[data-date="${focusDate}"]`)?.focus();position();
  }
  draw();
}
function timePicker(entry){
  panel.setAttribute('role','dialog');panel.classList.add('time-picker');
  const heading=document.createElement('strong');heading.textContent='选择时间';panel.append(heading);
  const row=document.createElement('div');row.className='picker-time-entry';
  const input=document.createElement('input');input.type='text';input.inputMode='numeric';input.placeholder='时:分，如 10:10';input.value=entry.el.value;input.maxLength=5;input.setAttribute('aria-label','时间，时冒号分');
  const error=document.createElement('p');error.className='picker-error';error.setAttribute('role','status');
  const value=()=>/^\d{4}$/.test(input.value)?input.value.slice(0,2)+':'+input.value.slice(2):input.value;
  const apply=()=>{if(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value()))choose(value());else{error.textContent='请填写 00:00–23:59 内的时间';input.focus();}};
  row.append(input,button('确定',apply,'picker-apply'));panel.append(row,error);
  input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();apply();}};
  const caption=document.createElement('span');caption.className='picker-time-label';caption.textContent='小时';panel.append(caption);
  const hours=document.createElement('div');hours.className='picker-time-grid';panel.append(hours);
  const minutes=document.createElement('div');minutes.className='picker-time-grid';minutes.hidden=true;panel.append(minutes);
  for(let hour=0;hour<24;hour++)hours.append(button(String(hour).padStart(2,'0'),()=>{
    caption.textContent=`${String(hour).padStart(2,'0')} 时 选择分钟`;hours.hidden=true;minutes.hidden=false;minutes.replaceChildren();
    for(let minute=0;minute<60;minute+=5)minutes.append(button(String(minute).padStart(2,'0'),()=>choose(`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`)));
    minutes.append(button('返回小时',()=>{hours.hidden=false;minutes.hidden=true;caption.textContent='小时';position();},'picker-time-back'));position();minutes.firstElementChild.focus();
  }));
}
function open(entry){
  if(entry.el.disabled)return;
  if(active===entry){close();return;}close(false);active=entry;
  panel=document.createElement('div');panel.className='field-picker';panel.id=`field-picker-${++serial}`;if(nativePopover)panel.setAttribute('popover','auto');
  panel.setAttribute('aria-label',nameOf(entry.el));entry.trigger.setAttribute('aria-controls',panel.id);entry.trigger.setAttribute('aria-expanded','true');
  (entry.el.closest('dialog')||document.body).append(panel);
  if(entry.el.tagName==='SELECT')options(entry);else if(entry.el.type==='date')calendar(entry);else timePicker(entry);
  panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}});
  const currentPanel=panel;
  panel.addEventListener('toggle',e=>{if(e.newState==='closed'&&panel===currentPanel&&active===entry){entry.trigger.setAttribute('aria-expanded','false');active=null;}});
  if(nativePopover)panel.showPopover();position();
  (panel.querySelector('[aria-selected="true"]:not(:disabled)')||panel.querySelector('button:not(:disabled),input'))?.focus();
}
export function installPickers(root=document){
  for(const el of root.querySelectorAll('select,input[type=date],input[type=time]')){
    if(fields.has(el))continue;
    const wrap=document.createElement('span');wrap.className='web-field';el.before(wrap);wrap.append(el);el.classList.add('web-native');el.tabIndex=-1;el.setAttribute('aria-hidden','true');
    const trigger=button('',()=>open(entry),'web-trigger');const label=document.createElement('span');trigger.append(label);wrap.append(trigger);
    trigger.setAttribute('aria-haspopup',el.tagName==='SELECT'?'listbox':'dialog');trigger.setAttribute('aria-expanded','false');
    const entry={el,wrap,trigger};fields.set(el,entry);sync(entry);
    trigger.onkeydown=e=>{if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();open(entry);}};
    el.addEventListener('input',()=>sync(entry));el.addEventListener('change',()=>queueMicrotask(syncPickers));
    el.addEventListener('invalid',e=>{e.preventDefault();open(entry);});
    new MutationObserver(()=>sync(entry)).observe(el,{attributes:true,childList:true,subtree:true});
  }
}
document.addEventListener('close',()=>close(false),true);
document.addEventListener('pointerdown',e=>{if(active&&!panel.contains(e.target)&&!active.trigger.contains(e.target))close(false);});
document.addEventListener('scroll',e=>{if(active&&!panel.contains(e.target))position();},true);
window.addEventListener('resize',position);
