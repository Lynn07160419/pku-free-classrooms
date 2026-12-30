// Shared page-owned selectors. Native fields keep values and validation only.
import {transitionContent} from './motion.mjs';
const fields=new Map(),nativePopover=typeof HTMLElement.prototype.showPopover==='function';let active=null,panel=null,serial=0;
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)'),retiring=new Map();
let positionFrame=0;
const button=(text,action,cls='')=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.className=cls;b.onclick=action;return b;};
const localToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const dateOf=s=>new Date(s+'T12:00:00');
const nameOf=el=>{if(el.getAttribute('aria-label'))return el.getAttribute('aria-label');const label=el.labels?.[0]?.cloneNode(true);label?.querySelectorAll('input,select,button,.web-field,.field-help,small').forEach(n=>n.remove());return label?.textContent.trim()||({date:'选择日期',time:'选择时间'}[el.type])||'请选择';};

function sync(entry){
  const {el,trigger,wrap}=entry;
  const selected=el.tagName==='SELECT'?el.selectedOptions[0]:null;
  const text=el.tagName==='SELECT'?(selected?.textContent||'请选择'):
    el.value?(el.type==='date'?el.value.replaceAll('-','/'):el.value):el.type==='date'?'请选择日期':'请选择时间';
  const display=selected?.dataset?.shortLabel||text;
  if(trigger.firstElementChild.textContent!==display)trigger.firstElementChild.textContent=display;
  trigger.disabled=el.disabled;wrap.hidden=el.hidden;
  trigger.classList.toggle('placeholder',!el.value);
  trigger.setAttribute('aria-label',`${nameOf(el)}：${text}`);
  trigger.setAttribute('aria-required',String(el.required));
  trigger.setAttribute('aria-invalid',el.getAttribute('aria-invalid')||'false');
}
export function syncPickers(){for(const entry of fields.values())sync(entry);}
function clearRetiring(){for(const finish of [...retiring.values()])finish();}
function retire(current){
  if(nativePopover&&current.matches(':popover-open'))current.hidePopover();
  current.inert=true;
  current.style.pointerEvents='none';
  const animations=nativePopover&&!reducedMotion.matches&&!document.hidden
    ? (current.getAnimations?.()||[]).filter(animation=>animation.playState!=='finished'&&animation.playState!=='idle') : [];
  if(!animations.length){current.remove();return;}
  let timer;
  const finish=()=>{clearTimeout(timer);retiring.delete(current);current.remove();};
  retiring.set(current,finish);
  // Finished includes a canceled transition. The timer also covers a paused tab.
  timer=setTimeout(finish,500);
  void Promise.allSettled(animations.map(animation=>animation.finished)).then(finish);
}
function close(restore=true){
  const previous=active,current=panel;active=null;panel=null;
  cancelAnimationFrame(positionFrame);positionFrame=0;
  if(previous){previous.trigger.setAttribute('aria-expanded','false');previous.trigger.removeAttribute('aria-controls');}
  if(current)retire(current);
  if(restore&&previous?.trigger.isConnected)previous.trigger.focus({preventScroll:true});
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
  if(!panel.isConnected||!active.trigger.isConnected){close(false);return;}
  if(nativePopover&&!panel.matches(':popover-open'))return;
  const viewport=window.visualViewport;
  const left=viewport?.offsetLeft||0,top=viewport?.offsetTop||0;
  const width=viewport?.width||innerWidth,height=viewport?.height||innerHeight;
  const stickyOffset=active.trigger.closest('dialog')?0:parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)||0;
  const topInset=Math.max(top+8,Math.min(stickyOffset,top+height-48));
  const availableWidth=Math.max(1,width-16),availableHeight=Math.max(1,top+height-topInset-8);
  const r=active.trigger.getBoundingClientRect();
  panel.style.maxHeight=Math.min(420,availableHeight)+'px';
  panel.style.maxWidth=availableWidth+'px';
  panel.style.minWidth=Math.min(140,availableWidth)+'px';
  const p=panel.getBoundingClientRect();
  const desiredTop=r.bottom+p.height+14<=top+height?r.bottom+6:r.top-p.height-6;
  panel.style.left=Math.max(left+8,Math.min(r.left,left+width-p.width-8))+'px';
  panel.style.top=Math.max(topInset,Math.min(desiredTop,top+height-p.height-8))+'px';
}
function requestPosition(){
  if(!active||positionFrame)return;
  positionFrame=requestAnimationFrame(()=>{positionFrame=0;position();});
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
  const heading=document.createElement('div');heading.className='picker-heading';
  const prev=button('‹',()=>{month.setMonth(month.getMonth()-1);draw(null,-1);prev.focus({preventScroll:true});},'picker-month');prev.setAttribute('aria-label','上个月');
  const next=button('›',()=>{month.setMonth(month.getMonth()+1);draw(null,1);next.focus({preventScroll:true});},'picker-month');next.setAttribute('aria-label','下个月');
  const label=document.createElement('strong');heading.append(prev,label,next);panel.append(heading);
  const week=document.createElement('div');week.className='picker-week';
  for(const text of ['一','二','三','四','五','六','日']){const s=document.createElement('span');s.textContent=text;week.append(s);}panel.append(week);
  const grid=document.createElement('div');grid.className='picker-days';grid.setAttribute('role','grid');panel.append(grid);
  const today=button('今天',()=>choose(localToday()),'picker-today');today.disabled=!allowed(localToday());panel.append(today);
  function draw(focusDate,direction=0){
    label.textContent=`${month.getFullYear()}年 ${month.getMonth()+1}月`;
    const days=[];
    const start=new Date(month);start.setDate(1-(start.getDay()+6)%7);
    for(let i=0;i<42;i++){
      const day=new Date(start);day.setDate(start.getDate()+i);const value=iso(day);
      const b=button(String(day.getDate()),()=>choose(value));b.dataset.date=value;b.disabled=!allowed(value);
      b.classList.toggle('outside-month',day.getMonth()!==month.getMonth());b.classList.toggle('selected',value===entry.el.value);
      b.setAttribute('role','gridcell');b.setAttribute('aria-selected',String(value===entry.el.value));b.setAttribute('aria-label',value);
      if(value===localToday())b.setAttribute('aria-current','date');
      b.onkeydown=e=>{const step={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];if(step){e.preventDefault();const d=new Date(day);d.setDate(d.getDate()+step);if(!allowed(iso(d)))return;const nextMonth=new Date(d.getFullYear(),d.getMonth(),1),direction=Math.sign(nextMonth-month);month=nextMonth;draw(iso(d),direction);}};
      days.push(b);
    }
    if(direction)transitionContent(grid,()=>grid.replaceChildren(...days),{direction});else grid.replaceChildren(...days);
    if(focusDate)grid.querySelector(`[data-date="${focusDate}"]`)?.focus();requestPosition();
  }
  draw();
}
function timePicker(entry){
  panel.setAttribute('role','dialog');panel.classList.add('time-picker');
  const heading=document.createElement('strong');heading.textContent='选择时间';panel.append(heading);
  const row=document.createElement('div');row.className='picker-time-entry';
  const input=document.createElement('input');input.type='text';input.inputMode='numeric';input.enterKeyHint='done';input.placeholder='时:分，如 10:10';input.value=entry.el.value;input.maxLength=5;input.setAttribute('aria-label','时间，时冒号分');
  const error=document.createElement('p');error.className='picker-error';error.setAttribute('role','status');
  const apply=()=>{
    const text=input.value.normalize('NFKC').trim();
    const value=/^\d{4}$/.test(text)?text.slice(0,2)+':'+text.slice(2):text;
    if(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))choose(value);
    else{error.textContent='请填写 00:00–23:59 内的时间';input.focus({preventScroll:true});requestPosition();}
  };
  row.append(input,button('确定',apply,'picker-apply'));panel.append(row,error);
  input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();apply();}};
  const caption=document.createElement('span');caption.className='picker-time-label';caption.textContent='小时';panel.append(caption);
  const hours=document.createElement('div');hours.className='picker-time-grid';panel.append(hours);
  const minutes=document.createElement('div');minutes.className='picker-time-grid';minutes.hidden=true;panel.append(minutes);
  for(let hour=0;hour<24;hour++){
    const hourButton=button(String(hour).padStart(2,'0'),()=>{
      transitionContent(minutes,()=>{
        caption.textContent=`${String(hour).padStart(2,'0')} 时 选择分钟`;hours.hidden=true;minutes.hidden=false;minutes.replaceChildren();
        for(let minute=0;minute<60;minute+=5)minutes.append(button(String(minute).padStart(2,'0'),()=>choose(`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`)));
        minutes.append(button('返回小时',()=>{
          transitionContent(hours,()=>{hours.hidden=false;minutes.hidden=true;caption.textContent='小时';});
          requestPosition();hourButton.focus();
        },'picker-time-back'));
      });
      requestPosition();minutes.firstElementChild.focus();
    });hours.append(hourButton);
  }
}
function open(entry){
  if(entry.el.disabled)return;
  if(active===entry){close();return;}close(false);clearRetiring();active=entry;
  panel=document.createElement('div');panel.className='field-picker';panel.id=`field-picker-${++serial}`;if(nativePopover)panel.setAttribute('popover','auto');
  panel.setAttribute('aria-label',nameOf(entry.el));entry.trigger.setAttribute('aria-controls',panel.id);entry.trigger.setAttribute('aria-expanded','true');
  (entry.el.closest('dialog')||document.body).append(panel);
  if(entry.el.tagName==='SELECT')options(entry);else if(entry.el.type==='date')calendar(entry);else timePicker(entry);
  panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}});
  const currentPanel=panel;
  panel.addEventListener('toggle',e=>{if(e.newState==='closed'&&panel===currentPanel&&active===entry)close(false);});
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
document.addEventListener('close',()=>{close(false);clearRetiring();},true);
document.addEventListener('pointerdown',e=>{if(active&&!panel.contains(e.target)&&!active.trigger.contains(e.target))close(false);});
document.addEventListener('scroll',e=>{if(active&&!panel.contains(e.target))requestPosition();},{capture:true,passive:true});
window.addEventListener('resize',requestPosition,{passive:true});
window.visualViewport?.addEventListener('resize',requestPosition,{passive:true});
window.visualViewport?.addEventListener('scroll',requestPosition,{passive:true});
const finishReducedMotion=()=>{if(reducedMotion.matches)clearRetiring();};
if(reducedMotion.addEventListener)reducedMotion.addEventListener('change',finishReducedMotion);
else reducedMotion.addListener(finishReducedMotion);
window.addEventListener('pagehide',()=>{close(false);clearRetiring();});
