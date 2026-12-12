import {queryCoverage,hasQueryDate,queryDates} from './query-dates.mjs';
import {reservationMatches,reservationSummary} from './reservation-engine.mjs';
import {reservationBadge,showReservation,updateReservation,capturedTime} from './reservations.mjs';
import {compactViewport,readView,saveView} from './view-preferences.mjs';
import {transitionContent} from './motion.mjs';
import {installGuide} from './guide.mjs';
import {campusStatus,watchCampusStatus,acceptCampusStatus,renderCampusGate} from './campus-access.mjs';
import {installPickers,syncPickers} from './field-pickers.mjs';
import {timelineScale,timelineSegments,timelineHorizontalLayout,timelineOffset} from './timeline.mjs';
import {installTimelineHover} from './timeline-hover.mjs';
import {floorInfo,floorOptions,floorLabel} from './floors.mjs';
import {roomCapacity,capacityRange,matchesCapacity,capacityLabel} from './capacity.mjs';
import {locations,validatePosition,formatDistance,rankBuildings} from './geo.mjs';
import {minute,clock,beijingNow,roomsFor,currentStatus,covers,planTransfers} from './engine.mjs';
const $=id=>document.getElementById(id);
$('start').value=beijingNow().time;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ALL_BUILDINGS='all';
const buildingLabel=name=>name===ALL_BUILDINGS?'不限教学楼':name;
const buildingScope=names=>[...names].sort().join(',')||ALL_BUILDINGS;
let refreshing=false,refreshReset,campusBlocked=false,campusReady=false;
watchCampusStatus(state=>{
  const wasBlocked=campusBlocked;campusBlocked=!state.allowed;
  for(const node of document.querySelectorAll('.query-panel,.results-toolbar,#reservation-note'))node.hidden=campusBlocked;
  if(campusBlocked){
    data=null;lastResult=null;$('plans').hidden=true;
    renderCampusGate($('results'),state,()=>load(true));
  }else if(wasBlocked&&campusReady)void load(true);
});
let data,mode='now',live=true,lastResult,position=null,selectedFloor='';
let selectedBuildings=new Set();
let resultView=readView('classrooms',['list','timeline'],compactViewport.matches?'list':'timeline');
const modeLinks={now:$('now-mode'),range:$('range-mode')};
const defaultTitle=document.title;
const modeFromURL=()=>new URLSearchParams(location.search).get('mode')==='range'?'range':'now';
const buildingSelector=$('building-selector');
const selectedCapacity=()=>capacityRange($('min-seats').value,$('max-seats').value);
function syncCapacity(){
  const seats=selectedCapacity();
  // A number input may report an empty value while the user is typing an invalid number.
  if(['min-seats','max-seats'].some(id=>$(id).validity.badInput))seats.error='座位数请填写正整数';
  $('capacity-current').textContent=capacityLabel(seats);
  $('capacity-current').classList.toggle('is-active',seats.min!==null||seats.max!==null||!!seats.error);
  $('clear-seats').hidden=!seats.error&&seats.min===null&&seats.max===null;
  $('capacity-error').textContent=seats.error;
  for(const id of ['min-seats','max-seats'])$(id).setAttribute('aria-invalid',String(!!seats.error));
  return seats;
}
function closeLocationOptions(){
  buildingSelector.open=false;
  buildingSelector.querySelector('summary').focus({preventScroll:true});
}
document.addEventListener('click',event=>{
  if(event.target.closest?.('.field-picker'))return;
  if(buildingSelector.open&&!buildingSelector.contains(event.target))buildingSelector.open=false;
},{capture:true});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.defaultPrevented||!buildingSelector.open)return;
  event.preventDefault();
  closeLocationOptions();
});
for(const button of document.querySelectorAll('[data-result-view]'))button.onclick=()=>{
  if(resultView===button.dataset.resultView)return;
  resultView=button.dataset.resultView;saveView('classrooms',resultView);
  transitionContent($('results'),render);
};
compactViewport.addEventListener('change',()=>{
  resultView=readView('classrooms',['list','timeline'],compactViewport.matches?'list':'timeline');
  render();
});
const refreshLabel=()=>data&&data.sync_mode!=='mobile'?'更新课表':'刷新数据';
const buildingNames=()=>[...new Set(data.snapshot.queries.map(q=>q.building))];
function selectBuildings(names){
  selectedBuildings=new Set(names);
  selectedFloor='';
}
function syncBuildingButtons(){
  const choices=$('building-choices'),names=buildingNames();
  const ranked=position?rankBuildings(names,position):names.map(building=>({building,distance:null}));
  ranked.unshift({building:ALL_BUILDINGS,distance:null});
  const signature=JSON.stringify(ranked.map(r=>r.building));
  if(choices.dataset.order!==signature){
    const existing=new Map([...choices.children].map(b=>[b.dataset.choose,b])),focused=document.activeElement;
    choices.replaceChildren(...ranked.map(({building})=>{
      const button=existing.get(building)||document.createElement('button');
      button.type='button';button.className='building-choice';button.dataset.choose=building;
      return button;
    }));
    choices.dataset.order=signature;choices.scrollLeft=0;
    if(choices.contains(focused))focused.focus({preventScroll:true});
  }
  const selected=[...selectedBuildings];
  $('building').value=buildingScope(selected);
  $('building-current').textContent=selected.length>2?`已选 ${selected.length} 栋`:selected.join('、')||buildingLabel(ALL_BUILDINGS);
  choices.setAttribute('aria-label',position?'按直线距离由近到远选择教学楼，可多选':'选择教学楼，可多选');
  for(const {building,distance} of ranked){
    const button=[...choices.children].find(b=>b.dataset.choose===building);
    button.innerHTML=`<span>${esc(buildingLabel(building))}</span>${distance===null?'':`<small>约 ${esc(formatDistance(distance))}</small>`}`;
    button.setAttribute('aria-pressed',String(building===ALL_BUILDINGS?!selected.length:selectedBuildings.has(building)));
    if(distance===null)button.removeAttribute('title');
    else button.title=`${building} 直线约 ${formatDistance(distance)}`;
  }
}
function syncFloors(rooms,buildings){
  const picker=$('floor-picker'),choices=$('floor-choices');
  picker.hidden=!buildings.length;
  if(picker.hidden){
    selectedFloor='';
    $('floor-current').textContent='';
    choices.replaceChildren();
    delete choices.dataset.signature;
    return;
  }
  const keys=floorOptions(rooms,data.config);
  if(selectedFloor&&!keys.includes(selectedFloor))selectedFloor='';
  $('floor-current').textContent=selectedFloor?floorLabel(selectedFloor):'全部楼层';
  const signature=JSON.stringify(keys);
  if(choices.dataset.signature!==signature){
    choices.innerHTML=['',...keys].map(key=>`<button type="button" class="building-choice" data-floor="${esc(key)}" aria-pressed="false">${key?esc(floorLabel(key)):'全部楼层'}</button>`).join('');
    choices.dataset.signature=signature;
  }
  for(const button of choices.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.floor===selectedFloor));
}
function locationSummary(rooms,qualifies){
  if(!position)return [];
  const counts={};
  for(const room of rooms)if(qualifies(room))counts[room.building]=(counts[room.building]||0)+1;
  const ranking=rankBuildings([...new Set(rooms.map(r=>r.building))],position,counts);
  const candidates=ranking.filter(r=>r.count>0&&r.distance!==null),nearest=candidates[0];
  let message='教学楼已按距离由近到远排列。';
  if(!nearest)message+='所选条件下没有符合条件的教室。';
  else if(!selectedBuildings.has(nearest.building))message+=`最近可用：<button type="button" class="text-button" data-nearest="${esc(nearest.building)}">${esc(nearest.building)}</button>，直线约 ${formatDistance(nearest.distance)}。`;
  $('location-status').innerHTML=message;
  return ranking;
}

function syncStatus(status){
 const el=$('sync-status');if(!el)return;
 if(status?.mode==='mobile'){el.hidden=true;el.textContent='';return;}
 let message='';
 if(status?.status==='blocked')message=status.message;
 else if(status?.status==='retry')message=status.message;
 else if(status?.connected===false)message='数据暂未更新，正在显示上次获取的课表。';
 el.hidden=!message;el.textContent=message;
 if(status?.status==='blocked'){
  const link=document.createElement('a');link.href='https://portal.pku.edu.cn/publicQuery/#/freeClassroom';link.target='_blank';link.rel='noreferrer';link.textContent=' 打开门户';el.append(link);
 }
}
function options(){
  return {
    date:$('date').value,
    start:minute($('start').value),
    end:mode==='range'&&$('end').value?minute($('end').value):null,
    estimate:true,
    buildings:[...selectedBuildings],
    scope:buildingScope(selectedBuildings)+'|'+$('room-kind').value,
    roomKind:$('room-kind').value,
    buffer:Number($('transfer').value),
    seats:selectedCapacity(),
  };
}
function valid(o){if(!Number.isFinite(o.start))throw Error('请选择开始时间。');if(!hasQueryDate(data.snapshot,o.date,o.roomKind))throw Error('这一天暂无对应教室数据。');if(o.end!==null&&o.end<=o.start)throw Error('结束时间须晚于开始时间，暂不支持跨天查询。');if(o.start>=1440)throw Error('开始时间须早于 24:00。');}
const timelineLabels={free:'可自习',occupied:'课表占用',closed:'未开放',unknown:'未确认',bookable:'可预约（需先预约）',reserved:'已预约',unavailable:'不可预约'};
const rulerObserver=new ResizeObserver(()=>layoutRuler());
let rulerLayout,rulerLayoutKey='',rulerViewKey='',rulerScrollLeft=null,timelineHover;
const expandedScopes=new Set();
let displayedRooms=null;
function syncRoomRows() {
  const {rooms,query,scale}=displayedRooms;
  const list=$('room-list'),limit=compactViewport.matches?6:8;
  const expanded=expandedScopes.has(query.scope),count=expanded?rooms.length:Math.min(rooms.length,limit);
  const existing=list.childElementCount-(scale?1:0); // The timeline starts with a highlight layer.
  if(count>existing){
    list.insertAdjacentHTML('beforeend',rooms.slice(existing,count).map(room=>scale?roomHTML(room,query,scale):listRoomHTML(room,query)).join(''));
    if(timelineHover){
      rulerLayoutKey='';
      layoutRuler();
    }
  }else{
    for(let i=existing;i>count;i--)list.lastElementChild.remove();
  }
  const toggle=$('results').querySelector('.room-toggle');
  toggle.hidden=rooms.length<=limit;
  toggle.setAttribute('aria-expanded',String(expanded));
  toggle.textContent=expanded?'收起教室列表':`展开剩余 ${rooms.length-limit} 间教室`;
  timelineHover?.reset();
}
$('results').addEventListener('click',event=>{
  if(event.target.closest('[data-show-reservations]')){$('room-kind').value='reservation';render();return;}
  const badge=event.target.closest('[data-reservation]');
  if(badge){const room=displayedRooms?.rooms.find(r=>r.id===badge.dataset.reservation);if(room)showReservation(room,data.snapshot.reservations,displayedRooms.query.date);return;}
  const toggle=event.target.closest('.room-toggle');if(!toggle)return;
  const {scope}=displayedRooms.query;
  const collapsing=expandedScopes.has(scope),top=window.scrollY;
  if(collapsing)expandedScopes.delete(scope);else expandedScopes.add(scope);
  syncRoomRows();
  if(collapsing)toggle.scrollIntoView({block:'nearest',behavior:'instant'});
  else window.scrollTo({top,behavior:'instant'});
});
const majorTick=(scale,time)=>scale.labelTimes.includes(time);
function rulerHTML(scale) {
  return `<div class="time-ruler"><div class="ruler-corner">教室</div><div class="axis-wrap"><div class="ruler-axis" aria-label="时间从左往右">${scale.ticks.map(time=>`<span class="ruler-tick${majorTick(scale,time)?' major':''}" data-time="${time}"><span class="ruler-label">${clock(time)}</span></span>`).join('')}<span class="query-time-label"></span></div></div></div>`;
}
function layoutRuler() {
  if(!displayedRooms?.scale)return;
  const {scale,query}=displayedRooms;
  const textScale=parseFloat(getComputedStyle(document.documentElement).fontSize)/16;
  const board=$('results').querySelector('.room-board'),wrap=board.querySelector('.axis-wrap');
  const available=board.clientWidth-board.querySelector('.ruler-corner').getBoundingClientRect().width-2*parseFloat(getComputedStyle(wrap).paddingLeft);
  const key=JSON.stringify([scale.ticks,textScale,available,compactViewport.matches]);
  if(key!==rulerLayoutKey){
    const layout=timelineHorizontalLayout(scale,textScale,available,compactViewport.matches);
    rulerLayout=layout;
    rulerLayoutKey=key;$('results').style.setProperty('--timeline-width',layout.width+'px');
    for(const tick of $('results').querySelectorAll('.ruler-tick'))tick.style.left=timelineOffset(layout,Number(tick.dataset.time))+'px';
    for(const segment of $('results').querySelectorAll('.segment')){
      const start=timelineOffset(layout,Number(segment.dataset.start)),end=timelineOffset(layout,Number(segment.dataset.end));
      segment.style.left=start+'px';segment.style.width=(end-start)+'px';
    }
    timelineHover?.refresh();
  }
  const start=timelineOffset(rulerLayout,query.start);
  const outsideScale=query.start<scale.from||query.start>scale.to;
  const queryLabel=board.querySelector('.query-time-label');
  queryLabel.textContent=clock(query.start);queryLabel.style.left=start+'px';queryLabel.hidden=outsideScale;
  for(const marker of $('results').querySelectorAll('.query-marker')){
    marker.hidden=outsideScale;
    marker.style.left=start+'px';
  }
  if(query.end!==null){
    const width=timelineOffset(rulerLayout,query.end)-start;
    for(const range of $('results').querySelectorAll('.query-range')){
      range.style.left=start+'px';range.style.width=Math.max(0,width)+'px';range.hidden=width<=0;
    }
  }
}
function syncRuler() {
  const {query}=displayedRooms;
  rulerLayoutKey='';
  $('timeline-legend').hidden=false;
  layoutRuler();
  const key=JSON.stringify([query.date,mode,live?'live':query.start,query.end,query.scope,selectedFloor]);
  if(key!==rulerViewKey){
    rulerViewKey=key;
    rulerScrollLeft=null;
  }
  const board=$('results').querySelector('.room-board');
  const initialLeft=rulerScrollLeft??Math.max(0,timelineOffset(rulerLayout,query.start)-80);
  const scrollers=[board.querySelector('.room-scroll'),board.querySelector('.ruler-scroll')];
  for(const scroller of scrollers){
    scroller.scrollLeft=initialLeft;
    scroller.addEventListener('scroll',()=>{
      const other=scrollers.find(item=>item!==scroller);
      if(other.scrollLeft!==scroller.scrollLeft)other.scrollLeft=scroller.scrollLeft;
      if(board.isConnected)rulerScrollLeft=scroller.scrollLeft;
    },{passive:true});
  }
  rulerObserver.observe(board);
  rulerObserver.observe(board.querySelector('.ruler-label'));
  timelineHover=installTimelineHover(board);
}
function chart(room,scale,o) {
  const segments=timelineSegments(room,data.snapshot.periods,scale);
  const description=segments.map(s=>`${clock(s.start)}–${clock(s.end)} ${timelineLabels[s.kind]}`).join('，');
  return `<div class="timeline" role="img" aria-label="${esc(room.building+' '+room.room+'：'+description)}">${segments.map(s=>`<span class="segment ${s.kind}" data-start="${s.start}" data-end="${s.end}" aria-hidden="true"></span>`).join('')}<span class="query-marker" aria-hidden="true"></span>${o.end!==null?'<span class="query-range" aria-hidden="true"></span>':''}</div>`;
}
function roomSummary(room,o){if(room.requiresReservation)return reservationSummary(room,o.start,o.end,clock);const s=currentStatus(room,data.snapshot.periods,o.start);let label=s.label,sub='',kind=s.kind;if(o.end!==null){if(covers(room,o.start,o.end)){label='全程可用';kind='free';const win=room.windows.find(([a,b])=>a<=o.start&&b>=o.end);sub=`空闲至 ${clock(win[1])}`;}else if(room.access.kind==='unknown'){label='开放待核实';sub=resultView==='list'?'可切换时间表查看占用记录':'可查看时间表中的占用记录';}else{label='不能覆盖全程';kind='occupied';const win=room.windows.filter(([a,b])=>b>o.start&&a<o.end).sort((a,b)=>Math.min(b[1],o.end)-Math.max(b[0],o.start)-(Math.min(a[1],o.end)-Math.max(a[0],o.start)))[0];sub=win?`可用 ${clock(Math.max(o.start,win[0]))}–${clock(Math.min(o.end,win[1]))}`:'所选时段暂无可用窗口';}}else if(s.kind==='free')sub=`空闲至 ${clock(s.until)}`;else if(s.next)sub=`${clock(s.next[0])} 后可用，至 ${clock(s.next[1])}`;else if(s.kind==='unknown'&&room.access.kind==='unknown'){const p=data.snapshot.periods.find(p=>minute(p.start)<=o.start&&minute(p.end)>o.start);sub=p?(room['c'+p.period]==='占用'?'当前课表占用':'当前课表未占用'):'该时间无独立占用记录';}else sub='当天暂无后续可用时段';return {label,sub,kind};}
const roomLabel=(room,o)=>o.buildings.length===1?room.room:`${room.building} ${room.room}`;
function roomHTML(room,o,scale){
  const {label,sub,kind}=roomSummary(room,o);
  return `<div class="room${room.requiresReservation?' reservation-room':''}"><div class="room-meta"><strong class="room-name">${esc(roomLabel(room,o))}</strong><span class="capacity">${esc(room.cap)} 座</span>${reservationBadge(room)}<div class="status ${kind}"><strong>${label}</strong><small>${sub}</small></div></div><div class="room-chart">${chart(room,scale,o)}</div></div>`;
}
function qualifiesAt(room,o){if(room.requiresReservation)return reservationMatches(room,o.start,o.end);return o.end!==null?covers(room,o.start,o.end):currentStatus(room,data.snapshot.periods,o.start).kind==='free';}
function listRoomHTML(room,o){
  const {label,sub,kind}=roomSummary(room,o);
  return `<article class="room-result" data-room="${esc(room.room)}" data-status="${kind}"><div class="room-result-heading"><strong>${esc(roomLabel(room,o))}</strong>${reservationBadge(room)}<span class="room-result-capacity">${roomCapacity(room)===null?'座位数未知':`${roomCapacity(room)} 座`}</span><span class="room-result-status ${kind}">${esc(label)}</span></div><p>${esc(sub)}</p></article>`;
}
function nextAvailable(room,start){return Math.min(...(room.bookingWindows||room.windows).filter(([,end])=>end>start).map(([begin])=>Math.max(start,begin)));}
function visibleRoomOrder(a,b,o,available){
  if(resultView==='list'){
    const priority=Number(available.has(b))-Number(available.has(a));
    if(priority)return priority;
    if(!available.has(a)){
      const next=nextAvailable(a,o.start)-nextAvailable(b,o.start);
      if(Number.isFinite(next)&&next)return next;
      if(next===Infinity||next===-Infinity)return next;
    }
  }
  return String(a.room).localeCompare(String(b.room),'zh-CN',{numeric:true});
}
function resetRoomDisplay(){
  const scroll=$('results').querySelector('.room-scroll');
  if(scroll)rulerScrollLeft=scroll.scrollLeft;
  timelineHover?.destroy();
  timelineHover=null;
  rulerObserver.disconnect();
  $('timeline-legend').hidden=true;
  displayedRooms=null;
}
function renderRoomResults(query,rooms,available){
  resetRoomDisplay();
  const onlyFree=$('only-free').checked,matched=new Set(available);
  const visible=(onlyFree?available:rooms).slice().sort((a,b)=>visibleRoomOrder(a,b,query,matched));
  const allBuildings=!query.buildings.length;
  if(!visible.length){
    const message=onlyFree?'没有符合条件的教室。取消勾选可查看其他教室。'
      :query.seats.min!==null||query.seats.max!==null?'没有符合座位数的教室，可调整座位范围或教学楼。'
      :allBuildings?'当天暂无教室可查询。':'没有符合条件的教室。可切换教学楼或楼层。';
    $('results').innerHTML=`<div class="empty">${message}</div>`;
    return;
  }
  const scale=resultView==='timeline'?timelineScale(data.snapshot.periods,rooms):null;
  const scope=esc(query.scope);
  const label=esc(query.buildings.length===1?`${query.buildings[0]}教室`:'各教学楼教室');
  const board=scale?`<div class="room-board" data-timetable-building="${scope}">
    <div class="ruler-scroll">${rulerHTML(scale)}</div>
    <div class="room-scroll" tabindex="0" aria-label="${label}时间表，可左右浏览时间">
      <div class="room-list" id="room-list"><div class="timeline-highlight" aria-hidden="true"></div></div>
    </div>
  </div>`:`<div class="room-summary-list" id="room-list" data-timetable-building="${scope}"></div>`;
  $('results').innerHTML=`<article class="building" aria-label="${label}">
    ${board}<button type="button" class="room-toggle" aria-expanded="false" aria-controls="room-list"></button>
  </article>`;
  displayedRooms={rooms:visible,query,scale};
  syncRoomRows();
  if(scale)syncRuler();
}
function renderPlans(plans,availableCount,range){
  $('plans').hidden=!range;
  $('transfer-link').hidden=!range||(!plans.length&&availableCount>0);
  if(!range){
    $('plan-results').replaceChildren();
    return;
  }
  $('transfer-link').textContent=plans.length?'查看换教室方案':'调整换教室预留';
  const message=plans.length
    ? (availableCount?'':'没有全程空闲的教室，可按以下方案中途换教室。')
    : (availableCount?'当前预留时间下未找到换教室方案。':'没有全程空闲的教室，也未找到换教室方案。可缩短时段或换个地点。');
  const cards=plans.map(plan=>{
    const steps=plan.sessions.map((session,index)=>{
      const walk=index?`<div class="walk-step">${clock(plan.sessions[index-1].end)}–${clock(session.start)}<br>换教室</div>`:'';
      return `${walk}<div class="plan-step">
        <strong>${clock(session.start)}–${clock(session.end)}</strong><small>${esc(plan.building)} ${esc(session.room.room)}</small>
      </div>`;
    }).join('');
    return `<article class="plan">
      <h3>${esc(plan.building)}${plan.sameFloor?'同层':'同楼'}换教室</h3>
      <p>换 ${plan.changes} 次 途中共 ${plan.walkingMinutes} 分钟${plan.sameFloor?'':' 楼层尚未核实'}</p>
      <div class="plan-steps">${steps}</div>
    </article>`;
  }).join('');
  $('plan-results').innerHTML=(message?`<p class="range-note">${message}</p>`:'')+cards;
}
function clearQueryResults(){
  resetRoomDisplay();
  for(const id of ['building-hours','building-count','reservation-note'])$(id).hidden=true;
  renderPlans([],0,false);
  lastResult=null;
}
function syncQueryDates(){
  const now=beijingNow(),select=$('date'),selected=select.value||now.date;
  const choices=queryDates(data.snapshot,$('room-kind').value,now.date,selected);
  const signature=JSON.stringify(choices.map(({date,label})=>[date,label]));
  if(select.dataset.dates!==signature){
    select.innerHTML=choices.map(({date,label})=>`<option value="${date}">${esc(label)}</option>`).join('');
    select.value=selected;select.dataset.dates=signature;
  }
}
function render(){
  if(data)syncQueryDates();
  syncPickers();
  for(const button of document.querySelectorAll('[data-result-view]'))button.setAttribute('aria-pressed',String(button.dataset.resultView===resultView));
  document.body.dataset.classroomView=resultView;
  $('back-to-now').hidden=mode!=='now'||live;
  $('end-required').textContent='';
  const seats=syncCapacity();
  if(!data)return;
  syncBuildingButtons();

  try {
    const o=options(),allBuildings=!o.buildings.length,coverage=queryCoverage(data.snapshot,o.date);
    const allRooms=roomsFor(data.snapshot,data.config,o.date,o.estimate);
    const typedRooms=allRooms.filter(r=>o.roomKind==='all'||(o.roomKind==='reservation')===!!r.requiresReservation);
    const scopedRooms=allBuildings?typedRooms:typedRooms.filter(r=>o.buildings.includes(r.building));
    syncFloors(scopedRooms,o.buildings);
    if(seats.error){
      clearQueryResults();
      $('form-error').textContent='';
      $('results').innerHTML='<div class="empty">请修改座位数筛选条件。</div>';
      return;
    }
    if(mode==='range'&&o.end===null){
      clearQueryResults();
      $('form-error').textContent='';
      $('results').innerHTML='';$('end-required').textContent='请选择结束时间';
      if(position)$('location-status').textContent='教学楼已按距离由近到远排列。';
      return;
    }
    valid(o);
    $('form-error').textContent='';
    const rooms=scopedRooms.filter(r=>(!selectedFloor||floorInfo(r,data.config).key===selectedFloor)&&matchesCapacity(r,seats));
    const qualifies=r=>qualifiesAt(r,o);
    const available=rooms.filter(qualifies);
    const ranking=locationSummary(typedRooms.filter(r=>matchesCapacity(r,seats)&&(!selectedFloor||floorInfo(r,data.config).key===selectedFloor)),qualifies);
    const plans=o.end!==null?planTransfers(rooms,o.start,o.end,o.buffer):[];
    lastResult={
      floor:selectedFloor||null,minSeats:seats.min,maxSeats:seats.max,date:o.date,start:clock(o.start),end:o.end===null?null:clock(o.end),
      available:available.map(r=>({building:r.building,room:r.room,requiresReservation:!!r.requiresReservation,windows:(r.bookingWindows||r.windows).map(w=>w.map(clock))})),
      plans:plans.map(p=>({building:p.building,changes:p.changes,sessions:p.sessions.map(s=>({room:s.room.room,start:clock(s.start),end:clock(s.end)}))})),
    };
    const access=o.buildings.length===1?scopedRooms[0]?.access:null;
    const distance=ranking.find(r=>r.building===o.buildings[0])?.distance;
    $('building-hours').hidden=!access;
    $('building-hours').textContent=access?(access.hours?`开放 ${access.hours.open}–${access.hours.close}`:access.kind==='override'?'临时封楼':'开放时间待核实')+(distance!=null?` 直线约 ${formatDistance(distance)}`:''):'';
    $('building-count').hidden=!scopedRooms.length;
    const bookable=available.filter(r=>r.requiresReservation).length,walkin=available.length-bookable;
    $('building-count').textContent=o.roomKind==='reservation'||!coverage.walkin?`${bookable} / ${rooms.length} 间可预约`:bookable?`${walkin} 间可自习 · ${bookable} 间可预约`:`${walkin} / ${rooms.length} 间可用`;
    const hasReservations=rooms.some(r=>r.requiresReservation);
    $('reservation-note').hidden=!hasReservations;
    $('reservation-note').textContent=hasReservations?`${!coverage.walkin?'当天仅有预约教室数据 · ':''}预约教室至少 3 人 · ${capturedTime(data.snapshot.reservations?.fetched_at)} 采集`:'';
    $('only-free-label').textContent=o.roomKind==='reservation'?'只看可预约':mode==='range'?'只看全程可用':'只看可用';
    $('timeline-legend').firstElementChild.textContent=o.roomKind==='reservation'?'可预约':hasReservations?'可用 / 可预约':'可用';
    renderPlans(plans,available.length,o.end!==null&&o.roomKind!=='reservation'&&coverage.walkin);
    renderRoomResults(o,rooms,available);
  } catch(e) {
    clearQueryResults();
    const date=$('date').value,kind=$('room-kind').value;
    const missing=!hasQueryDate(data.snapshot,date,kind),coverage=queryCoverage(data.snapshot,date);
    $('form-error').textContent=missing?'':e.message;
    const hint=kind==='walkin'&&coverage.reservation?'这一天尚无免预约教室数据。<button type="button" class="text-button" data-show-reservations>查看预约教室</button>':kind==='reservation'?'这一天的预约数据尚未更新，请选择其他日期。':'这一天暂无教室数据，请选择其他日期。';
    $('results').innerHTML=missing?`<div class="empty">${hint}</div>`:'';
    if(position)$('location-status').textContent='';
  }
}
function setMode(value){
  const range=value==='range',enteringRange=range&&mode!=='range';
  mode=value;
  live=!range;
  for(const [key,link] of Object.entries(modeLinks)){
    if(key===mode)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  if(modeFromURL()!==mode)history.replaceState(history.state,'',modeLinks[mode].href);
  document.title=range?`安排一段时间 - ${defaultTitle}`:defaultTitle;
  $('query-page-title').textContent=range?'安排一段时间':'空闲教室查询';
  $('query-time-title').textContent=range?'自习时段':'自习时间';
  $('start-caption').textContent=range?'开始时间':'时间';
  $('end-label').hidden=!range;
  $('end').required=range;
  if(enteringRange&&$('start').value&&$('end').value<=$('start').value)$('end').value='';
  $('only-free-label').textContent=range?'只看全程可用':'只看可用';
  if(live&&data){
    const now=beijingNow();
    if(![...$('date').options].some(o=>o.value===now.date))$('date').add(new Option('今天 '+now.date.slice(5).replace('-','/'),now.date));
    $('date').value=now.date;
    $('start').value=now.time;
  }
  render();
}
async function load(preserve=false){
  if(campusBlocked)return false;
  $('query-form').setAttribute('aria-busy','true');
  try{
    const response=await fetch('/api/data',{cache:'no-store',signal:AbortSignal.timeout(15000)});
    if(!response.ok){
      const failure=await response.json().catch(()=>({}));
      if(failure.access){acceptCampusStatus(failure.access);return false;}
      throw Error(failure.error||'暂时无法读取课表，请稍后重试。');
    }
    const result=await response.json();
    if(campusBlocked)return false;
    const saved=preserve?{date:$('date').value,start:$('start').value}:null;
    data=result;
    updateReservation(data.snapshot.reservations);
    syncStatus(data.collector);
    if(!refreshing)$('refresh').textContent=refreshLabel();
    $('refresh').title=data.sync_mode==='mobile'?'读取最新数据':'更新课表';
    const now=beijingNow();
    syncQueryDates();
    $('date').value=now.date;
    $('start').value=now.time;
    const knownBuildings=new Set(buildingNames());
    for(const name of selectedBuildings)if(!knownBuildings.has(name))selectedBuildings.delete(name);
    if(saved){
      if([...$('date').options].some(x=>x.value===saved.date))$('date').value=saved.date;
      $('start').value=saved.start;
    }else if(mode==='range'&&$('end').value<=$('start').value)$('end').value='';
    render();
    document.documentElement.dataset.pageReady='true';
    document.dispatchEvent(new Event('page-ready'));
    return true;
  }catch(e){
    const message=e.name==='TimeoutError'?'读取课表超时，请重试。':e.message;
    if(data)$('form-error').textContent=message;
    else{
      $('results').innerHTML=`<div class="empty">${esc(message)} <button id="retry">重试</button></div>`;
      $('retry')?.addEventListener('click',()=>void load());
    }
    return false;
  }finally{
    $('query-form').removeAttribute('aria-busy');
  }
}
$('query-form').addEventListener('submit',e=>{
  e.preventDefault();
  render();
  const target=$('form-error').textContent?$('form-error'):$('results');
  target.focus({preventScroll:true});
  target.scrollIntoView({behavior:'instant',block:'start'});
});
for(const [value,link] of Object.entries(modeLinks))link.addEventListener('click',event=>{
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  event.preventDefault();
  if(mode===value)return;
  history.pushState(null,'',link.href);
  transitionContent($('results'),()=>setMode(value),{direction:value==='range'?1:-1});
  $('query-page-title').focus({preventScroll:true});
});
window.addEventListener('popstate',()=>{
  const value=modeFromURL();
  if(value!==mode)setMode(value);
});
$('back-to-now').addEventListener('click',()=>{
  setMode('now');
  document.querySelector('.time-field .web-trigger')?.focus({preventScroll:true});
});
for(const id of ['date','start','end','transfer','only-free','room-kind'])$(id).addEventListener('change',()=>{if(['date','start'].includes(id))live=false;render();});
for(const id of ['min-seats','max-seats'])$(id).addEventListener('input',render);
$('clear-seats').addEventListener('click',()=>{
  $('min-seats').value='';$('max-seats').value='';render();
  $('min-seats').focus({preventScroll:true});
});
$('floor-choices').addEventListener('click',event=>{
  const button=event.target.closest('[data-floor]');
  if(!button)return;
  selectedFloor=button.dataset.floor;
  render();
  closeLocationOptions();
});
$('building-choices').addEventListener('click',event=>{
  const button=event.target.closest('[data-choose]');
  if(!button)return;
  const name=button.dataset.choose;
  if(name===ALL_BUILDINGS)selectBuildings([]);
  else if(!selectedBuildings.delete(name))selectedBuildings.add(name);
  render();
  if(name===ALL_BUILDINGS)closeLocationOptions();
});
$('location-status').addEventListener('click',event=>{
  const button=event.target.closest('[data-nearest]');
  if(!button)return;
  selectBuildings([button.dataset.nearest]);
  render();
});
$('clear-location').addEventListener('click',()=>{position=null;$('location-status').textContent='';$('clear-location').hidden=true;$('locate-label').textContent='离我最近';render();});
$('locate').addEventListener('click',()=>{
  if(!data)return;
  const button=$('locate'),status=$('location-status');
  if(!window.isSecureContext){status.textContent='定位需要 HTTPS 或本机访问；你仍可点选教学楼。';return;}
  if(!navigator.geolocation){status.textContent='当前浏览器不支持定位，请手动点选教学楼。';return;}
  position=null;
  $('clear-location').hidden=true;
  render();
  button.disabled=true;
  button.setAttribute('aria-busy','true');
  $('locate-label').textContent='定位中…';
  status.textContent='';
  const finish=()=>{
    button.disabled=false;
    button.removeAttribute('aria-busy');
    $('locate-label').textContent=position?'重新定位':'离我最近';
  };
  try{
    navigator.geolocation.getCurrentPosition(result=>{
      try{
        position=validatePosition(result.coords);
        const o=options();
        const ranking=locationSummary(roomsFor(data.snapshot,data.config,o.date,o.estimate),r=>matchesCapacity(r,o.seats)&&qualifiesAt(r,o));
        const closest=ranking.find(r=>r.count>0&&r.distance!==null)||ranking[0];
        if(closest)selectBuildings([closest.building]);
        else selectedFloor='';
        $('clear-location').hidden=false;
        render();
      }catch(e){status.textContent=e.message;}finally{finish();}
    },error=>{
      status.textContent=({
        1:'未获得定位权限，请允许定位后重试，或手动点选教学楼。',
        2:'暂时无法获取位置，请重试或手动点选教学楼。',
        3:'定位超时，请重试或手动点选教学楼。',
      })[error.code]||'定位失败，请手动点选教学楼。';
      finish();
    },{enableHighAccuracy:true,timeout:12000,maximumAge:60000});
  }catch(e){status.textContent='定位暂不可用，请手动点选教学楼。';finish();}
});
setInterval(()=>{const now=beijingNow();if(data&&mode==='now'&&live&&($('start').value!==now.time||$('date').value!==now.date)){if(![...$('date').options].some(o=>o.value===now.date))$('date').add(new Option(now.date,now.date));$('date').value=now.date;$('start').value=now.time;render();}},15000);
function refreshProgress(status){
 const b=$('refresh');
 if(status?.status==='collecting'){
  b.textContent=Number.isInteger(status.completed)?`已更新 ${Math.max(0,Math.min(30,status.completed))}/30`:'正在采集…';
 }else b.textContent='等待扩展…';
}
$('refresh').addEventListener('click',async()=>{
 if(refreshing)return;
 const readOnly=!data||data.sync_mode==='mobile';
 const b=$('refresh');clearTimeout(refreshReset);refreshing=true;b.disabled=true;b.textContent=readOnly?'刷新中…':'连接中…';b.setAttribute('aria-busy','true');
 $('form-error').textContent='';
 let succeeded=false;
 try{
  if(readOnly){succeeded=await load(true);return;}
  const r=await fetch('/api/refresh',{method:'POST',signal:AbortSignal.timeout(15000)}),body=await r.json();
  if(!r.ok)throw Error(body.error||'更新失败');
  if(r.status===202){
   const previous=body.collector?.last_success||0,deadline=Date.now()+360000;
   refreshProgress(body.collector);
   $('sync-status').hidden=true;
   while(true){
    await new Promise(resolve=>setTimeout(resolve,1000));
    const response=await fetch('/api/collector/status',{signal:AbortSignal.timeout(10000)});if(!response.ok)throw Error('本地服务不可用');
    const status=await response.json();
    if(status.last_success>previous)break;
    if(['blocked','retry'].includes(status.status))throw Error(status.message);
    if(Date.now()>deadline)throw Error('浏览器同步超时，请确认 Chrome 正在运行');
    refreshProgress(status);
   }
  }
  succeeded=await load(true);
 }catch(e){$('form-error').textContent=e.name==='TimeoutError'?'连接超时，请确认本地服务正在运行':e.message;}
 finally{
  refreshing=false;b.disabled=false;b.removeAttribute('aria-busy');b.textContent=succeeded?(readOnly?'已刷新':'已更新'):refreshLabel();
  if(succeeded)refreshReset=setTimeout(()=>{b.textContent=refreshLabel();},3000);
 }
});
// Observe new browser snapshots without resetting a user's query or scrolling.
async function checkUpdates(){
 if(refreshing||document.hidden||!data)return;
 try{
  const r=await fetch('/api/collector/status',{cache:'no-store',signal:AbortSignal.timeout(10000)});if(!r.ok)return;
  const status=await r.json();syncStatus(status);
  const portalChanged=status.fetched_at&&status.fetched_at!==data.snapshot.fetched_at;
  const bookingsChanged='reservation_fetched_at' in status&&
    status.reservation_fetched_at!==(data.snapshot.reservations?.fetched_at??null);
  if(portalChanged||bookingsChanged)await load(true);
  $('refresh').title=status.mode==='mobile'?'读取最新数据':status.message||refreshLabel();
 }catch{ /* Existing saved results remain usable while the service is offline. */ }
}
setInterval(checkUpdates,30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkUpdates();});
window.addEventListener('pageshow',()=>void checkUpdates());

installPickers();
setMode(modeFromURL());
installGuide('classrooms');
await campusStatus();campusReady=true;
await load();
if(document.modelContext?.registerTool){
  try{
    await document.modelContext.registerTool({
      name:'query_classrooms',
      title:'查询空闲教室',
      description:'设置日期、时间和教学楼，更新教室列表并返回可用教室和换教室方案。',
      inputSchema:{
        type:'object',
        properties:{
          date:{type:'string'},
          start:{type:'string'},
          end:{type:'string'},
          building:{type:'string',description:'单栋教学楼名称，或用 all 查询所有教学楼'},
          buildings:{type:'array',items:{type:'string'},description:'所选教学楼名称，空数组表示不限教学楼'},
          minSeats:{type:'integer',minimum:1,description:'最少座位数'},
          maxSeats:{type:'integer',minimum:1,description:'最多座位数'},
        },
        required:['date','start'],
        additionalProperties:false,
      },
      annotations:{readOnlyHint:false,untrustedContentHint:true},
      execute(input){
        valid({date:input.date,start:minute(input.start),end:input.end?minute(input.end):null});
        const seats=capacityRange(input.minSeats??$('min-seats').value,input.maxSeats??$('max-seats').value);
        if(seats.error)throw Error(seats.error);
        const names=input.buildings??(input.building?[input.building]:[...selectedBuildings]);
        const selection=input.buildings==null&&input.building===ALL_BUILDINGS?[]:names;
        const knownBuildings=new Set(buildingNames());
        if(!Array.isArray(selection)||selection.some(name=>!knownBuildings.has(name)))throw Error('未知教学楼');
        setMode(input.end?'range':'now');
        live=false;
        $('date').value=input.date;
        $('start').value=input.start;
        if(input.end)$('end').value=input.end;
        if(input.minSeats!==undefined)$('min-seats').value=input.minSeats;
        if(input.maxSeats!==undefined)$('max-seats').value=input.maxSeats;
        selectBuildings(selection);
        render();
        return lastResult;
      },
    });
  }catch(e){console.warn('WebMCP unavailable',e.message);}
}
