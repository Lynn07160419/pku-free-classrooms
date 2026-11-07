import {minute, opening, roomsFor, covers, beijingNow} from './engine.mjs';
import {locations, distanceMeters} from './geo.mjs';

// Beijing class periods remain useful when the public snapshot is temporarily unavailable.
export const schoolPeriods = [
  ['08:00','08:50'],['09:00','09:50'],['10:10','11:00'],['11:10','12:00'],
  ['13:00','13:50'],['14:00','14:50'],['15:10','16:00'],['16:10','17:00'],
  ['17:10','18:00'],['18:40','19:30'],['19:40','20:30'],['20:40','21:30']
].map(([start,end], i) => ({period:i+1,start,end}));

export function addDays(date, days) {
  const d = new Date(date+'T12:00:00+08:00');
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
export const anchor = course => course?.building || course?.reference_building || '';
export const travelMinutes = (distance, sameBuilding=false) => sameBuilding ? 3 : 3 + Math.ceil(distance * 1.4 / 60);

function courseGroups(events) {
  const groups=[];
  for (const e of [...events].sort((a,b)=>a.start_time.localeCompare(b.start_time)||a.end_time.localeCompare(b.end_time))) {
    const start=minute(e.start_time),end=minute(e.end_time),last=groups.at(-1);
    if(last && start<last.end) { last.end=Math.max(last.end,end); last.events.push(e); }
    else groups.push({start,end,events:[e]});
  }
  return groups;
}
const conflicted = group => group.events.length>1 || group.events.some(e=>e.conflict);

// A continuous break stays one interval, including noon and other meal times.
const studySlot=(slot,periods)=>({...slot,
  periods:periods.filter(p=>minute(p.start)>=slot.start&&minute(p.end)<=slot.end).map(p=>p.period)});

export function studyGaps(events,periods=schoolPeriods) {
  const groups=courseGroups(events),gaps=[];
  for(let i=1;i<groups.length;i++) {
    const before=groups[i-1],after=groups[i];
    if(before.end>=after.start)continue;
    gaps.push(studySlot({kind:'between',start:before.end,end:after.start,before:before.events[0],after:after.events[0],
      conflict:conflicted(before)||conflicted(after)},periods));
  }
  return gaps;
}

// Every slot is bounded by building access and adjacent classes. A day with no
// courses asks for one room that stays free for the building's whole open day.
export function studySlots(events,date,config,periods=schoolPeriods) {
  const groups=courseGroups(events),slots=studyGaps(events,periods);
  if(!config?.buildings)return slots;
  const hours=Object.keys(locations).map(b=>opening(config,b,date).hours).filter(Boolean);
  if(!hours.length)return slots;
  const start=Math.min(...hours.map(h=>minute(h.open))),end=Math.max(...hours.map(h=>minute(h.close)));
  if(!groups.length)return [{kind:'all-day',start,end,periods:[],before:null,after:null,conflict:false}];
  const first=groups[0],last=groups.at(-1);
  if(start<first.start)slots.unshift(studySlot({kind:'before',start,end:first.start,before:null,after:first.events[0],conflict:conflicted(first)},periods));
  if(last.end<end)slots.push(studySlot({kind:'after',start:last.end,end,before:last.events[0],after:null,conflict:conflicted(last)},periods));
  return slots;
}

export function savedStudyChoices(choices,date,gap) {
  const key=`${date}|${gap.kind}|${gap.start}|${gap.end}`;
  if(choices[key])return [choices[key]];
  if(gap.kind==='all-day')return [];
  // Read choices saved before noon was merged. These boundaries are only for
  // legacy keys; every returned choice must still pass the full-interval check.
  const points=[gap.start,...[720,780].filter(t=>t>gap.start&&t<gap.end),gap.end];
  const legacyKeys=new Set(points.slice(0,-1).map((start,i)=>{
    const end=points[i+1],kind=start>=720&&end<=780?'lunch':gap.kind;
    return `${date}|${kind}|${start}|${end}`;
  }));
  return Object.entries(choices).reverse().filter(([key])=>legacyKeys.has(key)).map(([,choice])=>choice);
}

export function compareCandidates(a,b,preference='balanced') {
  const score=x=>preference==='next'?[x.nextDistance,x.previousDistance]:preference==='previous'?
    [x.previousDistance,x.nextDistance]:[x.previousDistance+x.nextDistance,Math.max(x.previousDistance,x.nextDistance)];
  const x=score(a),y=score(b);
  // Avoid floating point noise in symmetric routes.
  return Math.round((x[0]-y[0])*1000)/1000 || Math.round((x[1]-y[1])*1000)/1000 ||
    a.building.localeCompare(b.building,'zh-CN') || String(a.room?.room||'').localeCompare(String(b.room?.room||''),'zh-CN',{numeric:true});
}

export function hasCompleteClassroomData(snapshot,date,today=beijingNow().date) {
  const dates=[today,addDays(today,1),addDays(today,2)];
  const queries=snapshot?.queries?.filter(q=>q.date===date)||[];
  return dates.includes(date) && snapshot?.periods?.length===12 && snapshot.periods.every((p,i)=>p.period===i+1) &&
    Object.keys(locations).every(b=>queries.some(q=>q.building===b && q.rows?.length &&
      q.rows.every(row=>snapshot.periods.every(p=>row['c'+p.period]===''||row['c'+p.period]==='占用'))));
}

export function recommend(gap,date,snapshot,config,preference='balanced',today=beijingNow().date,choice=null) {
  const result={full:[],selected:null,message:''};
  if(gap.conflict) return {...result,message:'相邻课程有时间冲突，请先调整课表。'};
  const previous=anchor(gap.before),next=anchor(gap.after);
  if((gap.before&&!locations[previous]) || (gap.after&&!locations[next])) return {...result,message:'请为相邻课程补充教学楼或参照教学楼。'};
  if(!hasCompleteClassroomData(snapshot,date,today)) {
    return {...result,message:'这一天暂无完整教室数据，课程仍可正常查看。'};
  }
  const rooms=roomsFor(snapshot,config||{buildings:{}},date,true);
  for(const building of Object.keys(locations)) {
    const group=rooms.filter(r=>r.building===building);
    const hours=group[0]?.access.hours;
    if(!hours)continue;
    const previousDistance=gap.before?distanceMeters(locations[previous],locations[building]):0;
    const nextDistance=gap.after?distanceMeters(locations[building],locations[next]):0;
    const previousTravel=gap.before?travelMinutes(previousDistance,previous===building):0;
    const nextTravel=gap.after?travelMinutes(nextDistance,next===building):0;
    const start=Math.max(gap.start,minute(hours.open),gap.before?minute(gap.before.end_time)+previousTravel:0);
    const end=Math.min(gap.end,minute(hours.close),gap.after?minute(gap.after.start_time)-nextTravel-5:1440);
    if(start>=end)continue;
    const route={building,start,end,previousDistance,nextDistance,previousTravel,nextTravel};
    for(const room of group.filter(r=>covers(r,start,end))) result.full.push({...route,room});
  }
  result.full.sort((a,b)=>(gap.kind==='all-day'?(b.end-b.start)-(a.end-a.start):0)||compareCandidates(a,b,preference));
  const choices=Array.isArray(choice)?choice:[choice];
  const chosen=choices.map(p=>result.full.find(c=>c.building===p?.building&&String(c.room.room)===p?.room)).find(Boolean);
  result.full=result.full.slice(0,3);
  if(chosen&&!result.full.includes(chosen))result.full=[...result.full.slice(0,2),chosen];
  result.selected=chosen||result.full[0]||null;
  if(!result.full.length)result.message='暂无连续空闲教室';
  return result;
}
