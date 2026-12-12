import {reservationLabels} from './reservation-engine.mjs';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const capturedTime=value=>value?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value)):'尚未更新';
export function reservationBadge(room){
  return room.requiresReservation?`<button class="reservation-badge" type="button" data-reservation="${esc(room.id)}" aria-label="${esc(room.building+' '+room.room)} 预约教室，查看时段与规则">预约教室</button>`:'';
}
let dialog,opener,overflow;
export function showReservation(room,capture,date){
  if(!dialog){
    dialog=document.createElement('dialog');dialog.className='reservation-dialog';
    dialog.setAttribute('aria-labelledby','reservation-title');document.body.append(dialog);
    dialog.addEventListener('click',e=>{if(e.target.closest('[data-close-reservation]'))dialog.close();});
    dialog.addEventListener('close',()=>{document.documentElement.style.overflow=overflow; (opener?.isConnected?opener:document.querySelector('.room-type-filter .web-trigger'))?.focus({preventScroll:true});});
  }
  const info=room.reservation;
  const dates=[...new Set([date,...info.days.map(d=>d.date)])].sort();
  dialog.innerHTML=`<header><div><span class="reservation-eyebrow">预约教室 · ${room.floor} 层</span><h2 id="reservation-title">${esc(room.building)} ${esc(room.room)}</h2></div><button type="button" data-close-reservation aria-label="关闭预约详情" autofocus>×</button></header>
    <div class="reservation-body"><p class="reservation-intro">${room.cap} 座 · 至少 ${room.minimum_people} 人起约，需在北大空间完成预约。</p>
    <p class="reservation-updated">状态采集于 ${esc(capturedTime(info.fetchedAt))}，余位以北大空间为准。</p>
    <label class="reservation-date">预约日期 <select aria-label="预约日期">${dates.map(d=>`<option value="${d}" ${d===date?'selected':''}>${d}</option>`).join('')}</select></label>
    <div class="reservation-slots" aria-live="polite"></div>
    ${info.fetchedAt?`<details class="reservation-equipment"><summary>采集时的设备与使用状态</summary><dl><div><dt>使用情况</dt><dd>${esc(info.usage)}</dd></div><div><dt>当日预约</dt><dd>${esc(info.booking_label)}</dd></div><div><dt>门禁</dt><dd>${esc(info.door)}</dd></div><div><dt>屏幕</dt><dd>${esc(info.screen)}</dd></div><div><dt>热度</dt><dd>${info.popularity}%</dd></div></dl></details>`:''}
    <details class="reservation-rules"><summary>预约与签到规则</summary><ul>${capture.rules.map(rule=>`<li>${esc(rule)}</li>`).join('')}</ul></details></div>
    <footer><a class="reservation-book" href="https://bdkj.pku.edu.cn/space" target="_blank" rel="noopener noreferrer">去北大空间预约<span class="sr-only">（在新标签页打开）</span></a></footer>`;
  const select=dialog.querySelector('select');
  function showSlots(){
    const day=info.days.find(d=>d.date===select.value),target=dialog.querySelector('.reservation-slots');
    if(!day){target.innerHTML='<p>这一天的预约数据尚未更新，可前往北大空间查看。</p>';return;}
    target.innerHTML=capture.slots.map((slot,i)=>`<div class="reservation-slot" data-state="${day.states[i]}"><span>${slot.start}–${slot.end}</span><strong>${reservationLabels[day.states[i]]}</strong></div>`).join('');
  }
  select.addEventListener('change',showSlots);showSlots();
  opener=document.activeElement;overflow=document.documentElement.style.overflow;
  document.documentElement.style.overflow='hidden';dialog.showModal();
}
