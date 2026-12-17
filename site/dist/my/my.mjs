import {onCommittedInput} from '../text-input.mjs';
import {icon} from '../ink.mjs';
import {durationText} from '../room-choice.mjs';
import {compactViewport,readView,saveView} from '../view-preferences.mjs';
import {transitionContent,announce} from '../motion.mjs';
import {installGuide} from '../guide.mjs';
import {campusStatus,watchCampusStatus,acceptCampusStatus,renderCampusGate} from '../campus-access.mjs';
import {beijingNow,clock,minute} from '../engine.mjs';
import {installPickers,syncPickers} from '../field-pickers.mjs';
import {locations} from '../locations.mjs';
import {floorOptions,floorLabel} from '../floors.mjs';
import {courseLocations,isSportsLocation} from '../course-locations.mjs';
import {studySlots,prepareStudyDay,recommendForDay,roomCapacity,capacityRange,savedStudyChoices,addDays,schoolPeriods} from '../personal-engine.mjs';
import {scheduleWindow,scheduleLanes,schedulePosition,scheduleMinuteHeight} from './schedule-layout.mjs';
import {installCourseImport} from './course-import.mjs';

const $=id=>document.getElementById(id), days=['一','二','三','四','五','六','日'];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const weekday=d=>(new Date(d+'T12:00:00+08:00').getUTCDay()+6)%7;
const shortDate=d=>`${Number(d.slice(5,7))}月${Number(d.slice(8,10))}日`;
const place=c=>[c.place,c.room].filter(Boolean).join(' ');
const title=c=>c.title||'未命名课程';
const seatLabel=room=>roomCapacity(room)===null?'座位数未知':roomCapacity(room)+' 座';
function preferredTimetableView(){
  const saved=readView('timetable',['agenda','day','week'],compactViewport.matches?'agenda':'week');
  return saved==='day'?'agenda':saved;
}
let session={user:null,csrf:''}, selectedDate=beijingNow().date, view=preferredTimetableView();
let accountRequested=new URLSearchParams(location.search).get('account')==='1';
// Some phone keyboards shrink only the visual viewport. Keep the form
// actions inside it and let just the form body scroll.
const viewport=window.visualViewport;
function sizeEditors(){
  const style=document.documentElement.style;
  if(!viewport||viewport.scale!==1||!compactViewport.matches){
    style.removeProperty('--editor-height');
    style.removeProperty('--editor-offset');
    return;
  }
  style.setProperty('--editor-height','min(100dvh, '+viewport.height+'px)');
  style.setProperty('--editor-offset',viewport.offsetTop+'px');
}
viewport?.addEventListener('resize',sizeEditors);
viewport?.addEventListener('scroll',sizeEditors);
sizeEditors();
const endedDates=new Set();let agendaNextEnd=Infinity;
compactViewport.addEventListener('change',()=>{view=preferredTimetableView();renderCalendar();});
let calendar={events:[],courses:[]}, publicData=null, revision=null, preference='balanced';
let editing=null, selectedEvent=null, chosenBuilding='', previewTimer, previewSequence=0;
let previewController=null,previewKey='',previewCache=new Map(),calendarRenderPending=false;
let previewPromise=null,courseSubmitAttempted=false,validationTarget=null,firstCourseResult=null,editorSequence=0;
let editorBase=null, editorToday='', editorSelectedDate='', initialSchedule='', initialPhase='', initiallyStarted=true, firstDateChosen=false;
let editorPeriods=schoolPeriods,customTime=false,customTimeDraft=null;
let periodStart=null,periodEnd=null,periodAnchor=null;
let calendarSequence=0, checking=false, formBusy=false, publicError='';
const courseDrafts=new Map();
let courseDirty=false;
let calendarLoadingTimer=null, publicRequest=null,campusBlocked=false,campusReady=false;
watchCampusStatus(state=>{
  const wasBlocked=campusBlocked;campusBlocked=!state.allowed;
  $('campus-gate').hidden=!campusBlocked;
  if(campusBlocked){
    hideCalendarLoading();$('timetable').hidden=true;
    calendar={events:[],courses:[]};revision=null;publicData=null;scheduleSlots.clear();calendarSequence++;
    $('calendar').replaceChildren();$('study-results').replaceChildren();$('first-course-result').hidden=true;
    for(const dialog of document.querySelectorAll('dialog[open]:not(.release-notice):not(#account-dialog)'))dialog.close();
    renderCampusGate($('campus-gate'),state,()=>checkSync());
  }else if(wasBlocked&&campusReady&&!checking)void checkSync();
});
let scheduleSlots=new Map(),activeStudyKey=null;
let studyChoices={},savingStudyChoice=false,savingStudyRoom='',studyChoiceError='';
const studyBuildings=new Set();
let studyMode='system',studyFloor='',studyCandidates=[];
let renderedWindow=null,renderedToday='',renderedViewportKey='';

async function api(path,body,method=body===undefined?'GET':'POST',{signal,timeoutMs=15000}={}) {
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),timeoutMs);
  const abort=()=>controller.abort();
  if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
  try {
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',signal:controller.signal,
      headers:body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':session.csrf},
      body:body===undefined?undefined:JSON.stringify(body)});
    const result=await response.json().catch(error=>{
      if(error.name==='AbortError')throw error;
      throw Error('暂时无法读取服务器数据，请稍后重试');
    });
    if(result.access)acceptCampusStatus(result.access);
    if(!response.ok) throw Object.assign(new Error(result.error||'操作失败，请重试'),{status:response.status});
    return result;
  } catch(e) {
    if(signal?.aborted)throw e;
    if(e.name==='AbortError'&&path==='/api/data')throw Error('读取教室数据超时，请重试。');
    if(e.name==='AbortError') throw Error(path.startsWith('/api/auth/')
      ? '请求超时，请稍后重试。'
      : '请求超时，请重试；尚未确认是否保存成功时，先刷新课表核对。');
    if(e instanceof TypeError) throw Error('网络连接失败，请稍后重试。');
    throw e;
  } finally {clearTimeout(timeout);signal?.removeEventListener('abort',abort);}
}

const courseImport=installCourseImport({api,onManual:()=>openEditor(),onImported:async result=>{
  const owner=session.user?.username,navigation=++navigationSequence;
  const current=()=>owner===session.user?.username&&navigation===navigationSequence;
  $('calendar').setAttribute('aria-busy','true');
  try{
    selectedDate=beijingNow().date;
    await loadCalendar();
    if(!current())return;
    if(!calendar.events.length){selectedDate=result.first_date;await loadCalendar();}
    if(!current())return;
    $('notice').textContent=`已导入 ${result.imported} 条课程安排${result.skipped?`，跳过 ${result.skipped} 条相同安排`:''}。`;
  }finally{if(current())$('calendar').removeAttribute('aria-busy');}
}});

function acceptSession(result) {
  const old=session.user?.username, name=result.user?.username;
  if(old===name&&result.user&&result.user.revision<session.user.revision)return;
  if(old!==name) {
    navigationSequence++;$('calendar').removeAttribute('aria-busy');
    courseDrafts.clear();courseDirty=false;welcomeDismissed=false;$('reset-draft').onclick=null;
    firstCourseResult=null;$('first-course-result').hidden=true;
    calendar={events:[],courses:[]};revision=null;editing=null;selectedEvent=null;scheduleSlots.clear();activeStudyKey=null;
    calendarSequence++;renderedWindow=null;renderedViewportKey='';$('calendar').replaceChildren();
    for(const dialog of document.querySelectorAll('dialog[open]:not(.release-notice)')) dialog.close();
    $('course-form').reset();$('account-dialog').querySelectorAll('form').forEach(f=>f.reset());
  }
  session={user:result.user,csrf:result.csrf};
  courseImport.setEnabled(!!result.user&&!!result.features?.course_image_import,result.user?.username);
  preference=result.preferences?.proximity||'balanced';
  studyChoices=result.preferences?.study_choices||{};
  $('proximity').value=preference;
  $('auth').hidden=!!session.user;$('timetable').hidden=campusBlocked||!session.user||revision===null;$('account-button').hidden=!session.user;
  if(session.user&&revision===null&&!campusBlocked)beginCalendarLoading();
  else hideCalendarLoading();
  $('account-button').textContent='账号';$('account-button').title=session.user?.username||'';
  $('security-settings-title').textContent=session.user?.has_recovery_question?'修改密保':'设置密保';
  if(!session.user) {$('calendar').replaceChildren();$('study-results').replaceChildren();markPageReady();}
}

function markPageReady(){document.documentElement.dataset.pageReady='true';document.dispatchEvent(new Event('page-ready'));}

function calendarLoading(error){
  if(campusBlocked)return hideCalendarLoading();
  clearTimeout(calendarLoadingTimer);
  calendarLoadingTimer=null;
  $('calendar-loading').setAttribute('aria-busy',String(!error));
  $('calendar-loading-message').textContent=error?error.message:'正在读取课表…';
  $('calendar-retry').hidden=!error;
  $('calendar-loading').hidden=false;
}

function beginCalendarLoading(){
  if(calendarLoadingTimer!==null)return;
  if(!$('calendar-loading').hidden)calendarLoading();
  else calendarLoadingTimer=setTimeout(calendarLoading,200);
}

function hideCalendarLoading(){
  clearTimeout(calendarLoadingTimer);
  calendarLoadingTimer=null;
  $('calendar-loading').hidden=true;
}
$('calendar-retry').onclick=()=>{void checkSync();};

async function loadCalendar({direction=0,animate=false}={}) {
  if(campusBlocked)await campusStatus(true);
  if(!session.user||campusBlocked) return;
  const seq=++calendarSequence,weekStart=addDays(selectedDate,-weekday(selectedDate));
  const initial=revision===null;
  const courses=api(`/api/me/calendar?start=${weekStart}&end=${addDays(weekStart,6)}`);
  // Keep the first timetable hidden until both requests settle.
  const [result]=await Promise.all([courses,initial?loadPublic():null]);
  if(seq!==calendarSequence)return;
  if(result.user?.username===session.user?.username&&result.user?.revision<session.user?.revision)return;
  if(result.user?.username!==session.user?.username)acceptSession(result);
  if(!result.user)return;
  calendar=result;revision=result.user.revision;preference=result.preferences.proximity;
  studyChoices=result.preferences.study_choices||{};
  $('proximity').value=preference;
  if(animate&&!initial)transitionContent($('calendar'),renderCalendar,{direction});else renderCalendar();
  if(initial&&publicError)$('notice').textContent=publicError;
  hideCalendarLoading();
  $('timetable').hidden=false;
  markPageReady();
}

function loadPublic(manual=false) {
  if(campusBlocked)return Promise.resolve();
  if(publicRequest)return publicRequest;
  const refresh=$('refresh-classrooms');
  refresh.disabled=true;
  if(manual)refresh.textContent='刷新中…';
  // Show the courses even when the initial classroom request stalls.
  publicRequest=api('/api/data',undefined,'GET',{timeoutMs:revision===null?5000:15000}).then(data=>{
    if(campusBlocked)return;
    publicData=data;
    if($('notice').textContent===publicError)$('notice').textContent='';
    publicError='';
    renderCalendar();
    if(manual){
      refresh.textContent='已刷新';
      setTimeout(()=>{if(refresh.textContent==='已刷新')refresh.textContent='刷新';},1800);
    }else if(refresh.textContent==='重试')refresh.textContent='刷新';
  }).catch(error=>{
    publicError=error.message;
    if(revision!==null)$('notice').textContent=publicError;
    if(manual||!publicData)refresh.textContent='重试';
  }).finally(()=>{
    publicRequest=null;
    refresh.disabled=false;
  });
  return publicRequest;
}

function renderCalendar() {
  const focused=document.activeElement;
  const selector=focused?.closest('#week-strip')&&focused.dataset.date
    ? `[data-date="${focused.dataset.date}"]` : null;
  renderCalendarContent();
  if(selector&&!focused.isConnected)$('week-strip').querySelector(selector)?.focus({preventScroll:true});
}

const renderedMarkup=new WeakMap();
function setMarkup(element,html){
  if(renderedMarkup.get(element)===html&&element.hasChildNodes())return;
  element.innerHTML=html;renderedMarkup.set(element,html);
}

let welcomeDismissed=false;
$('welcome-hide').onclick=()=>{welcomeDismissed=true;$('course-welcome').hidden=true;};
function renderCalendarContent() {
  if(campusBlocked||!session.user||revision===null)return;
  if($('course-dialog').open){calendarRenderPending=true;return;}
  calendarRenderPending=false;
  $('calendar-date').value=selectedDate;
  syncPickers();
  $('agenda-view').setAttribute('aria-pressed',String(view==='agenda'));
  $('week-view').setAttribute('aria-pressed',String(view==='week'));
  $('schedule-legend').hidden=view!=='week';
  const first=addDays(selectedDate,-weekday(selectedDate)),now=beijingNow(),today=now.date;
  const todayButton=$('today');
  todayButton.textContent=selectedDate===today?'现在':'今天';
  todayButton.setAttribute('aria-label',selectedDate===today?'定位到现在':'回到今天');
  const dates=Array.from({length:7},(_,i)=>addDays(first,i));
  $('schedule-content').classList.toggle('agenda-view',view==='agenda');
  $('calendar').classList.toggle('agenda',view==='agenda');
  $('course-welcome').hidden=welcomeDismissed||!!calendar.courses?.length||!!calendar.events.length||!!firstCourseResult;
  $('course-methods').textContent=$('add-course').dataset.importChoices==='true'?'可以导入截图、Excel 或 CSV，也可以手动填写。':'选择上课时间和地点，就能看到自习推荐。';
  const visibleDates=view==='week'?dates:[selectedDate];
  const visibleEvents=calendar.events.filter(e=>visibleDates.includes(e.date));
  scheduleSlots=new Map();
  const missingStudyDates=new Set(),recommendationDates=[today,addDays(today,1),addDays(today,2)];
  for(const d of publicData?visibleDates:[]) {
    const events=visibleEvents.filter(e=>e.date===d);
    if(!events.length&&!recommendationDates.includes(d))continue;
    const gaps=studySlots(events,d,publicData.config,publicData.snapshot?.periods||schoolPeriods);
    if(!gaps.length)continue;
    const day=prepareStudyDay(d,publicData.snapshot,publicData.config,today);
    if(!day.complete)missingStudyDates.add(d);
    for(const g of gaps) {
      const key=`${d}|${g.kind}|${g.start}|${g.end}`,choices=savedStudyChoices(studyChoices,d,g);
      const r=recommendForDay(g,day,preference,choices);
      const best=r.selected;
      scheduleSlots.set(key,{date:d,day,gap:g,result:r,best,start:best?.start??g.start,end:best?.end??g.end});
    }
  }
  const dayMessage=d=>missingStudyDates.has(d)?'当天暂无教室数据':'';
  setMarkup($('week-strip'),(view==='week'?'<span class="time-corner" aria-hidden="true"></span>':'')+dates.map((d,i)=>`<button type="button" data-date="${d}" aria-label="${shortDate(d)} 星期${days[i]}${view==='week'&&dayMessage(d)?' '+dayMessage(d):''}" aria-pressed="${d===selectedDate}" class="${d===today?'today':''}"><span>${days[i]}</span><b>${Number(d.slice(8))}</b>${view==='week'&&dayMessage(d)?`<small class="date-data-note" title="${dayMessage(d)}">${compactViewport.matches?'暂无数据':dayMessage(d)}</small>`:''}</button>`).join(''));
  $('calendar-data-status').textContent=view==='week'?'':dayMessage(selectedDate);
  $('calendar-data-status').hidden=!$('calendar-data-status').textContent;
  $('study-tools').hidden=!scheduleSlots.size&&(!!publicData||!publicError);
  $('study-preference').hidden=true;
  renderFirstCourseResult();
  renderedToday=today;
  if(view==='agenda'){
    renderedWindow=null;renderedViewportKey='';
    renderAgenda(visibleEvents,now,!publicData||!!dayMessage(selectedDate));
    if($('study-dialog').open)renderRecommendations();
    return;
  }
  const window=scheduleWindow(visibleEvents,[...scheduleSlots.values()],visibleDates.includes(today)?minute(now.time):null),duration=window.end-window.start;
  renderedWindow=window;
  const ticks=Array.from({length:duration/60+1},(_,i)=>window.start+i*60);
  const minuteHeight=compactViewport.matches ? .6 : scheduleMinuteHeight,minimumCourseMinutes=18/minuteHeight;
  $('calendar').style.setProperty('--schedule-height',duration*minuteHeight/16+'rem');
  $('calendar').style.setProperty('--schedule-hour-height',60*minuteHeight/16+'rem');
  const columns=visibleDates.map(d=>{
    const events=visibleEvents.filter(e=>e.date===d);
    const courses=scheduleLanes(events,minimumCourseMinutes).map(({event:e,start,end,lane,columns})=>{
      const p=schedulePosition(start,end,window,minimumCourseMinutes),description=`${e.start_time}–${e.end_time} ${title(e)} ${place(e)}${e.conflict?' 时间冲突':''}`;
      return `<button type="button" class="schedule-event course-item${e.conflict?' conflict':''}${end-start<65?' compact':''}${end-start<35?' tiny':''}" data-course="${esc(e.id)}" data-original="${e.original_date}" style="top:${p.top}%;height:${p.height}%;left:${lane/columns*100}%;width:${100/columns}%" aria-label="${esc(description)}" title="${esc(description)}"><div class="event-content"><time>${e.start_time}–${e.end_time}</time><div class="event-details"><strong>${esc(title(e))}</strong><small>${esc(place(e))}</small></div>${e.conflict?'<small class="conflict-note">时间冲突</small>':''}</div></button>`;
    }).join('');
    const studies=[...scheduleSlots.entries()].filter(([,s])=>s.date===d&&!missingStudyDates.has(d)).map(([key,{gap:g,result:r,best,start,end}])=>{
      const p=schedulePosition(start,end,window,0);
      const label=best?`${best.building} ${best.room.room}`:studyUnavailable(g,r);
      const description=`${clock(start)}–${clock(end)} 自习：${label}${best?`，${seatLabel(best.room)}`:''}`;
      return `<button type="button" class="schedule-event study-item${best?'':' unavailable'}${end-start<65?' compact':''}${end-start<35?' tiny':''}" data-study="${key}" data-study-kind="${g.kind}" style="top:${p.top}%;height:${p.height}%" aria-label="${esc(description)}" title="${esc(description)}"><div class="event-content"><time>${clock(start)}–${clock(end)}</time><div class="event-details"><strong>${esc(label)}</strong><small class="study-capacity">${best?seatLabel(best.room):'自习'}</small></div></div></button>`;
    }).join('');
    return `<section class="day-column${d===today?' is-today':''}" data-day="${d}" aria-label="${shortDate(d)}日程">${courses}${studies}</section>`;
  }).join('');
  const axis=`<div class="time-axis" aria-hidden="true">${ticks.map(t=>`<span style="top:${(t-window.start)/duration*100}%">${clock(t)}</span>`).join('')}</div>`;
  setMarkup($('calendar'),axis+columns);
  const viewportKey=selectedDate+'|'+compactViewport.matches;
  if(viewportKey!==renderedViewportKey){
    renderedViewportKey=viewportKey;
    requestAnimationFrame(()=>{
      if(view!=='week'||renderedViewportKey!==viewportKey)return;
      const scroll=$('schedule-scroll'),column=$('calendar').querySelector(`[data-day="${selectedDate}"]`);
      if(!column)return;
      const axisWidth=$('calendar').querySelector('.time-axis').offsetWidth;
      scroll.scrollLeft=Math.max(0,column.offsetLeft-axisWidth);
    });
  }
  updateCurrentTime();
  if($('study-dialog').open)renderRecommendations();
}

function renderAgenda(events,now,missingData){
  const isNow=(start,end)=>selectedDate===now.date&&start<=minute(now.time)&&minute(now.time)<end;
  const rows=events.map(e=>({start:minute(e.start_time),end:minute(e.end_time),kind:'course',html:`<button type="button" class="agenda-item agenda-course${isNow(minute(e.start_time),minute(e.end_time))?' in-progress':''}" data-course="${esc(e.id)}" data-original="${e.original_date}"><span class="agenda-time">${e.start_time}–${e.end_time}</span><span class="agenda-detail"><strong>${esc(title(e))}</strong><span>${esc(place(e))}</span>${e.conflict?'<span class="conflict-note">课程时间冲突</span>':''}</span><span class="agenda-kind">${isNow(minute(e.start_time),minute(e.end_time))?'上课中':'课程'}</span></button>`}));
  if(!missingData)for(const [key,{gap:g,result:r,best,start,end}] of scheduleSlots){
    const label=best?`${best.building} ${best.room.room}`:studyUnavailable(g,r);
    rows.push({start,end,kind:'study',html:`<button type="button" class="agenda-item agenda-study${isNow(start,end)?' in-progress':''}${best?'':' unavailable'}" data-study="${esc(key)}" data-study-kind="${g.kind}"><span class="agenda-time">${clock(start)}–${clock(end)}</span><span class="agenda-detail"><strong>${esc(label)}</strong>${best?`<span>${esc(seatLabel(best.room))}${best.nextRoom?'　下节课在这里':best.previousRoom?'　不用换教室':best.nextTravel?'　到下节课约 '+best.nextTravel+' 分钟':''}</span>`:''}</span><span class="agenda-kind">推荐自习</span></button>`});
  }
  rows.sort((a,b)=>a.start-b.start||(a.kind===b.kind?a.end-b.end:a.kind==='course'?-1:1));
  const isToday=selectedDate===now.date,time=minute(now.time);
  agendaNextEnd=isToday?Math.min(...rows.flatMap(r=>[r.start,r.end]).filter(t=>t>time)):Infinity;
  const ended=rows.filter(r=>isToday&&r.end<=time),upcoming=rows.filter(r=>!isToday||r.end>time);
  setMarkup($('calendar'),`<section class="agenda-list" data-day="${selectedDate}" aria-label="${shortDate(selectedDate)}日程">${upcoming.map(r=>r.html).join('')||`<p class="agenda-empty">${ended.length?'今天的安排已结束':events.length||missingData?'暂无课程安排':'这一天暂无安排'}</p>`}${ended.length?`<details class="agenda-ended" data-date="${selectedDate}" ${endedDates.has(selectedDate)?'open':''}><summary>已结束 ${ended.length} 项</summary>${ended.map(r=>r.html).join('')}</details>`:''}</section>`);
}
$('calendar').addEventListener('toggle',event=>{
  if(!event.target.matches('.agenda-ended'))return;
  if(event.target.open)endedDates.add(event.target.dataset.date);else endedDates.delete(event.target.dataset.date);
},true);

function updateCurrentTime(){
  if(view==='agenda'){const now=beijingNow();if(session.user&&!document.hidden&&(renderedToday!==now.date||selectedDate===now.date&&minute(now.time)>=agendaNextEnd))renderCalendar();return;}
  if(!session.user||!renderedWindow||document.hidden)return;
  const now=beijingNow(),time=minute(now.time),column=$('calendar').querySelector(`[data-day="${now.date}"]`);
  if(renderedToday!==now.date||(column&&(time<renderedWindow.start||time>=renderedWindow.end))){
    if($('course-dialog').open){calendarRenderPending=true;$('calendar').querySelector('.current-time')?.remove();}
    else renderCalendar();
    return;
  }
  if(!column){$('calendar').querySelector('.current-time')?.remove();return;}
  let marker=column.querySelector('.current-time');
  if(!marker){marker=document.createElement('div');marker.className='current-time';marker.setAttribute('role','img');marker.setAttribute('aria-live','off');marker.innerHTML='<span></span>';column.append(marker);}
  marker.style.top=((time-renderedWindow.start)/(renderedWindow.end-renderedWindow.start)*100)+'%';
  marker.classList.toggle('at-top',time-renderedWindow.start<24);
  marker.setAttribute('aria-label',`北京时间 ${now.date} ${now.time}`);
  marker.firstElementChild.textContent='现在 '+now.time;
}
function tickCurrentTime(){updateCurrentTime();setTimeout(tickCurrentTime,60000-Date.now()%60000+20);}

function studyUnavailable(g,result){
  if(g.conflict)return '课程时间冲突';
  if(![g.before,g.after].filter(Boolean).every(c=>courseLocations[c.building||c.reference_building]))return '请完善上课地点';
  if(result?.reason==='travel')return '转场时间不足';
  return '暂无连续空闲教室';
}

function renderFirstCourseResult(){
  const panel=$('first-course-result'),event=firstCourseResult&&calendar.events.find(e=>e.id===firstCourseResult.id&&e.date===firstCourseResult.date);
  panel.hidden=!event||selectedDate!==firstCourseResult.date;
  if(panel.hidden)return;
  $('first-course-description').textContent=`${shortDate(event.date)} ${event.start_time}–${event.end_time} ${event.title?event.title+' ':''}${place(event)}`;
  const slots=[...scheduleSlots.entries()].filter(([,s])=>s.date===event.date&&(s.gap.before?.id===event.id||s.gap.after?.id===event.id));
  const target=$('first-course-studies');
  if(!publicData||slots.some(([,s])=>!s.day.complete)){
    const message=!publicData?'暂时无法读取教室数据，请稍后刷新。':event.date<beijingNow().date?
      '这门课在已过去的日期，当前只提供今天及后两天的教室数据。':'这一天的教室数据尚未更新，更新后会显示课前课后的自习推荐。';
    target.innerHTML=`<p class="first-course-note">${message}</p>`;
    return;
  }
  target.innerHTML=slots.map(([key,{gap,best,result,start,end}])=>{
    const label=gap.after?.id===event.id?'课前自习':'课后自习';
    const room=best?`${best.building} ${best.room.room}`:studyUnavailable(gap,result);
    const travel=best?(gap.after?.id===event.id?(best.nextRoom?'上课无需换教室':best.nextTravel?`距上课地点步行约 ${best.nextTravel} 分钟`:'与上课地点同楼'):(best.previousRoom?'下课后可以留在这里':best.previousTravel?`从上课地点步行约 ${best.previousTravel} 分钟`:'与上课地点同楼')):'';
    const detail=`<span class="first-study-time">${label}<small>${clock(start)}–${clock(end)}</small></span><span class="first-study-room"><strong>${esc(room)}</strong>${travel?`<small>${esc(travel)}</small>`:''}</span>`;
    return best?`<button type="button" class="first-study" data-study="${esc(key)}" aria-label="${esc(label+' '+room+'，查看和更换教室')}">${detail}</button>`:`<div class="first-study unavailable">${detail}</div>`;
  }).join('')||'<p class="first-course-note">这一天暂时没有可推荐的课前课后自习时段。</p>';
}
$('dismiss-first-course').onclick=()=>{firstCourseResult=null;$('first-course-result').hidden=true;};
$('first-course-studies').onclick=e=>{const button=e.target.closest('[data-study]');if(button)openStudy(button.dataset.study);};

async function showFirstCourseResult(id,course,dates){
  // Read actual occurrences from the existing calendar API, including courses
  // whose first few preview dates have already passed this week.
  const owner=session.user?.username,today=beijingNow().date,start=course.start_date>today?course.start_date:today;
  const end=[addDays(start,89),'2100-12-31'].sort()[0];
  let upcoming;
  try {upcoming=await api(`/api/me/calendar?start=${start}&end=${end}`);}catch {}
  if(session.user?.username!==owner)return;
  const next=upcoming?.events.filter(e=>e.id===id).sort((a,b)=>a.date.localeCompare(b.date))[0];
  const date=next?.date||dates.find(d=>d>=today)||dates.at(-1);
  firstCourseResult={id,date};selectedDate=date;
  await loadCalendar();
  if(!$('first-course-result').hidden&&!document.querySelector('dialog[open]')){
    $('first-course-result').focus({preventScroll:true});
    $('first-course-result').scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});
  }
}

function distanceLabel(n){return n<1?'同楼':n<1000?`约 ${Math.round(n/10)*10} 米`:`约 ${(n/1000).toFixed(1)} 公里`;}
function routeLabel(c) {
  if(c.previousRoom&&c.nextRoom)return '<small>前后两堂课都在这里，可自习到上课</small>';
  return (c.previousRoom?'<small>留在上堂课教室，无需移动</small>':c.previousTravel?`<small>从上节课过来，${distanceLabel(c.previousDistance)}，步行约 ${c.previousTravel} 分钟</small>`:'')+
    (c.nextRoom?'<small>下一堂课就在这里，可自习到上课</small>':c.nextTravel?`<small>到下节课，${distanceLabel(c.nextDistance)}，步行约 ${c.nextTravel} 分钟</small>`:'');
}
function renderStudyFilters(date) {
  $('study-custom').hidden=studyMode!=='custom';
  $('study-floor-filter').hidden=!studyBuildings.size;
  for(const button of $('study-modes').children)button.setAttribute('aria-pressed',String(button.dataset.studyMode===studyMode));
  for(const button of $('study-buildings').children)button.setAttribute('aria-pressed',String(studyBuildings.has(button.dataset.studyBuilding)));
  const rooms=publicData?.snapshot?.queries?.filter(q=>q.date===date&&studyBuildings.has(q.building))
    .flatMap(q=>(q.rows||[]).map(room=>({...room,building:q.building})))||[];
  const floors=floorOptions(rooms,publicData?.config||{});
  // A refresh must not silently broaden a floor the user explicitly chose.
  if(studyFloor&&!floors.includes(studyFloor))floors.push(studyFloor);
  const signature=JSON.stringify(floors);
  if($('study-floors').dataset.signature!==signature){
    $('study-floors').innerHTML=['',...floors].map(f=>`<button type="button" data-study-floor="${esc(f)}">${f?esc(floorLabel(f)):'不限楼层'}</button>`).join('');
    $('study-floors').dataset.signature=signature;
  }
  for(const button of $('study-floors').children)button.setAttribute('aria-pressed',String(button.dataset.studyFloor===studyFloor));
  for(const button of $('study-dialog').querySelectorAll('[data-study-mode],[data-study-building],[data-study-floor],#study-min-seats,#study-max-seats'))button.disabled=savingStudyChoice;
}
function studyOptionHTML(c,i,best,sharedTime,sharedRoute){
  const selected=c.room.id===best?.room.id,saving=savingStudyRoom===c.room.id;
  const time=sharedTime?'':`<span class="study-option-time">${clock(c.start)}–${clock(c.end)}</span>`;
  const route=sharedRoute===null?routeLabel(c):'';
  const detail=time+(route?`<span class="study-option-route">${route}</span>`:'');
  return `<button type="button" class="study-option${detail?'':' simple-choice'}" data-study-choice="${i}" data-study-room="${esc(c.room.id)}" aria-pressed="${selected}" aria-label="选用 ${esc(c.building)} ${esc(c.room.room)}，${clock(c.start)}至${clock(c.end)}，${seatLabel(c.room)}" ${sharedTime||sharedRoute?'aria-describedby="study-common-details"':''} ${savingStudyChoice?'disabled':''}>
    <span class="study-option-heading"><strong>${esc(c.building)} ${esc(c.room.room)}</strong><small class="study-option-capacity">${seatLabel(c.room)}</small></span>
    ${detail?`<span class="study-option-detail">${detail}</span>`:''}
    <span class="study-option-state" ${saving?'role="status"':''}>${saving?'保存中…':selected?'✓ 已选':'选择'}</span></button>`;
}

// A fragment never sends the course to the server. Only a reference building,
// day and time are passed to the finder, never a title, room number or owner.
function findNearby(id,course,date,start,end=null){
  const link=$(id);
  const building=course?.reference_building||course?.building;
  const now=beijingNow();
  const covered=publicData?.snapshot?.queries.some(q=>q.date===date);
  link.hidden=!covered||date<now.date||!Object.hasOwn(locations,building)||start>=1350||start<0||end!==null&&end<=start;
  if(link.hidden){link.removeAttribute('href');link.textContent='';return;}
  const params=new URLSearchParams({near:building,date,at:clock(start)});
  if(end!==null)params.set('until',clock(end));
  link.href=(end?'/?mode=range':'/')+'#'+params;
  link.innerHTML=icon('near')+esc(id==='event-near'?'下课后，找'+building+'附近的教室':'查看'+building+'附近的其他教室');
}
function renderRecommendations() {
  const slot=scheduleSlots.get(activeStudyKey);
  if(!slot){$('study-dialog').close();$('study-results').replaceChildren();return;}
  const {date,day,gap:g,best}=slot;
  $('study-preference').hidden=studyMode==='custom';
  renderStudyFilters(date);
  findNearby('study-near',g.after||g.before,date,best?.start??g.start,best?.end??g.end);
  const minSeats=$('study-min-seats').value,maxSeats=$('study-max-seats').value,range=capacityRange(minSeats,maxSeats);
  const seatError=studyMode==='custom'?([$('study-min-seats'),$('study-max-seats')].some(input=>!input.validity.valid)?'座位数请填写正整数':range.error):'';
  $('study-capacity-error').textContent=seatError;
  const r=studyMode==='system'?slot.result:studyBuildings.size&&!seatError?
    recommendForDay(g,day,preference,savedStudyChoices(studyChoices,date,g),{buildings:studyBuildings,floor:studyFloor,minSeats,maxSeats}):
    {full:[],message:''};
  studyCandidates=r.full;
  const first=r.full[0];
  const sharedTime=r.full.length>1&&r.full.every(c=>c.start===first.start&&c.end===first.end)?`${clock(first.start)}–${clock(first.end)}`:'';
  const sharedRoute=r.full.length>1&&r.full.every(c=>routeLabel(c)===routeLabel(first))?routeLabel(first):null;
  const focused=document.activeElement?.dataset.studyRoom;
  $('study-results').setAttribute('aria-busy',String(savingStudyChoice));
  $('study-heading').textContent=shortDate(date)+' 自习'+(best?'　'+durationText(best.end-best.start):'');
  const reference=[g.before,g.after].filter(c=>c&&!c.building&&c.reference_building).map(c=>`${place(c)}按${c.reference_building}估算`).join('；');
  const courseLabel=c=>`${esc(title(c))}（${esc(place(c))}）`;
  const route=[g.before?courseLabel(g.before):'', '自习', g.after?courseLabel(g.after):''].filter(Boolean).join(' → ');
  const anchored=!!(g.before||g.after);
  $('study-results').innerHTML=`<article class="study-gap">${anchored?`<p class="gap-anchors">${route}${reference?`<br>${esc(reference)}`:''}</p>`:''}${r.message?`<p class="muted">${esc(r.message)}</p>`:studyMode==='custom'&&!studyBuildings.size?'<p class="muted">请选择教学楼。</p>':''}
    ${r.full.length?`<div class="study-list-heading"><h4>全程空闲</h4></div>
    ${sharedTime||sharedRoute?`<div id="study-common-details" class="study-shared-detail">${sharedTime?`<span class="study-option-time">${sharedTime}</span>`:''}${sharedRoute||''}</div>`:''}
    <div class="study-options" role="group" aria-label="选择自习教室">${r.full.map((c,i)=>studyOptionHTML(c,i,best,sharedTime,sharedRoute)).join('')}</div>`:''}
    <p id="study-choice-error" class="error" role="alert">${esc(studyChoiceError)}</p>
    ${r.full.length&&g.after&&r.full.some(c=>!c.nextRoom)?'<p class="muted small route-note">下一堂课需换教室时，已预留 5 分钟。</p>':''}</article>`;
  if(focused&&!savingStudyChoice)[...$('study-results').querySelectorAll('[data-study-room]')].find(b=>b.dataset.studyRoom===focused)?.focus({preventScroll:true});
}

$('study-buildings').innerHTML=Object.keys(locations).map(b=>`<button type="button" data-study-building="${b}">${b}</button>`).join('');
$('study-modes').onclick=e=>{
  const button=e.target.closest('[data-study-mode]');if(!button||savingStudyChoice)return;
  studyMode=button.dataset.studyMode;studyChoiceError='';renderRecommendations();
};
$('study-buildings').onclick=e=>{
  const button=e.target.closest('[data-study-building]');if(!button||savingStudyChoice)return;
  const name=button.dataset.studyBuilding;
  if(!studyBuildings.delete(name))studyBuildings.add(name);
  if(!studyBuildings.size)studyFloor='';
  studyChoiceError='';renderRecommendations();
};
$('study-floors').onclick=e=>{
  const button=e.target.closest('[data-study-floor]');if(!button||savingStudyChoice)return;
  studyFloor=button.dataset.studyFloor;studyChoiceError='';renderRecommendations();
};
for(const id of ['study-min-seats','study-max-seats'])onCommittedInput($(id),()=>{studyChoiceError='';renderRecommendations();});
$('study-results').onclick=async e=>{
  const button=e.target.closest('[data-study-choice]'),key=activeStudyKey,slot=scheduleSlots.get(key);
  if(!button||!slot||savingStudyChoice)return;
  const candidate=studyCandidates.find(c=>c.room.id===button.dataset.studyRoom);
  if(!candidate)return;
  if(candidate.room.id===slot.best?.room.id){$('study-dialog').close();return;}
  const user=session.user?.username;
  savingStudyChoice=true;savingStudyRoom=candidate.room.id;studyChoiceError='';renderRecommendations();
  try {
    const r=await api('/api/me/preferences',{study_choice:{key,building:candidate.building,room:String(candidate.room.room)}},'PATCH');
    if(session.user?.username!==user)return;
    if(r.user)session.user=r.user;
    studyChoices=r.preferences.study_choices||{};preference=r.preferences.proximity;$('proximity').value=preference;
    renderCalendar();
    if(activeStudyKey===key){
      $('study-dialog').close();
      [...$('calendar').querySelectorAll('[data-study]')].find(el=>el.dataset.study===key)?.focus({preventScroll:true});
      announce(`自习地点已改为${candidate.building} ${candidate.room.room}`);
    }
  } catch(error) {
    if(session.user?.username===user&&activeStudyKey===key)studyChoiceError=error.message;
  } finally {
    savingStudyChoice=false;savingStudyRoom='';
    if($('study-dialog').open)renderRecommendations();
  }
};

let navigationSequence=0;
async function goDate(d) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||d<'2000-01-01'||d>'2100-12-31') return;
  const sequence=++navigationSequence,direction=d>selectedDate?1:d<selectedDate?-1:0;
  selectedDate=d;$('notice').textContent='';
  $('calendar').setAttribute('aria-busy','true');
  try {await loadCalendar({direction,animate:true});}catch(e){if(sequence===navigationSequence)$('notice').textContent=e.message;}
  finally{if(sequence===navigationSequence)$('calendar').removeAttribute('aria-busy');}
}
$('calendar-date').addEventListener('change',e=>goDate(e.target.value));
$('today').onclick=async()=>{
  await goDate(beijingNow().date);
  updateCurrentTime();
  const calendar=$('calendar');
  const target=view==='week'
    ? calendar.querySelector('.current-time')
    : calendar.querySelector('.agenda-list > .agenda-item, .agenda-empty');
  const behavior=matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth';
  (target||calendar).scrollIntoView({block:view==='week'?'center':'start',inline:'nearest',behavior});
};
$('previous-week').onclick=()=>goDate(addDays(selectedDate,-7));
$('next-week').onclick=()=>goDate(addDays(selectedDate,7));
$('week-strip').onclick=e=>{const b=e.target.closest('[data-date]');if(b)goDate(b.dataset.date);};
for(const mode of ['agenda','week'])$(mode+'-view').onclick=()=>{
  if(view===mode)return;
  view=mode;saveView('timetable',view);transitionContent($('calendar'),renderCalendar);
};
$('refresh-classrooms').onclick=()=>loadPublic(true);
$('proximity').onchange=async()=>{
  const next=$('proximity').value;$('proximity').disabled=true;$('preference-error').textContent='';
  try {const r=await api('/api/me/preferences',{proximity:next},'PATCH');preference=r.preferences.proximity;studyChoices=r.preferences.study_choices||{};renderCalendar();}
  catch(e){$('preference-error').textContent=e.message;$('proximity').value=preference;}
  finally{$('proximity').disabled=false;}
};

const authForm=$('auth-form'),authSwitches=[...document.querySelectorAll('[data-auth]')];
const registerRecovery=$('register-recovery-fields'), accountRecovery=$('account-recovery-fields');
let authMode='login', recoveryStep='username', resetToken=null, authBusy=false;

function syncCustomQuestion(fields) {
  const input=fields.querySelector('[name="custom_question"]');
  const custom=fields.querySelector('select').value==='custom';
  input.closest('label').hidden=!custom;
  input.disabled=!custom;
  if(!custom)input.value='';
}

for(const fields of [registerRecovery,accountRecovery]){
  fields.append($('recovery-fields-template').content.cloneNode(true));
  const help=fields.querySelector('.recovery-help');
  help.id=fields.id+'-help';
  fields.querySelector('[name="answer"]').setAttribute('aria-describedby',help.id);
  fields.querySelector('select').addEventListener('change',()=>syncCustomQuestion(fields));
}

function renderAuth() {
  $('username').placeholder=authMode==='register'?'3–32 位字母、数字、_ 或 -':'请输入用户名';
  $('auth-password').placeholder=authMode==='login'?'请输入密码':'至少 10 个字符';
  const recovering=authMode==='recover', resetting=recovering&&recoveryStep==='password';
  const askName=!recovering||recoveryStep==='username';
  for(const [id,visible] of [['username',askName],['auth-password',!recovering||resetting],['auth-confirm-password',resetting]]){
    const input=$(id);
    input.closest('label, #auth-password-field').hidden=!visible;
    input.disabled=!visible;
  }
  for(const [fields,visible] of [[registerRecovery,authMode==='register'],[$('recovery-challenge'),recovering&&recoveryStep==='answer']]){
    fields.hidden=!visible;
    fields.disabled=!visible;
  }
  $('auth-password-title').textContent=resetting?'新密码':'密码';
  $('auth-title').textContent={login:'登录我的课表',register:'创建账号',recover:'找回密码'}[authMode];
  $('auth-password').autocomplete=authMode==='login'?'current-password':'new-password';
  $('auth-submit').textContent=recovering
    ? {username:'查看密保问题',answer:'验证答案',password:'重设密码'}[recoveryStep]
    : {login:'登录',register:'创建账号'}[authMode];
  $('auth-back').hidden=askName;
  for(const button of authSwitches)button.hidden=button.dataset.auth==='login'?authMode==='login':authMode!=='login';
  syncPickers();
}

function changeAuth(mode) {
  const name=$('username').value;
  authForm.reset();
  $('username').value=name;
  authMode=mode;
  recoveryStep='username';
  resetToken=null;
  $('recovery-question').textContent='';
  $('auth-error').textContent='';
  $('auth-status').textContent='';
  syncCustomQuestion(registerRecovery);
  renderAuth();
}

function setAuthBusy(busy) {
  authBusy=busy;
  for(const control of [$('auth-fields'),$('auth-submit'),$('auth-back'),...authSwitches])control.disabled=busy;
}

for(const button of authSwitches)button.onclick=()=>{
  changeAuth(button.dataset.auth);
  if(authMode==='recover'){
    const username=$('username');
    if(username.validity.valid)authForm.requestSubmit();
    else username.focus();
    return;
  }
  $('auth-title').focus({preventScroll:true});
};
$('auth-back').onclick=()=>{
  changeAuth('recover');
  $('username').focus();
};

authForm.onsubmit=async event=>{
  event.preventDefault();
  if(authBusy)return;
  const values=Object.fromEntries(new FormData(authForm));
  const name=$('username').value;
  $('auth-error').textContent='';
  $('auth-status').textContent='';
  if(authMode==='recover'&&recoveryStep==='password'&&values.password!==$('auth-confirm-password').value){
    $('auth-error').textContent='两次输入的新密码不一致';
    $('auth-confirm-password').focus();
    return;
  }
  let nextFocus;
  setAuthBusy(true);
  try {
    // An expired anonymous cookie should not force users to lose what they just typed.
    const current=await api('/api/auth/session');
    session.csrf=current.csrf;
    if(authMode!=='recover'){
      const result=await api('/api/auth/'+authMode,values);
      acceptSession(result);
      changeAuth('login');
      $('notice').textContent='';
      await loadCalendar();
    }else if(recoveryStep==='username'){
      const {question}=await api('/api/auth/recovery-question',{username:name});
      if(!question)throw Error('找不到密保问题，请核对用户名或确认账号已设置密保');
      $('recovery-question').textContent=question;
      recoveryStep='answer';
      nextFocus=$('recovery-answer');
      renderAuth();
    }else if(recoveryStep==='answer'){
      const result=await api('/api/auth/verify-recovery',{username:name,answer:values.answer});
      resetToken=result.reset_token;
      $('recovery-answer').value='';
      recoveryStep='password';
      nextFocus=$('auth-password');
      renderAuth();
    }else{
      const result=await api('/api/auth/recover',{reset_token:resetToken,new_password:values.password});
      acceptSession(result);
      changeAuth('login');
      $('auth-status').textContent='密码已重设，请用新密码登录。';
      nextFocus=$('auth-password');
    }
  }catch(error){
    if(authMode==='recover'&&recoveryStep==='password'&&[401,410].includes(error.status)){
      changeAuth('recover');
      nextFocus=$('username');
    }
    if(session.user&&revision===null)calendarLoading(error);
    else (session.user?$('notice'):$('auth-error')).textContent=error.message;
  }finally{
    setAuthBusy(false);
    nextFocus?.focus();
  }
};

for(const b of document.querySelectorAll('.close-dialog'))b.onclick=()=>{
  const dialog=b.closest('dialog');
  if(dialog.id==='course-dialog'){if(formBusy)return;rememberCourseDraft();}
  if(dialog.id==='event-dialog'&&eventBusy)return;
  dialog.close();
};
$('study-dialog').addEventListener('close',()=>{activeStudyKey=null;studyChoiceError='';$('preference-error').textContent='';});
$('account-dialog').addEventListener('close',()=>{
  for(const id of ['password-settings','security-settings','delete-account'])$(id).open=false;
  $('password-form').reset();
  $('delete-form').reset();
  $('security-form').reset();
  syncCustomQuestion(accountRecovery);
  $('security-error').textContent='';
  $('security-status').textContent='';
});
$('account-button').onclick=()=>{$('account-title').textContent=session.user.username;$('account-notice').textContent='';$('account-dialog').showModal();};
function showRequestedAccount(){
  if(!accountRequested||!session.user||document.querySelector('dialog[open]:not(.guide-dialog)'))return;
  accountRequested=false;$('account-button').click();
  const url=new URL(location.href);url.searchParams.delete('account');history.replaceState(null,'',url);
}
document.addEventListener('close',showRequestedAccount,true);
$('logout').onclick=async()=>{try{acceptSession(await api('/api/auth/logout',{}));changeAuth('login');$('notice').textContent='';}catch(e){$('account-notice').textContent=e.message;}};
$('security-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const submit=form.querySelector('button[type="submit"]');
  if(submit.disabled)return;
  const csrf=session.csrf;
  submit.disabled=true;
  $('security-error').textContent='';
  $('security-status').textContent='';
  try{
    const result=await api('/api/auth/security-question',Object.fromEntries(new FormData(form)));
    if(session.csrf!==csrf)return;
    acceptSession(result);
    form.reset();
    syncCustomQuestion(accountRecovery);
    syncPickers();
    $('security-status').textContent='密保已保存。';
  }catch(error){
    if(session.csrf===csrf)$('security-error').textContent=error.message;
  }finally{
    submit.disabled=false;
  }
};
for(const [id,action] of [['password-form','password'],['delete-form','delete']])$(id).onsubmit=async e=>{
  e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');button.disabled=true;
  try {const r=await api('/api/auth/'+action,Object.fromEntries(new FormData(form)));acceptSession(r);form.reset();$('account-notice').textContent=action==='password'?'密码已修改，其他设备需重新登录。':'';}
  catch(error){$('account-notice').textContent=error.message;}
  finally{button.disabled=false;}
};

for(const [id,sports] of [['course-buildings',false],['course-sports',true]]){
  $(id).innerHTML=Object.keys(courseLocations).filter(name=>isSportsLocation(name)===sports)
    .map(name=>`<button type="button" data-building="${esc(name)}">${esc(name)}</button>`).join('');
}
$('reference-building').insertAdjacentHTML('beforeend',Object.keys(locations).map(b=>`<option>${b}</option>`).join(''));
$('weekdays').innerHTML=days.map((d,i)=>`<label><input type="checkbox" value="${i}" aria-label="星期${d}"><span>${d}</span></label>`).join('');
$('month-weekday').innerHTML='<option value="" disabled>请选择</option>'+days.map((d,i)=>`<option value="${i}">星期${d}</option>`).join('');
function chooseBuilding(b){
  chosenBuilding=b;
  $('chosen-place').textContent=b||'选择上课地点';
  $('course-place-action').hidden=!b;
  $('course-place-selector').open=false;
  document.querySelector('.course-place-heading').hidden=!b;
  $('course-room').disabled=!b;
  for(const button of $('place-choices').querySelectorAll('[data-building]'))button.setAttribute('aria-pressed',String(button.dataset.building===b));
  $('custom-location').hidden=b!=='其他地点';$('course-place').required=b==='其他地点';
  const optionalRoom=isSportsLocation(b)||b==='其他地点',room=$('course-room');
  $('room-label').textContent=optionalRoom?'场地 / 房间':'教室号';
  room.required=!optionalRoom;room.placeholder=optionalRoom?'选填':'必填，如203';
  if(optionalRoom){room.removeAttribute('pattern');$('room-error').textContent='';room.setAttribute('aria-invalid','false');}
  else room.setAttribute('pattern','.*\\S.*');
}
$('place-choices').onclick=e=>{const b=e.target.closest('[data-building]');if(b){courseDirty=true;chooseBuilding(b.dataset.building);schedulePreview();}};

function timeFields(){
  $('period-times').hidden=customTime;$('custom-times').hidden=!customTime;
  for(const id of ['course-start','course-end'])$(id).disabled=!customTime;
  $('toggle-custom-time').textContent=customTime?'按节次选择':'自定义时间';
  $('toggle-custom-time').setAttribute('aria-expanded',String(customTime));
  if(customTime){syncPickers();return;}
  const start=periodStart,end=periodEnd,extending=periodAnchor!==null;
  for(const button of $('period-choices').children){
    const i=Number(button.dataset.period),p=editorPeriods[i],selected=start!==null&&end!==null&&i>=start&&i<=end;
    button.setAttribute('aria-pressed',String(selected));
    button.classList.toggle('range-start',i===start);button.classList.toggle('range-end',i===end);
    const edge=i===start&&i===end?'起止':i===start?'开始':i===end?'结束':'';
    button.querySelector('small').textContent=edge||(extending?p.end:p.start);
    button.querySelector('small').classList.toggle('period-edge',!!edge);
    button.setAttribute('aria-label',`第${p.period}节，${p.start}–${p.end}${edge?'，'+edge:''}`);
  }
  $('period-selection').parentElement.hidden=false;
  $('period-selection').textContent=start===null?'单节课点一次，多节连上时点首尾两节':`第${editorPeriods[start].period}${end===start?'':'–'+editorPeriods[end].period}节 ${editorPeriods[start].start}–${editorPeriods[end].end}${extending?'，可再选一节延长':''}`;
  $('course-start').value=start===null?'':editorPeriods[start].start;
  $('course-end').value=end===null?'':editorPeriods[end].end;
  syncPickers();
}
function openTimeFields(c){
  // Freeze the period table while editing, even if public data refreshes.
  const periods=publicData?.snapshot?.periods;
  editorPeriods=Array.isArray(periods)&&periods.length===12&&periods.every((p,i)=>p.period===i+1&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.start)&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.end)&&p.start<p.end&&(!i||p.start>=periods[i-1].end))?periods.map(p=>({...p})):schoolPeriods;
  $('period-choices').innerHTML=editorPeriods.map((p,i)=>`<button type="button" data-period="${i}"><b>${p.period}</b><small>${p.start}</small></button>`).join('');
  customTimeDraft={start:c?.start_time||'',end:c?.end_time||''};
  const start=editorPeriods.findIndex(p=>p.start===customTimeDraft.start),end=editorPeriods.findIndex(p=>p.end===customTimeDraft.end);
  customTime=!!c&&(start<0||end<start);
  periodStart=start>=0&&end>=start?start:null;periodEnd=periodStart===null?null:end;periodAnchor=null;
  $('course-start').value=customTimeDraft.start;$('course-end').value=customTimeDraft.end;timeFields();
}
$('period-choices').onclick=e=>{
  const button=e.target.closest('[data-period]');if(!button||customTime)return;
  courseDirty=true;
  const chosen=Number(button.dataset.period);
  if(periodAnchor===null){periodStart=chosen;periodEnd=chosen;periodAnchor=chosen;}
  else{periodStart=Math.min(periodAnchor,chosen);periodEnd=Math.max(periodAnchor,chosen);periodAnchor=null;}
  timeFields();
  customTimeDraft={start:$('course-start').value,end:$('course-end').value};
  schedulePreview();
};
$('toggle-custom-time').onclick=()=>{
  courseDirty=true;
  periodAnchor=null;
  if(customTime){
    customTimeDraft={start:$('course-start').value,end:$('course-end').value};
    const start=editorPeriods.findIndex(p=>p.start===customTimeDraft.start),end=editorPeriods.findIndex(p=>p.end===customTimeDraft.end);
    if(start>=0&&end>=start){periodStart=start;periodEnd=end;}
  }else{
    $('course-start').value=customTimeDraft.start;$('course-end').value=customTimeDraft.end;
  }
  customTime=!customTime;timeFields();schedulePreview();
};

const weekStart=d=>addDays(d,-weekday(d));
const weeksBetween=(a,b)=>Math.round((new Date(a+'T12:00:00+08:00')-new Date(b+'T12:00:00+08:00'))/604800000);
const mod=(a,b)=>((a%b)+b)%b;
function occurrenceDateEdit(){return !!editing&&(editing.scope!=='all'||editorBase.recurrence.freq==='none');}
function ongoingCourse(){return !occurrenceDateEdit()&&$('start-status').value==='started';}
function phaseChoice(){return $('this-week').value==='yes'?0:Number($('next-class-week').value||1);}
function scheduleKey(){
  const freq=$('frequency').value;
  return JSON.stringify([freq,Number($('interval').value),
    freq==='weekly'?[...$('weekdays').querySelectorAll('input:checked')].map(x=>Number(x.value)):null,
    freq==='monthly'?[$('month-mode').value,Number($('month-day').value),Number($('month-weekday').value),Number($('nth').value)]:null,
    freq==='yearly'?[Number($('year-month').value),Number($('year-day').value)]:null]);
}
function recurrenceFields(){
  const freq=$('frequency').value,month=$('month-mode').value,end=$('repeat-end').value;
  const occurrence=occurrenceDateEdit(),ongoing=ongoingCourse(),interval=Math.max(1,Math.min(99,Number($('interval').value)||1));
  $('start-status-label').hidden=occurrence;
  $('first-date-label').hidden=!occurrence&&$('start-status').value!=='scheduled'&&freq!=='none';
  $('first-date').disabled=$('first-date-label').hidden;
  $('first-date-title').textContent=occurrence?(editing.scope==='future'?'本次起上课日期':'本次上课日期'):freq==='none'?'上课日期':'第一次上课日期';
  for(const id of ['interval-label','interval','interval-title'])$(id).hidden=freq==='none';
  $('frequency').closest('.repeat-rule').classList.toggle('is-once',freq==='none');
  $('weekly-fields').hidden=!!freq&&freq!=='weekly'||occurrence&&editing.scope==='one';$('monthly-fields').hidden=freq!=='monthly';
  $('repeat-end-label').hidden=freq==='none';$('repeat-end-fields').hidden=freq==='none'||!['until','count'].includes(end);
  $('yearly-fields').hidden=freq!=='yearly';
  $('current-week-fields').hidden=freq!=='weekly'||!ongoing||interval===1;
  const choices=Math.max(1,interval-1),next=$('next-class-week');
  if(next.options.length!==choices+1){const selected=next.value;next.innerHTML='<option value="" disabled>请选择</option>'+Array.from({length:choices},(_,i)=>`<option value="${i+1}">${i===0?'下周':i===1?'下下周':`${i+1} 周后`}</option>`).join('');next.value=Number(selected)<=choices&&selected?selected:'';}
  $('next-class-week-label').hidden=$('this-week').value!=='no'||interval<=2;
  $('month-day-label').hidden=month!=='date';$('nth-label').hidden=month!=='nth_weekday';$('month-weekday-label').hidden=!['nth_weekday','last_weekday'].includes(month);
  $('until-label').hidden=end!=='until';$('count-label').hidden=end!=='count';
  // Inactive inputs cannot block native form validation.
  for(const el of $('recurrence-fields').querySelectorAll('input,select'))el.disabled=!!el.closest('[hidden]');
  for(const el of $('weekdays').querySelectorAll('input'))el.disabled=$('weekly-fields').hidden;
  for(const group of document.querySelectorAll('[data-choice-for]'))for(const button of group.children)button.setAttribute('aria-pressed',String(button.dataset.value===$(group.dataset.choiceFor).value));
  const units={daily:'天',weekly:'周',monthly:'个月',yearly:'年'};
  const times=freq==='weekly'?Math.max(1,$('weekdays').querySelectorAll('input:checked').length):1;
  const rule=freq==='none'?'不重复':`每 ${interval} ${units[freq]||'周'} ${times} 次`;
  const ending=end==='until'?($('until').value?`${$('until').value} 结束`:'指定结束日期'):end==='count'?($('repeat-count').value?`共 ${$('repeat-count').value} 次`:'指定次数'):'不设结束';
  $('recurrence-description').textContent=rule+(freq==='none'?'':`，${ending}`);
  syncPickers();
}
for(const group of document.querySelectorAll('[data-choice-for]'))group.onclick=e=>{
  const button=e.target.closest('[data-value]');if(!button)return;
  const input=$(group.dataset.choiceFor);if(input.value===button.dataset.value)return;
  input.value=button.dataset.value;input.dispatchEvent(new Event('change',{bubbles:true}));
};
function formCourse(){
  const freq=editing?.scope==='one'?'none':$('frequency').value;
  const recurrence={freq,interval:Number($('interval').value),end:$('repeat-end').value||'forever'};
  if(freq==='weekly')recurrence.weekdays=[...$('weekdays').querySelectorAll('input:checked')].map(x=>Number(x.value));
  if(freq==='monthly')Object.assign(recurrence,{mode:$('month-mode').value,month_day:Number($('month-day').value),weekday:Number($('month-weekday').value),nth:Number($('nth').value)});
  if(freq==='yearly')Object.assign(recurrence,{month:Number($('year-month').value),month_day:Number($('year-day').value)});
  if(recurrence.end==='until')recurrence.until=$('until').value;
  if(recurrence.end==='count')recurrence.count=Number($('repeat-count').value);
  let first=$('first-date').value,align=false;
  const ongoing=ongoingCourse(),phase=freq==='weekly'&&recurrence.interval>1?phaseChoice():0;
  if(ongoing){
    const base=initiallyStarted?editorBase:null;
    first=base?.start_date||first;
    if(!base||scheduleKey()!==initialSchedule||String(phase)!==initialPhase){
      first=base?.start_date||editorToday;
      if(freq==='weekly'){
        const target=addDays(weekStart(editorToday),phase*7);
        first=base?weekStart(base.start_date):target;
        // Editing a series keeps its historical range. Only an explicit phase or
        // interval change shifts the old anchor into the selected active weeks.
        if(base&&(String(phase)!==initialPhase||freq!==base.recurrence.freq||recurrence.interval!==base.recurrence.interval))
          first=addDays(first,mod(weeksBetween(target,first),Math.max(1,recurrence.interval||1))*7);
      }else if(freq==='monthly')first=first.slice(0,8)+'01';
      else if(freq==='yearly')first=first.slice(0,4)+'-01-01';
      else if(freq==='none')first=$('first-date').value;
      align=freq!=='none';
    }
  }
  const started=occurrenceDateEdit()?(editorBase.started??editorBase.start_date<=editorToday):ongoing;
  return {title:$('course-title').value,start_date:first,started,align_start:align,start_time:$('course-start').value,end_time:$('course-end').value,
    building:chosenBuilding==='其他地点'?'':chosenBuilding,place:chosenBuilding==='其他地点'?$('course-place').value:chosenBuilding,
    reference_building:chosenBuilding==='其他地点'?$('reference-building').value:'',room:$('course-room').value,recurrence};
}
function courseFormIssue(){
  const issue=(message,target)=>({message,target});
  if(!occurrenceDateEdit()&&!['started','scheduled'].includes($('start-status').value))return issue('请选择课程是否已开始上课','start-status-label');
  if(!$('first-date').disabled&&!$('first-date').validity.valid)return issue('请选择有效的'+$('first-date-title').textContent,'first-date');
  if(!$('weekly-fields').hidden&&!$('weekdays').querySelector('input:checked'))return issue('请选择周几上课，可多选','weekly-fields');
  if(!customTime&&(periodStart===null||periodEnd===null))return issue('请选择上课节次，连堂课可点选起止两节','period-times');
  if(!$('course-start').value)return issue('请选择开始时间','course-start');
  if(!$('course-end').value)return issue('请选择结束时间','course-end');
  if($('course-end').value<=$('course-start').value)return issue('结束时间须晚于开始时间，课程不能跨天','course-end');
  if(!chosenBuilding)return issue('请选择上课地点','course-place-selector');
  if($('course-room').required&&!$('course-room').value.trim())return issue('请填写教室号','course-room');
  if(chosenBuilding==='其他地点'&&!$('course-place').value.trim())return issue('请填写上课地点','course-place');
  if(!$('current-week-fields').hidden&&!['yes','no'].includes($('this-week').value))return issue('请选择本周是否上课','current-week-fields');
  const invalid=[...$('course-form').querySelectorAll('input,select')].find(el=>!el.disabled&&!el.validity.valid);
  if(invalid){
    const messages={frequency:'请选择重复单位',interval:'重复间隔请填写 1–99 的整数','next-class-week':'请选择下次上课在哪一周',
      'month-mode':'请选择每月的上课方式','month-day':'上课日期请填写 1–31 的整数',nth:'请选择每月第几个星期',
      'month-weekday':'请选择每月上课的星期','year-month':'月份请填写 1–12 的整数','year-day':'日期请填写 1–31 的整数',
      until:'请选择有效的截止日期','repeat-count':'上课次数请填写 1–10000 的整数','course-title':'课程名称最多 100 个字符',
      'course-room':'请填写有效的教室号，最多 30 个字符','course-place':'上课地点最多 100 个字符'};
    return issue(messages[invalid.id]||'请检查这一项的填写内容',invalid.id);
  }
  return null;
}
function updateCourseBusy(){
  $('save-course').disabled=formBusy;
  $('course-dialog').querySelector('.close-dialog').disabled=formBusy;
  $('course-form').setAttribute('aria-busy',String(formBusy||!!previewPromise||!!previewTimer));
}
function cancelPreview(){
  clearTimeout(previewTimer);previewTimer=null;previewController?.abort();previewController=null;previewPromise=null;previewSequence++;
  updateCourseBusy();
}
function courseValidation(message,field,target=null){
  const output=$('course-validation');
  if(validationTarget){
    validationTarget.removeAttribute('aria-invalid');
    const described=(validationTarget.getAttribute('aria-describedby')||'').split(' ').filter(id=>id&&id!==output.id).join(' ');
    if(described)validationTarget.setAttribute('aria-describedby',described);else validationTarget.removeAttribute('aria-describedby');
  }
  validationTarget=message&&target?$(target):null;
  if(validationTarget){
    validationTarget.setAttribute('aria-invalid','true');
    validationTarget.setAttribute('aria-describedby',[(validationTarget.getAttribute('aria-describedby')||''),output.id].filter(Boolean).join(' '));
    const anchor=validationTarget.matches('input,select')?(validationTarget.closest('label, .repeat-rule')||validationTarget):validationTarget;
    if(anchor.matches('details'))anchor.append(output);else anchor.after(output);
  }else $(field==='time'?'course-time-feedback':field==='repeat'?'course-repeat-feedback':'course-feedback').prepend(output);
  output.textContent=message;
  syncPickers();
}
function revealCourseIssue(issue){
  if(issue.target==='course-room')$('room-error').textContent='';
  courseValidation(issue.message,null,issue.target);
  const target=issue.target?$(issue.target):$('course-validation');
  for(let node=target;node&&node!==$('course-form');node=node.parentElement)if(node.matches('details'))node.open=true;
  syncPickers();
  const focus=target.matches('.web-native')?target.closest('.web-field').querySelector('.web-trigger'):
    target.matches('input,select,button')?target:target.querySelector('summary,button:not(:disabled),input:not(:disabled):not([type=hidden])')||$('course-validation');
  focus.focus({preventScroll:true});
  $('course-validation').scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});
}
function acceptPreview(dates){
  courseValidation(dates.length?'':'此系列已没有上课日期，请检查截止日期或单次取消记录。','repeat');
  updateCourseBusy();
}
const coursePreviewKey=course=>JSON.stringify([course.start_date,course.started,course.align_start,course.recurrence,editing]);
function requestCoursePreview(course,key){
  if(previewPromise)return previewPromise;
  const seq=previewSequence,controller=new AbortController();previewController=controller;
  const pending=api('/api/me/courses/preview',{...course,edit:editing},'POST',{signal:controller.signal}).then(r=>{
    if(seq!==previewSequence||!$('course-dialog').open)return null;
    if(previewCache.size>=20)previewCache.delete(previewCache.keys().next().value);
    previewCache.set(key,r.dates);acceptPreview(r.dates);return r.dates;
  }).catch(error=>{
    if(seq===previewSequence&&!controller.signal.aborted)courseValidation(error.message);
    return null;
  }).finally(()=>{
    if(previewController===controller)previewController=null;
    if(previewPromise===pending)previewPromise=null;
    updateCourseBusy();
  });
  previewPromise=pending;updateCourseBusy();return pending;
}
function schedulePreview(){
  const issue=courseFormIssue(),course=issue?null:formCourse();
  if(courseSubmitAttempted)courseValidation(issue?.message||'',null,issue?.target);
  else {
    const invalidTime=customTime&&$('course-start').value&&$('course-end').value&&$('course-end').value<=$('course-start').value;
    courseValidation(invalidTime?'结束时间须晚于开始时间，课程不能跨天':'',invalidTime?'time':null);
  }
  // Dates do not depend on a course's name, room, building or time of day.
  // Validate those fields locally; the save API still validates the whole course.
  const key=course?coursePreviewKey(course):'';
  if(key&&key===previewKey)return;
  cancelPreview();previewKey=key;
  if(!course)return;
  if(previewCache.has(key)){acceptPreview(previewCache.get(key));return;}
  previewTimer=setTimeout(()=>{previewTimer=null;void requestCoursePreview(course,key);},120);
  updateCourseBusy();
}

function draftKey(){return editing?`${editing.id}|${editing.scope}|${editing.original_date}`:'new';}
function rememberCourseDraft(){
  if(!courseDirty||!session.user)return;
  courseDrafts.set(draftKey(),{
    fields:[...$('course-form').querySelectorAll('input,select,textarea')].map(el=>({value:el.value,checked:el.checked})),
    chosenBuilding,customTime,customTimeDraft,periodStart,periodEnd,periodAnchor,firstDateChosen,
    editorBase,editing,editorToday,editorSelectedDate,initialSchedule,initialPhase,initiallyStarted,
  });
}
$('course-dialog').addEventListener('cancel',event=>{if(formBusy)event.preventDefault();else rememberCourseDraft();});

function openEditor(c=null,scope='all',event=null){
  editorSequence++;
  const first=c?.start_date||'',r=c?.recurrence||{};
  courseSubmitAttempted=false;courseValidation('');
  firstCourseResult=null;$('first-course-result').hidden=true;
  cancelPreview();previewKey='';previewCache.clear();
  editorBase=c?structuredClone(c):null;editorToday=beijingNow().date;editorSelectedDate=selectedDate;firstDateChosen=!!c;
  editing=c?{id:c.id,version:c.version,scope,original_date:event.original_date}:null;
  $('course-form').reset();$('editor-title').textContent=c?`修改课程（${{one:'仅本次',future:'本次及以后',all:'整个系列'}[scope]}）`:'添加课程';
  $('course-title').value=c?.title||'';$('first-date').value=first;openTimeFields(c);
  $('start-status').value=c?((c.started??first<=editorToday)?'started':'scheduled'):'started';
  initiallyStarted=$('start-status').value==='started';
  $('course-place').value=c?.place||'';$('reference-building').value=c?.reference_building||'';$('course-room').value=c?.room||'';
  chooseBuilding(c?(c.building||'其他地点'):'');
  $('frequency').value=r.freq||'weekly';$('interval').value=r.interval??1;
  $('recurrence-details').open=false;
  for(const cb of $('weekdays').querySelectorAll('input'))cb.checked=(r.weekdays||(c?[weekday(first)]:[])).includes(Number(cb.value));
  $('month-mode').value=r.mode||'';$('month-day').value=r.month_day??'';$('nth').value=r.nth??'';$('month-weekday').value=r.weekday??'';
  $('year-month').value=r.month??(c&&r.freq==='yearly'?Number(first.slice(5,7)):'');$('year-day').value=r.month_day??(c&&r.freq==='yearly'?Number(first.slice(8)):'');
  const phase=c&&r.freq==='weekly'?mod(weeksBetween(weekStart(first),weekStart(editorToday)),r.interval||1):0;
  $('this-week').value=c?(phase?'no':'yes'):'';
  $('repeat-end').value=r.end||'forever';$('until').value=r.until||'';$('repeat-count').value=r.count??'';
  $('recurrence-fields').hidden=scope==='one';
  $('count-title').textContent=scope==='future'?'从本次起次数':'总次数';
  $('course-error').textContent='';$('room-error').textContent='';$('course-room').setAttribute('aria-invalid','false');$('reload-course').hidden=true;
  recurrenceFields();$('next-class-week').value=c?String(phase||1):'';initialPhase=String(phase);initialSchedule=scheduleKey();
  const draft=courseDrafts.get(draftKey());
  courseDirty=!!draft;
  if(draft){
    [...$('course-form').querySelectorAll('input,select,textarea')].forEach((el,i)=>{
      if(draft.fields[i]){el.value=draft.fields[i].value;if(el.type==='checkbox')el.checked=draft.fields[i].checked;}
    });
    ({customTime,customTimeDraft,periodStart,periodEnd,periodAnchor,firstDateChosen,editorBase,editing,
      editorToday,editorSelectedDate,initialSchedule,initialPhase,initiallyStarted}=draft);
    chooseBuilding(draft.chosenBuilding);timeFields();recurrenceFields();
  }
  $('course-dialog').showModal();$('course-dialog').querySelector('.course-form-body').scrollTop=0;schedulePreview();
  const reset=$('reset-draft');
  reset.hidden=!draft||!!editing;
  reset.textContent='重新填写';
  reset.onclick=()=>{
    if(formBusy||editing||!draft)return;
    if(!confirm('清空这份未保存的草稿，重新填写课程？'))return;
    courseDrafts.delete('new');courseDirty=false;
    openEditor();
    $('start-status-label').querySelector('button').focus({preventScroll:true});
  };
  if(draft)announce('已恢复未保存的课程');
}
$('add-course').onclick=()=>{if(!courseImport.open())openEditor();};
onCommittedInput($('course-form'),e=>{
  courseDirty=true;
  if(e.target.tagName==='SELECT'||e.target.type==='checkbox'||e.target.type==='date')return;
  if(e.target.id==='course-room'){$('room-error').textContent='';$('course-room').setAttribute('aria-invalid','false');}
  if(['interval','repeat-count'].includes(e.target.id))recurrenceFields();
  schedulePreview();
});
$('course-room').onblur=()=>{if(validationTarget!==$('course-room')&&$('course-room').required&&!$('course-room').value.trim()){$('room-error').textContent='请填写教室号';$('course-room').setAttribute('aria-invalid','true');}};
$('course-form').onchange=e=>{
  if(e.target.type==='text')return; // Handled by onCommittedInput above.
  courseDirty=true;
  if(e.target.id==='start-status'&&e.target.value==='scheduled'&&!firstDateChosen){
    $('first-date').value='';
  }
  if(e.target.closest('#weekdays')&&e.target.checked)$('month-weekday').value=e.target.value;
  if(e.target.id==='first-date')firstDateChosen=!!e.target.value;
  if(e.target.id==='first-date' && !editing && e.target.value){
    const d=e.target.value;
    for(const cb of $('weekdays').querySelectorAll('input'))cb.checked=Number(cb.value)===weekday(d);
    $('month-day').value=Number(d.slice(8));$('month-weekday').value=weekday(d);$('nth').value=Math.ceil(Number(d.slice(8))/7);
    $('year-month').value=Number(d.slice(5,7));$('year-day').value=Number(d.slice(8));
  }
  if(e.target.closest('#weekdays')||['start-status','this-week','first-date','frequency','month-mode','repeat-end','interval','until','repeat-count'].includes(e.target.id))recurrenceFields();
  schedulePreview();
};
$('course-dialog').addEventListener('close',()=>{if($('course-dialog').open)return;cancelPreview();previewKey='';previewCache.clear();if(calendarRenderPending)requestAnimationFrame(()=>renderCalendar());});
$('course-form').onsubmit=async e=>{
  e.preventDefault();if(formBusy)return;
  courseSubmitAttempted=true;
  const issue=courseFormIssue();
  if(issue){revealCourseIssue(issue);return;}
  const course=formCourse(),draft=JSON.stringify(course),key=coursePreviewKey(course),user=session.user?.username,editor=editorSequence;
  const firstCourse=!editing&&!calendar.courses.length;
  if(key!==previewKey){cancelPreview();previewKey=key;}
  clearTimeout(previewTimer);previewTimer=null;
  formBusy=true;$('save-course').textContent='检查中…';$('course-error').textContent='';updateCourseBusy();
  try {
    const dates=previewCache.get(key)||await requestCoursePreview(course,key);
    if(!$('course-dialog').open||session.user?.username!==user||editor!==editorSequence)return;
    const changed=courseFormIssue();
    if(changed){revealCourseIssue(changed);return;}
    if(JSON.stringify(formCourse())!==draft){revealCourseIssue({message:'填写内容已变更，请再次保存'});return;}
    if(!dates){revealCourseIssue({message:$('course-validation').textContent||'暂时无法检查上课日期，请再次点击保存重试'});return;}
    if(!dates.length){revealCourseIssue({message:'此系列已没有上课日期，请检查重复规则或结束日期',target:'recurrence-details'});return;}
    $('save-course').textContent='保存中…';
    const saved=editing?await api('/api/me/courses/'+editing.id,{...editing,course,count_is_remaining:editing.scope==='future'},'PATCH'):
      await api('/api/me/courses',course);
    if(session.user?.username!==user)return;
    if(editor!==editorSequence||!$('course-dialog').open){await loadCalendar();return;}
    courseDrafts.delete(draftKey());courseDirty=false;
    $('course-dialog').close();$('notice').textContent='';announce(editing?'课程已修改':'课程已保存');
    try {if(firstCourse)await showFirstCourseResult(saved.id,course,dates);else await loadCalendar();}
    catch(error){$('notice').textContent='课程已保存。'+error.message;}
  } catch(error){
    if(session.user?.username!==user)return;
    if(editor!==editorSequence||!$('course-dialog').open){$('notice').textContent='上一门课程：'+error.message;return;}
    $('course-error').textContent=error.message;if(error.status===409)$('reload-course').hidden=false;$('course-error').scrollIntoView({block:'nearest'});
  }
  finally{formBusy=false;$('save-course').textContent='保存课程';updateCourseBusy();}
};

function openEvent(event){
  if(eventBusy)return;
  selectedEvent=structuredClone(event);$('event-title').textContent=title(event);
  $('event-description').textContent=`${event.date} ${event.start_time}–${event.end_time}\n${place(event)}${event.conflict?'\n与其他课程时间冲突':''}`;
  $('scope-label').hidden=event.recurrence.freq==='none';$('edit-scope').value=event.recurrence.freq==='none'?'all':'one';
  $('event-error').textContent='';$('event-remove-confirm').hidden=true;$('cancel-occurrence').hidden=false;
  findNearby('event-near',event,event.date,minute(event.end_time));
  $('event-dialog').showModal();
}
function openStudy(key){
  if(!scheduleSlots.has(key))return;
  activeStudyKey=key;studyMode='system';studyBuildings.clear();studyFloor='';$('study-min-seats').value='';$('study-max-seats').value='';studyChoiceError='';
  renderRecommendations();$('study-dialog').showModal();
}
$('calendar').onclick=e=>{
  const study=e.target.closest('[data-study]');
  if(study){openStudy(study.dataset.study);return;}
  const b=e.target.closest('[data-course]');if(b){const event=calendar.events.find(c=>c.id===b.dataset.course&&c.original_date===b.dataset.original);if(event)openEvent(event);}
};
function editingCourse(event,scope){
  const series=calendar.courses.find(c=>c.id===event.id);
  if(!series)throw Error('课程已被删除，请刷新课表');
  // The original version stays attached to the editing session even if polling sees a newer version.
  if(scope==='all')return {...structuredClone(series),version:event.version};
  const value={...structuredClone(event),recurrence:structuredClone(series.recurrence)};
  if(scope==='one'){value.start_date=event.date;value.recurrence={freq:'none'};}
  else {value.start_date=event.original_date;if(value.recurrence.end==='count')value.recurrence.count=event.remaining_count;}
  return value;
}
$('edit-course').onclick=()=>{try{const scope=$('edit-scope').value,c=editingCourse(selectedEvent,scope);$('event-dialog').close();openEditor(c,scope,selectedEvent);}catch(e){$('event-error').textContent=e.message;}};
let eventBusy=false;
function resetRemoval(){if(eventBusy)return;$('event-remove-confirm').hidden=true;$('cancel-occurrence').hidden=false;}
$('edit-scope').addEventListener('change',resetRemoval);
$('keep-course').onclick=()=>{resetRemoval();$('cancel-occurrence').focus();};
$('cancel-occurrence').onclick=()=>{
  const scope=$('edit-scope').value;
  $('event-remove-message').textContent=scope==='one'?`取消 ${selectedEvent.date} 这一次「${title(selectedEvent)}」？其他日期保留。`
    :scope==='future'?`取消 ${selectedEvent.date} 起的所有「${title(selectedEvent)}」？此前的记录保留。`
    :`取消整个「${title(selectedEvent)}」系列？所有日期的记录都会删除。`;
  $('event-remove-confirm').hidden=false;$('cancel-occurrence').hidden=true;$('keep-course').focus();
};
$('event-dialog').addEventListener('cancel',event=>{if(eventBusy)event.preventDefault();});
$('confirm-remove-course').onclick=async()=>{
  if(eventBusy)return;
  const event=structuredClone(selectedEvent),scope=$('edit-scope').value,owner=session.user?.username;
  let deleted=false;
  eventBusy=true;const button=$('confirm-remove-course');button.textContent='取消中…';
  $('event-dialog').querySelectorAll('button,select').forEach(el=>el.disabled=true);syncPickers();
  try{
    await api('/api/me/courses/'+event.id,{version:event.version,original_date:event.original_date,scope},'DELETE');
    if(owner!==session.user?.username)return;
    $('event-dialog').close();announce(scope==='one'?'已取消本次课程':scope==='future'?'已取消本次及以后的课程':'已取消整个课程系列');
    deleted=true;
  }catch(e){if(owner===session.user?.username)$('event-error').textContent=e.message;}
  finally{eventBusy=false;button.textContent='确认取消';$('event-dialog').querySelectorAll('button,select').forEach(el=>el.disabled=false);syncPickers();}
  if(deleted&&owner===session.user?.username){try{await loadCalendar();}catch(e){$('notice').textContent='课程已取消。'+e.message;}}
};
$('reload-course').onclick=async()=>{
  const editor=editorSequence,owner=session.user?.username;
  const current=()=>editor===editorSequence&&owner===session.user?.username&&$('course-dialog').open;
  try{
    const old={...editing};await loadCalendar();
    if(!current())return;
    const event=calendar.events.find(e=>e.id===old.id&&e.original_date===old.original_date);
    if(!event){$('course-dialog').close();$('notice').textContent='该次课程已调整或取消，请从课表重新选择。';return;}
    const c=editingCourse(event,old.scope);courseDrafts.delete(`${old.id}|${old.scope}|${old.original_date}`);courseDirty=false;$('course-dialog').close();openEditor(c,old.scope,event);
  }catch(e){if(current())$('course-error').textContent=e.message;}
};

async function checkSync(){
  if(checking||document.hidden||authBusy)return;checking=true;
  if(revision===null&&$('auth').hidden)beginCalendarLoading();
  const previousSession=session;
  try{
    const r=await api('/api/auth/session');
    if(authBusy||session!==previousSession)return;
    acceptSession(r);
    await campusStatus(true);
    if(campusBlocked)return;
    const initial=revision===null;
    if(r.user && r.user.revision!==revision)await loadCalendar();
    if(r.user&&!initial){
      const status=publicData?await api('/api/collector/status'):null;
      if(!status||status.fetched_at!==publicData.snapshot?.fetched_at)await loadPublic();
    }
  }catch(e){if(revision===null&&$('auth').hidden)calendarLoading(e);else $('notice').textContent=e.message;}
  finally{checking=false;showRequestedAccount();}
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){updateCurrentTime();checkSync();}});
window.addEventListener('pageshow',()=>{updateCurrentTime();checkSync();});
setInterval(checkSync,30000);
installGuide('personal');
installPickers();changeAuth('login');renderCalendar();tickCurrentTime();
await campusStatus();campusReady=true;
await checkSync();
