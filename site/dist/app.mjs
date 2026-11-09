import {installPickers,syncPickers} from './field-pickers.mjs';
import {timelineScale,timelineSegments,timelineVerticalLayout,timelineOffset} from './timeline.mjs';
import {floorInfo,floorOptions,floorLabel} from './floors.mjs';
import {locations,validatePosition,formatDistance,rankBuildings} from './geo.mjs';
import {minute,clock,beijingNow,roomsFor,currentStatus,covers,planTransfers} from './engine.mjs';
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let refreshing=false,refreshReset;
let data,mode='now',live=true,lastResult,visibleRooms=new Map(),position=null,selectedFloor='';
const refreshLabel=()=>data&&data.sync_mode!=='mobile'?'更新课表':'刷新数据';
const buildingNames=()=>[...new Set(data.snapshot.queries.map(q=>q.building))];
function selectBuilding(name){if($('building').value!==name)selectedFloor='';$('building').value=name;render();}
function syncBuildingButtons(){for(const b of $('building-choices').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.choose===$('building').value));}
function syncFloors(rooms,building){
  const picker=$('floor-picker'),choices=$('floor-choices');
  picker.hidden=!building;
  if(!building){selectedFloor='';choices.innerHTML='';delete choices.dataset.signature;return;}
  const keys=floorOptions(rooms,data.config);
  if(selectedFloor&&!keys.includes(selectedFloor))selectedFloor='';
  const signature=JSON.stringify([building,keys]);
  if(choices.dataset.signature!==signature){
    choices.innerHTML=['',...keys].map(key=>`<button type="button" class="building-choice" data-floor="${esc(key)}" aria-pressed="false">${key?esc(floorLabel(key)):'全部楼层'}</button>`).join('');
    choices.dataset.signature=signature;
  }
  for(const button of choices.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.floor===selectedFloor));
}
function locationSummary(rooms,qualifies){if(!position)return [];const counts={};for(const r of rooms)if(qualifies(r))counts[r.building]=(counts[r.building]||0)+1;const ranking=rankBuildings([...new Set(rooms.map(r=>r.building))],position,counts);const candidates=ranking.filter(r=>r.count>0&&r.distance!==null),nearest=candidates[0];$('location-status').innerHTML=nearest?`附近可用：<button type="button" class="text-button" data-nearest="${esc(nearest.building)}">${esc(nearest.building)}</button> · 直线约 ${formatDistance(nearest.distance)}${candidates[1]&&candidates[1].distance-nearest.distance<2*position.accuracy?' · 相邻楼距离接近':''}`:'所选条件下没有可直接使用的空闲教室。';return ranking;}

function syncStatus(status){
 const el=$('sync-status');if(!el)return;
 if(status?.mode==='mobile'){el.hidden=true;el.textContent='';return;}
 let message='';
 if(status?.status==='blocked')message=status.message;
 else if(status?.status==='retry')message=status.message;
 else if(status?.connected===false)message='自动同步未连接，请保持 Chrome 与采集扩展开启';
 el.hidden=!message;el.textContent=message;
 if(status?.status==='blocked'){
  const link=document.createElement('a');link.href='https://portal.pku.edu.cn/publicQuery/#/freeClassroom';link.target='_blank';link.rel='noreferrer';link.textContent=' 打开门户';el.append(link);
 }
}
function options(){return {date:$('date').value,start:minute($('start').value),end:mode==='range'?minute($('end').value):null,estimate:true,building:$('building').value,buffer:Number($('transfer').value)};}
function valid(o){if(!data.snapshot.queries.some(q=>q.date===o.date))throw Error('这一天暂无课表，等待门户提供数据。');if(o.end!==null&&o.end<=o.start)throw Error('结束时间须晚于开始时间，暂不支持跨天查询。');if(o.start>=1440)throw Error('开始时间须早于 24:00。');}
const timelineLabels={free:'可自习',occupied:'课表占用',closed:'未开放',unknown:'未确认'};
const rulerObserver=new ResizeObserver(()=>layoutRuler());
let rulerScale,rulerQuery,rulerLayoutKey='',rulerViewKey='';
const boardScroll=new Map();
function rulerHTML(scale) {
  return `<div class="time-ruler"><div class="ruler-corner">时间</div><div class="axis-wrap"><div class="ruler-axis" aria-label="时间从上往下">${scale.ticks.map(time=>`<span class="ruler-tick" data-time="${time}"><span class="ruler-label">${clock(time)}</span></span>`).join('')}</div></div></div>`;
}
function layoutRuler() {
  if(!rulerScale||!$('results').querySelector('.ruler-axis'))return;
  const textScale=parseFloat(getComputedStyle(document.documentElement).fontSize)/16;
  const key=JSON.stringify([rulerScale.ticks,textScale]);
  const layout=timelineVerticalLayout(rulerScale,textScale);
  if(key!==rulerLayoutKey){
    rulerLayoutKey=key;$('results').style.setProperty('--timeline-height',layout.height+'px');
    for(const tick of $('results').querySelectorAll('.ruler-tick'))tick.style.top=timelineOffset(layout,Number(tick.dataset.time))+'px';
    for(const segment of $('results').querySelectorAll('.segment')){
      const start=timelineOffset(layout,Number(segment.dataset.start)),end=timelineOffset(layout,Number(segment.dataset.end));
      segment.style.top=start+'px';segment.style.height=(end-start)+'px';
    }
  }
  for(const marker of $('results').querySelectorAll('.query-marker')){
    marker.hidden=rulerQuery.start<rulerScale.from||rulerQuery.start>rulerScale.to;
    marker.style.top=timelineOffset(layout,rulerQuery.start)+'px';
  }
  for(const range of $('results').querySelectorAll('.query-range')){
    const start=timelineOffset(layout,rulerQuery.start),end=timelineOffset(layout,rulerQuery.end);
    range.style.top=start+'px';range.style.height=Math.max(0,end-start)+'px';range.hidden=end<=start;
  }
  $('timeline-legend').querySelector('.ruler-swipe').hidden=![...$('results').querySelectorAll('.room-board')].some(el=>el.scrollWidth>el.clientWidth+1);
}
function syncRuler(scale) {
  rulerObserver.disconnect();rulerScale=scale;rulerQuery=options();rulerLayoutKey='';
  const axis=$('results').querySelector('.ruler-axis');$('timeline-legend').hidden=!axis;if(!axis)return;
  layoutRuler();
  const key=JSON.stringify([rulerQuery.date,mode,live?'live':rulerQuery.start,rulerQuery.end,rulerQuery.building,selectedFloor]);
  if(key!==rulerViewKey)boardScroll.clear();rulerViewKey=key;
  const layout=timelineVerticalLayout(scale,parseFloat(getComputedStyle(document.documentElement).fontSize)/16);
  for(const board of $('results').querySelectorAll('.room-board')){
    const building=board.dataset.timetableBuilding,saved=boardScroll.get(building);
    board.scrollTop=saved?.top??Math.max(0,timelineOffset(layout,rulerQuery.start)-40);
    board.scrollLeft=saved?.left??0;
    board.addEventListener('scroll',()=>{if(board.isConnected)boardScroll.set(building,{top:board.scrollTop,left:board.scrollLeft});},{passive:true});
    rulerObserver.observe(board);
  }
  rulerObserver.observe(axis.querySelector('.ruler-label'));
}
function chart(room,scale,o) {
  const segments=timelineSegments(room,data.snapshot.periods,scale);
  const description=segments.map(s=>`${clock(s.start)}–${clock(s.end)} ${timelineLabels[s.kind]}`).join('，');
  return `<div class="timeline" role="img" aria-label="${esc(room.building+' '+room.room+'：'+description)}">${segments.map(s=>`<span class="segment ${s.kind}" data-start="${s.start}" data-end="${s.end}" aria-hidden="true"></span>`).join('')}<span class="query-marker" aria-hidden="true"></span>${o.end!==null?'<span class="query-range" aria-hidden="true"></span>':''}</div>`;
}
function roomSummary(room,o){const s=currentStatus(room,data.snapshot.periods,o.start);let label=s.label,sub='',kind=s.kind;if(o.end!==null){if(covers(room,o.start,o.end)){label='全程可用';kind='free';const win=room.windows.find(([a,b])=>a<=o.start&&b>=o.end);sub=`空闲至 ${clock(win[1])}`;}else if(room.access.kind==='unknown'){label='开放待核实';sub='可查看下方课表';}else{label='不能覆盖全程';kind='occupied';const win=room.windows.filter(([a,b])=>b>o.start&&a<o.end).sort((a,b)=>Math.min(b[1],o.end)-Math.max(b[0],o.start)-(Math.min(a[1],o.end)-Math.max(a[0],o.start)))[0];sub=win?`可用 ${clock(Math.max(o.start,win[0]))}–${clock(Math.min(o.end,win[1]))}`:'所选时段暂无可用窗口';}}else if(s.kind==='free')sub=`空闲至 ${clock(s.until)}`;else if(s.next)sub=`${clock(s.next[0])} 后可用，至 ${clock(s.next[1])}`;else if(s.kind==='unknown'&&room.access.kind==='unknown'){const p=data.snapshot.periods.find(p=>minute(p.start)<=o.start&&minute(p.end)>o.start);sub=p?(room['c'+p.period]==='占用'?'当前课表占用':'当前课表未占用'):'该时间无独立占用记录';}else sub='当天暂无后续可用时段';return {label,sub,kind};}
function roomHTML(room,o,scale){
  const {label,sub,kind}=roomSummary(room,o),key=room.building+':'+room.room;
  visibleRooms.set(key,room);
  return `<div class="room"><div class="room-meta"><button type="button" class="room-name" data-room="${esc(key)}" aria-label="查看${esc(room.building+' '+room.room)}详情">${esc(room.room)}</button><span class="capacity">${esc(room.cap)} 座</span><div class="status ${kind}"><strong>${label}</strong><small>${sub}</small></div></div><div class="room-chart">${chart(room,scale,o)}</div></div>`;
}
function showRoom(key){
  const room=visibleRooms.get(key);if(!room)return;
  const {label,sub}=roomSummary(room,options());
  $('room-info-title').textContent=room.building+' '+room.room;
  $('room-info-content').innerHTML=`<p>${esc(room.cap)} 座${room.access.hours?` · 开放 ${room.access.hours.open}–${room.access.hours.close}`:''}</p><p><strong>${label}</strong><br>${sub}</p><h3>当天可用时段</h3><p class="room-windows">${room.windows.length?room.windows.map(w=>`<span>${clock(w[0])}–${clock(w[1])}</span>`).join(''):'暂无可用时段'}</p>`;
  $('room-info').showModal();
}
function qualifiesAt(room,o){return o.end!==null?covers(room,o.start,o.end):currentStatus(room,data.snapshot.periods,o.start).kind==='free';}
function render(){syncPickers();if(!data)return;syncBuildingButtons();try{const o=options();const allRooms=roomsFor(data.snapshot,data.config,o.date,o.estimate),buildingRooms=allRooms.filter(r=>r.building===o.building);syncFloors(buildingRooms,o.building);valid(o);$('form-error').textContent='';const rooms=buildingRooms.filter(r=>!selectedFloor||floorInfo(r,data.config).key===selectedFloor);const qualifies=r=>qualifiesAt(r,o);const available=rooms.filter(qualifies),unknown=rooms.filter(r=>r.access.kind==='unknown');const ranking=locationSummary(allRooms,qualifies),distances=new Map(ranking.map(r=>[r.building,r.distance]));const plans=o.end!==null?planTransfers(rooms,o.start,o.end,o.buffer):[];lastResult={floor:selectedFloor||null,date:o.date,start:clock(o.start),end:o.end===null?null:clock(o.end),available:available.map(r=>({building:r.building,room:r.room,windows:r.windows.map(w=>w.map(clock))})),plans:plans.map(p=>({building:p.building,changes:p.changes,sessions:p.sessions.map(s=>({room:s.room.room,start:clock(s.start),end:clock(s.end)}))}))};
$('overview').innerHTML=`<div><strong>${available.length}</strong><span>${mode==='now'?'当前可用':'全程可用'}</span></div><div><strong>${rooms.length}</strong><span>查询教室</span></div><div><strong>${new Set(rooms.map(r=>r.building)).size}</strong><span>教学楼</span></div><div><strong>${unknown.length}</strong><span>开放待核实</span></div>`;
$('transfer-link').hidden=!plans.length;$('transfer-link').textContent=`换教室方案 · ${plans.length}`;
$('result-title').textContent=mode==='now'?`${clock(o.start)} 教室情况`:`${clock(o.start)}–${clock(o.end)} 自习安排`;
const fetched=data.snapshot.fetched_at.slice(0,16).replace('T',' '),age=(Date.now()-new Date(data.snapshot.fetched_at).getTime())/3600000;
$('data-time').textContent=`${o.date} · 课表更新 ${fetched}${age>24?' · 数据已超过 24 小时，请更新':''}${data.snapshot.errors?.length?' · 部分楼宇数据缺失':''}`;
$('plans').innerHTML=(plans.length?'<h2 class="range-note">换教室方案</h2>':'')+plans.map((p,i)=>`<article class="plan"><h3>方案 ${i+1} · ${esc(p.building)}${p.sameFloor?'同层':'同楼'}换教室</h3><p>换 ${p.changes} 次 · 途中共 ${p.walkingMinutes} 分钟${p.sameFloor?'':' · 楼层尚未核实'}</p><div class="plan-steps">${p.sessions.map((s,j)=>`${j?`<div class="walk-step">${clock(p.sessions[j-1].end)}–${clock(s.start)}<br>换教室</div>`:''}<div class="plan-step"><strong>${clock(s.start)}–${clock(s.end)}</strong><small>${esc(p.building)} ${esc(s.room.room)}</small></div>`).join('')}</div></article>`).join('');
if(o.end!==null&&!available.length)$('plans').insertAdjacentHTML('afterbegin',`<p class="range-note">${plans.length?'没有全程空闲的教室，可按以下方案中途换教室。':(selectedFloor?'所选楼层内没有全程空闲的教室，也未找到可行的切换方案。试试其他楼层或缩短时间。':'没有覆盖全程的教室，也未找到可行的同楼切换方案。试试缩短时间或选择其他教学楼。')}</p>`);
const scale=timelineScale(data.snapshot.periods,rooms);const buildings=[o.building];visibleRooms.clear();const buildingHTML=buildings.map(building=>{const all=rooms.filter(r=>r.building===building),count=all.filter(qualifies).length;let list=all.filter(r=>!$('only-free').checked||qualifies(r));if(!list.length)return '';list.sort((a,b)=>Number(qualifies(b))-Number(qualifies(a))||String(a.room).localeCompare(String(b.room),'zh-CN',{numeric:true}));const visible=list;const ac=all[0].access;const hours=ac.hours?`${ac.hours.open}–${ac.hours.close}`:ac.kind==='override'?'临时封楼':'开放时间待核实';return `<article class="building"><div class="building-head"><div><h3>${esc(building)}${selectedFloor?` · ${esc(floorLabel(selectedFloor))}`:''}</h3><p>${hours}${position&&distances.get(building)!=null?` · 直线约 ${formatDistance(distances.get(building))}`:''}</p></div><span class="badge ${ac.kind==='unknown'?'unknown':''}">${count} / ${all.length} 间可用</span></div><div class="room-board" data-timetable-building="${esc(building)}" tabindex="0" aria-label="${esc(building)}教室时间表，可上下浏览时间、左右浏览教室"><div class="room-list" style="--room-count:${visible.length}">${rulerHTML(scale)}${visible.map(r=>roomHTML(r,o,scale)).join('')}</div></div></article>`;}).join('');$('results').innerHTML=buildingHTML?buildingHTML:'<div class="empty">没有符合条件的教室。取消“只看符合条件”可查看全部课表。</div>';syncRuler(scale);
}catch(e){rulerObserver.disconnect();$('timeline-legend').hidden=true;const missing=!data.snapshot.queries.some(q=>q.date===$('date').value);$('form-error').textContent=missing?'':e.message;$('transfer-link').hidden=true;$('results').innerHTML=missing?'<div class="empty">这一天暂无完整课表，等待门户提供数据。</div>':'';if(missing){$('result-title').textContent=$('date').value+' · 暂无数据';$('data-time').textContent='';}$('plans').innerHTML='';$('overview').innerHTML='';lastResult=null;if(position)$('location-status').textContent='请先选择有效查询时间。';}}
function setMode(value){mode=value;live=value==='now';$('now-mode').classList.toggle('active',live);$('range-mode').classList.toggle('active',!live);$('now-mode').setAttribute('aria-pressed',String(live));$('range-mode').setAttribute('aria-pressed',String(!live));$('start-caption').textContent=live?'时间':'从';$('back-to-now').hidden=!live;$('end-label').hidden=live;$('transfer-label').hidden=live;$('transfer-options').hidden=live;if(live){const now=beijingNow();if(![...$('date').options].some(o=>o.value===now.date))$('date').add(new Option('今天 · '+now.date.slice(5).replace('-','/'),now.date));$('date').value=now.date;$('start').value=now.time;}render();}
async function load(preserve=false){document.querySelector('.primary').disabled=true;const saved=preserve?{date:$('date').value,start:$('start').value,building:$('building').value}:null;try{const response=await fetch('/api/data',{cache:'no-store',signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('暂时无法读取课表，请稍后重试。');data=await response.json();syncStatus(data.collector);if(!refreshing)$('refresh').textContent=refreshLabel();$('refresh').title=data.sync_mode==='mobile'?'读取最新数据':'更新课表';const dates=[...new Set(data.snapshot.queries.map(q=>q.date))],now=beijingNow();const labels=['今天','明天','后天'],windowDates=labels.map((_,i)=>new Date(Date.parse(now.date+'T00:00:00Z')+i*86400000).toISOString().slice(0,10));$('date').innerHTML=[...new Set([...windowDates,...dates])].sort().map(d=>{const diff=Math.round((Date.parse(d)-Date.parse(now.date))/86400000);return `<option value="${d}">${labels[diff]||d} · ${d.slice(5).replace('-','/')}${dates.includes(d)?'':' · 暂无数据'}</option>`;}).join('');$('date').value=now.date;$('start').value=now.time;const names=buildingNames(),chosen=saved?.building||$('building').value;$('building').value=names.includes(chosen)?chosen:names[0]||'';$('building-choices').innerHTML=names.map(b=>`<button type="button" class="building-choice" data-choose="${esc(b)}" aria-pressed="${b===$('building').value}">${esc(b)}</button>`).join('');if(saved){if([...$('date').options].some(x=>x.value===saved.date))$('date').value=saved.date;$('start').value=saved.start;}render();return true;}catch(e){const message=e.name==='TimeoutError'?'读取课表超时，请重试。':e.message;if(data){$('form-error').textContent=message;}else{$('results').innerHTML=`<div class="empty">${esc(message)} <button id="retry">重试</button></div>`;$('retry')?.addEventListener('click',()=>void load());$('data-time').textContent='未载入课表';}return false;}finally{document.querySelector('.primary').disabled=!data;}}
$('query-form').addEventListener('submit',e=>{
  e.preventDefault();
  render();
  const target=lastResult?$('overview'):$('form-error');
  target.focus({preventScroll:true});
  target.scrollIntoView({behavior:'instant',block:'start'});
});$('back-to-now').addEventListener('click',()=>setMode('now'));$('now-mode').addEventListener('click',()=>setMode('now'));$('range-mode').addEventListener('click',()=>setMode('range'));
for(const id of ['date','start','end','transfer','only-free'])$(id).addEventListener('change',()=>{if(['date','start'].includes(id))live=false;render();});
$('floor-choices').addEventListener('click',e=>{const b=e.target.closest('[data-floor]');if(b){selectedFloor=b.dataset.floor;render();}});
$('building-choices').addEventListener('click',e=>{const b=e.target.closest('[data-choose]');if(b)selectBuilding(b.dataset.choose);});
$('location-status').addEventListener('click',e=>{const b=e.target.closest('[data-nearest]');if(b)selectBuilding(b.dataset.nearest);});
$('clear-location').addEventListener('click',()=>{position=null;$('location-status').textContent='';$('clear-location').hidden=true;$('locate').textContent='◎ 离我最近';render();});
$('locate').addEventListener('click',()=>{if(!data)return;const button=$('locate'),status=$('location-status');if(!window.isSecureContext){status.textContent='定位需要 HTTPS 或本机访问；你仍可点选教学楼。';return;}if(!navigator.geolocation){status.textContent='当前浏览器不支持定位，请手动点选教学楼。';return;}position=null;$('clear-location').hidden=true;render();button.disabled=true;button.textContent='定位中…';status.textContent='';const finish=()=>{button.disabled=false;button.textContent=position?'◎ 重新定位':'◎ 离我最近';};try{navigator.geolocation.getCurrentPosition(result=>{try{position=validatePosition(result.coords);const o=options(),ranking=locationSummary(roomsFor(data.snapshot,data.config,o.date,o.estimate),r=>qualifiesAt(r,o));$('building').value=(ranking.find(r=>r.count>0&&r.distance!==null)||ranking[0])?.building||$('building').value;selectedFloor='';$('clear-location').hidden=false;render();}catch(e){status.textContent=e.message;}finally{finish();}},error=>{status.textContent=({1:'未获得定位权限，请允许定位后重试，或手动点选教学楼。',2:'暂时无法获取位置，请重试或手动点选教学楼。',3:'定位超时，请重试或手动点选教学楼。'})[error.code]||'定位失败，请手动点选教学楼。';finish();},{enableHighAccuracy:true,timeout:12000,maximumAge:60000});}catch(e){status.textContent='定位暂不可用，请手动点选教学楼。';finish();}});
$('results').addEventListener('click',e=>{const button=e.target.closest('[data-room]');if(button)showRoom(button.dataset.room);});
$('close-room-info').addEventListener('click',()=>$('room-info').close());
$('room-info').addEventListener('click',e=>{if(e.target===$('room-info')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();}});
setInterval(()=>{const now=beijingNow();$('live-clock').textContent=now.time;if(data&&mode==='now'&&live&&($('start').value!==now.time||$('date').value!==now.date)){if(![...$('date').options].some(o=>o.value===now.date))$('date').add(new Option(now.date,now.date));$('date').value=now.date;$('start').value=now.time;render();}},15000);
$('live-clock').textContent=beijingNow().time;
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
  if(status.fetched_at&&status.fetched_at!==data?.snapshot.fetched_at)await load(true);
  $('refresh').title=status.mode==='mobile'?'读取最新数据':status.message||refreshLabel();
 }catch{ /* Existing saved results remain usable while the service is offline. */ }
}
setInterval(checkUpdates,30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkUpdates();});
window.addEventListener('pageshow',()=>void checkUpdates());

installPickers();await load();
if(document.modelContext?.registerTool){try{await document.modelContext.registerTool({name:'query_classrooms',title:'查询空闲教室',description:'设置日期、时间和教学楼，更新教室列表并返回可用教室和换教室方案。',inputSchema:{type:'object',properties:{date:{type:'string'},start:{type:'string'},end:{type:'string'},building:{type:'string'}},required:['date','start'],additionalProperties:false},annotations:{readOnlyHint:false,untrustedContentHint:true},execute(input){const o={date:input.date,start:minute(input.start),end:input.end?minute(input.end):null};valid(o);if(input.building&&!buildingNames().includes(input.building))throw Error('未知教学楼');setMode(input.end?'range':'now');live=false;$('date').value=input.date;$('start').value=input.start;if(input.end)$('end').value=input.end;$('building').value=input.building||$('building').value;selectedFloor='';render();return lastResult;}});}catch(e){console.warn('WebMCP unavailable',e.message);}}
