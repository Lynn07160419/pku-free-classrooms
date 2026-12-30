import {beijingNow,clock,minute,roomsFor,examLead,examTail} from './engine.mjs';
import {floorInfo,floorLabel} from './floors.mjs';
import {roomCapacity} from './capacity.mjs';
import {icon} from './ink.mjs';
import {durationText,windowsFor} from './room-choice.mjs';
import {capturedTime} from './reservations.mjs';
import {announce} from './motion.mjs';
import {timelineScale,timelineSegments} from './timeline.mjs';

const key='quna:saved-rooms:1';
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function readSaved(){
  try{
    const ids=JSON.parse(localStorage.getItem(key));
    if(Array.isArray(ids))return new Set(ids.filter(id=>typeof id==='string'));
  }catch{}
  return new Set();
}
export const saved=readSaved();
export function toggleSaved(room){
  if(saved.has(room.id))saved.delete(room.id);
  else saved.add(room.id);
  let persistent=true;
  try{localStorage.setItem(key,JSON.stringify([...saved]));}catch{persistent=false;}
  announce((saved.has(room.id)?'已收藏 ':'已取消收藏 ')+room.building+' '+room.room+(persistent?'':'，仅本次有效'));
}
export function savedButton(room){
  const pinned=saved.has(room.id);
  const label=(pinned?'取消收藏':'收藏')+room.building+' '+room.room;
  return `<button type="button" class="icon-action save-room" data-save="${esc(room.id)}" aria-label="${esc(label)}" title="${esc(label)}" aria-pressed="${pinned}">${icon('bookmark')}</button>`;
}

// A proportional overview in the desktop list. Exact times remain available
// without hovering, including when using a touch screen or assistive technology.
const from=7*60;
const percent=(t,to)=>Math.max(0,Math.min(100,(t-from)/(to-from)*100));
export function ribbonScale(to){
  const labels=[12*60,18*60].filter(t=>t<to).map(t=>
    `<span style="left:${percent(t,to)}%">${clock(t)}</span>`).join('');
  return `<span class="mini-scale"><span>${clock(from)}</span>${labels}<span>${clock(to)}</span></span>`;
}
export function ribbon(room,query){
  const to=query.dayEnd;
  const span=(start,end,cls)=>`<i class="${cls}" style="left:${percent(start,to).toFixed(3)}%;width:${(percent(end,to)-percent(start,to)).toFixed(3)}%"></i>`;
  const hours=room.access?.hours;
  const used=hours?span(minute(hours.open),minute(hours.close),'in-hours'):'';
  const periods=windowsFor(room).map(([start,end])=>span(start,end,'available')).join('');
  const marker=query.start>=from&&query.start<to?span(query.start,query.end??query.start,'cursor'):'';
  return `<span class="ribbon" aria-hidden="true">${used}${periods}${marker}</span>`;
}

// Resolve the same continuous spans as the full timetable, but only for the
// room under the pointer. One shared label stays still within each span.
export function installRibbonHover(results,lookup){
  const labels={free:'空闲',occupied:'占用',closed:'未开放',unknown:'待确认',bookable:'可预约',reserved:'已预约',unavailable:'不可预约'};
  const peek=document.createElement('span');
  peek.className='ribbon-peek';
  const label=document.createElement('span');
  label.className='ribbon-label';
  const end=document.createElement('b');
  peek.append(label);
  let track=null,segments=[],active=null,to;
  function reset(){
    peek.remove();
    track=active=null;
    segments=[];
  }
  function inspect(event){
    if(event.pointerType==='touch')return;
    const target=event.target.closest('.ribbon');
    if(!target)return;
    if(target!==track){
      reset();
      const {room,periods,dayEnd}=lookup(target.closest('[data-detail]').dataset.detail);
      if(!room)return;
      track=target;
      to=dayEnd;
      const {ticks}=timelineScale(periods,[room]);
      segments=timelineSegments(room,periods,{ticks:[from,...ticks.filter(t=>t>from&&t<to),to]});
    }
    const {left,width}=track.getBoundingClientRect();
    const time=from+(event.clientX-left)/width*(to-from);
    const span=segments.find(s=>time>=s.start&&time<s.end);
    if(!span)return reset();
    if(active===span)return;
    active=span;
    peek.dataset.kind=span.kind;
    peek.style.setProperty('--from',percent(span.start,to)+'%');
    peek.style.setProperty('--to',percent(span.end,to)+'%');
    end.textContent=clock(span.end);
    label.replaceChildren((span.exam||labels[span.kind])+' '+clock(span.start)+'–',end);
    if(!peek.parentNode)track.append(peek);
  }
  results.addEventListener('pointerover',inspect);
  results.addEventListener('pointermove',inspect,{passive:true});
  results.addEventListener('pointerout',e=>{if(track&&e.target===track)reset();});
  results.addEventListener('pointercancel',reset);
  results.addEventListener('pointerdown',reset);
  window.addEventListener('blur',reset);
  window.addEventListener('resize',reset);
  document.addEventListener('keydown',e=>{if(e.key==='Escape')reset();});
  return reset;
}

let dialog,repaint;
export function updateDetails(data){repaint?.(data);}
export function closeDetails(){dialog?.close();}
export function openDetails(room,query,data,source){
  if(!dialog){
    dialog=document.createElement('dialog');
    dialog.className='room-details';
    dialog.setAttribute('aria-labelledby','detail-room');
    dialog.innerHTML=`<div class="detail-head"><h2 id="detail-room"></h2><button type="button" class="icon-action" data-exit aria-label="关闭教室详情" autofocus>${icon('close')}</button></div>
      <p class="detail-info"></p><div class="detail-days" role="group" aria-label="选择日期"></div>
      <div class="detail-body" aria-live="polite"></div>
      <p class="detail-hint"></p>
      <button class="copy-room" type="button">${icon('share')}<span>复制自习信息</span></button>
      <textarea class="copy-fallback" hidden readonly aria-label="可复制的教室信息"></textarea>`;
    document.body.append(dialog);
    dialog.querySelector('[data-exit]').onclick=()=>dialog.close();
    dialog.addEventListener('click',e=>{if(e.target===dialog&&!inside(e,dialog))dialog.close();});
  }
  const find=s=>dialog.querySelector(s);
  const title=room.building+' '+room.room;
  find('h2').textContent=title;
  let date=query.date,content='',reset;
  const copy=find('.copy-room'),box=find('textarea');
  function render(){
    clearTimeout(reset);
    copy.querySelector('span').textContent='复制自习信息';box.hidden=true;
    const {snapshot,config}=data;
    const today=beijingNow().date;
    const dates=[...new Set(snapshot.queries.map(row=>row.date).filter(day=>day>=today).concat(date))].sort();
    find('.detail-days').innerHTML=dates.map(d=>`<button type="button" data-date="${esc(d)}" aria-pressed="${date===d}">${esc(d.slice(5).replace('-','/'))} 周${'日一二三四五六'[new Date(d+'T12:00:00Z').getUTCDay()]}</button>`).join('');
    const selected=roomsFor(snapshot,config,date,true).find(item=>item.id===room.id&&!item.requiresReservation);
    const floor=floorInfo(room,config);
    const parts=[roomCapacity(selected||room)?roomCapacity(selected||room)+' 座':'',floor.key!=='unknown'?(floor.inferred?'预计在 ':'')+floorLabel(floor.key):'',selected?.access.hours?'开放 '+selected.access.hours.open+'–'+selected.access.hours.close:''];
    find('.detail-info').textContent=parts.filter(Boolean).join('　');
    const windows=selected?.windows??[];
    const bands=windows.map(([s,e])=>`<li><time>${clock(s)}–${clock(e)}</time><span>${durationText(e-s)}</span></li>`).join('');
    const placeholder=!selected?'这天还没有教室数据':!selected.access.hours?'这天没有开放时间':'这天没有空闲时段';
    find('.detail-body').innerHTML=windows.length?`<h3>全天空闲时段</h3><ol>${bands}</ol>`:`<p>${placeholder}</p>`;
    if(selected?.exams?.length){
      const times=selected.exams.map(e=>clock(e.start)+'–'+clock(e.end)).join('、');
      const info=document.createElement('p');
      info.className='detail-exams';
      info.textContent='考试时间 '+times+'。考前 '+examLead+' 分钟、考后 '+examTail+' 分钟已留出。';
      find('.detail-body').append(info);
    }
    const later=(snapshot.exams?.events??[]).filter(([day,,,key])=>day>date&&key===room.building+room.room);
    if(later.length){
      const rows=later.map(([day,start,end])=>`<li><span>${esc(day.slice(5).replace('-','/'))}</span>${esc(start)}–${esc(end)}</li>`);
      find('.detail-body').insertAdjacentHTML('beforeend',`<h3 class="detail-exams">后续考试</h3><ol>${rows.join('')}</ol>`);
    }
    find('.detail-hint').textContent='课表更新于 '+capturedTime(snapshot.fetched_at)+
      (snapshot.exams?'。已核对部分考场，实际安排以现场为准。':'。空闲表示未排课，实际座位以现场为准。');
    content=date+' '+title+'\n'+windows.map(([s,e])=>clock(s)+'–'+clock(e)).join('、')+' 可自习（以现场为准）\n'+location.origin+'/';
    copy.hidden=!windows.length;
  }
  function inside(e,el){const b=el.getBoundingClientRect();return e.clientX>=b.left&&e.clientX<=b.right&&e.clientY>=b.top&&e.clientY<=b.bottom;}
  repaint=next=>{data=next;render();};
  find('.detail-days').onclick=e=>{
    if(!e.target.dataset.date)return;
    date=e.target.dataset.date;render();find('.detail-days [aria-pressed="true"]').focus({preventScroll:true});
  };
  copy.onclick=async()=>{
    const text=content;
    try{
      await navigator.clipboard.writeText(text);
      if(!dialog.open||text!==content)return;
      copy.querySelector('span').textContent='已复制';
      announce('已复制教室和时段',{visual:false});
      reset=setTimeout(()=>{copy.querySelector('span').textContent='复制自习信息';},1800);
    }catch{
      if(!dialog.open||text!==content)return;
      box.hidden=false;box.value=text;box.select();copy.querySelector('span').textContent='可直接复制下方信息';
    }
  };
  dialog.onclose=()=>{
    clearTimeout(reset);repaint=null;box.value='';box.hidden=true;
    find('.detail-days').onclick=null;copy.onclick=null;dialog.onclose=null;
    if(source?.isConnected)source.focus({preventScroll:true});
  };
  render();dialog.showModal();
}
