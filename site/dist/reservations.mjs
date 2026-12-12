import {reservationLabels,reservationSpans} from './reservation-engine.mjs';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const capturedTime=value=>value?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value)):'尚未更新';
export function reservationBadge(room){
  return room.requiresReservation?`<button class="reservation-badge" type="button" data-reservation="${esc(room.id)}" aria-label="${esc(room.building+' '+room.room)} 预约教室，查看时段与规则">预约教室</button>`:'';
}
let dialog,opener,overflow,updateOpen;
export function updateReservation(capture){
  if(dialog?.open && capture)updateOpen(capture);
}
export function showReservation(room,capture,date){
  if(!dialog){
    dialog=document.createElement('dialog');dialog.className='reservation-dialog';
    dialog.setAttribute('aria-labelledby','reservation-title');document.body.append(dialog);
    dialog.addEventListener('click',e=>{if(e.target.closest('[data-close-reservation]'))dialog.close();});
    dialog.addEventListener('close',()=>{document.documentElement.style.overflow=overflow; (opener?.isConnected?opener:document.querySelector('.room-type-filter .web-trigger'))?.focus({preventScroll:true});});
  }
  let info=room.reservation;
  dialog.innerHTML=`<header><div><span class="reservation-eyebrow">预约教室 · ${room.floor} 层</span><h2 id="reservation-title">${esc(room.building)} ${esc(room.room)}</h2></div><button type="button" data-close-reservation aria-label="关闭预约详情" autofocus>×</button></header>
    <div class="reservation-body"><p class="reservation-intro">${room.cap} 座 · ${room.minimum_people} 人起约 · 单次最多 2 节</p>
    <p class="reservation-updated"></p>
    <label class="reservation-date">预约日期 <select aria-label="预约日期"></select></label>
    <div class="reservation-slots" aria-live="polite"></div>
    <details class="reservation-equipment" hidden><summary>采集时的设备与使用状态</summary><dl></dl></details>
    <details class="reservation-rules"><summary>预约与签到规则</summary><ul>${capture.rules.map(rule=>`<li>${esc(rule)}</li>`).join('')}</ul></details></div>
    <footer><a class="reservation-book" href="https://bdkj.pku.edu.cn/space" target="_blank" rel="noopener noreferrer">去北大空间预约<span class="sr-only">（在新标签页打开）</span></a></footer>`;
  const select=dialog.querySelector('select');
  function showSlots(){
    const day=info.days.find(d=>d.date===select.value),target=dialog.querySelector('.reservation-slots');
    const spans=reservationSpans(capture.slots,day?.states);
    if(!spans.length){target.innerHTML='<p>这一天的预约数据尚未更新，可前往北大空间查看。</p>';return;}
    target.innerHTML=spans.map(({start,end,state})=>`<div class="reservation-slot" data-state="${state}"><span>${start}–${end}</span><strong>${reservationLabels[state]}</strong></div>`).join('');
  }
  let stamp;
  updateOpen=next=>{
    if(stamp===next.fetched_at && select.options.length)return;
    const row=next.rooms.find(r=>r.building===room.building && r.room===room.room);
    if(!row)return;
    capture=next;info=row;stamp=next.fetched_at;
    const selected=select.value||date;
    const dates=[...new Set([selected,...row.days.map(d=>d.date)])].sort();
    select.replaceChildren(...dates.map(d=>new Option(d,d,false,d===selected)));
    dialog.querySelector('.reservation-updated').textContent=stamp?
      `状态采集于 ${capturedTime(stamp)}，余位以北大空间为准。`:'预约数据尚未更新，余位以北大空间为准。';
    const equipment=dialog.querySelector('.reservation-equipment');
    equipment.hidden=!stamp;
    if(stamp)equipment.querySelector('dl').innerHTML=[
      ['使用情况',row.usage],['当日预约',row.booking_label],['门禁',row.door],['屏幕',row.screen],['热度',row.popularity+'%'],
    ].map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('');
    showSlots();
  };
  select.addEventListener('change',showSlots);
  updateOpen(capture);
  opener=document.activeElement;overflow=document.documentElement.style.overflow;
  document.documentElement.style.overflow='hidden';dialog.showModal();
}
