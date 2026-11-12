import {minute, opening, roomsFor, covers, beijingNow} from './engine.mjs';
import {locations, distanceMeters} from './geo.mjs';
import {courseLocations} from './course-locations.mjs';
import {floorInfo} from './floors.mjs';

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
const sameClassroom=(course,room)=>course?.building===room.building&&String(course.room||'').trim().toUpperCase()===String(room.room).trim().toUpperCase();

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
const shortBreakMinutes=20;

// A continuous break stays one interval, including noon and other meal times.
const studySlot=(slot,periods)=>({...slot,
  periods:periods.filter(p=>minute(p.start)>=slot.start&&minute(p.end)<=slot.end).map(p=>p.period)});

export function studyGaps(events,periods=schoolPeriods) {
  const groups=courseGroups(events),gaps=[];
  for(let i=1;i<groups.length;i++) {
    const before=groups[i-1],after=groups[i];
    if(after.start-before.end<=shortBreakMinutes)continue;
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
  if(!groups.length)return end-start>shortBreakMinutes?[{kind:'all-day',start,end,periods:[],before:null,after:null,conflict:false}]:[];
  const first=groups[0],last=groups.at(-1);
  if(first.start-start>shortBreakMinutes)slots.unshift(studySlot({kind:'before',start,end:first.start,before:null,after:first.events[0],conflict:conflicted(first)},periods));
  if(end-last.end>shortBreakMinutes)slots.push(studySlot({kind:'after',start:last.end,end,before:last.events[0],after:null,conflict:conflicted(last)},periods));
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
  const fallback=[0,0,Infinity];
  const score=x=>preference==='next'?[x.nextDistance,...(x.nextFloorRank||fallback),x.previousDistance]:preference==='previous'?
    [x.previousDistance,...(x.previousFloorRank||fallback),x.nextDistance]:
    [x.previousDistance+x.nextDistance,Math.max(x.previousDistance,x.nextDistance),...(x.balancedFloorRank||[0,0,0,Infinity])];
  const x=score(a),y=score(b);
  // Avoid floating point noise in symmetric routes.
  for(let i=0;i<x.length;i++) {
    if(x[i]===y[i])continue;
    const difference=Math.round((x[i]-y[i])*1000)/1000;
    if(difference)return difference;
  }
  return a.building.localeCompare(b.building,'zh-CN') || String(a.room?.room||'').localeCompare(String(b.room?.room||''),'zh-CN',{numeric:true});
}

function candidateFloors(room,gap,config) {
  const floor=floorInfo(room,config).key;
  const number=key=>/^-?\d+$/.test(key)?Number(key):null;
  const level=number(floor);
  const rank=course=>{
    // A reference building is a distance anchor, not the course's actual floor.
    if(!course?.building||course.building!==room.building)return [3,0,level??Infinity];
    const target=floorInfo(course,config).key,targetLevel=number(target);
    if(floor!=='unknown'&&floor===target)return [0,0,level??Infinity];
    if(level!==null&&targetLevel!==null)return [1,Math.abs(level-targetLevel),level];
    return [2,0,level??Infinity];
  };
  const previousFloorRank=rank(gap.before),nextFloorRank=rank(gap.after);
  const ranks=[previousFloorRank,nextFloorRank],distances=ranks.filter(r=>r[0]<2).map(r=>r[1]);
  return {previousFloorRank,nextFloorRank,balancedFloorRank:[ranks.filter(r=>r[0]===2).length,
    distances.reduce((sum,d)=>sum+d,0),Math.max(0,...distances),level??Infinity]};
}

export function hasCompleteClassroomData(snapshot,date,today=beijingNow().date) {
  const dates=[today,addDays(today,1),addDays(today,2)];
  const queries=snapshot?.queries?.filter(q=>q.date===date)||[];
  return dates.includes(date) && snapshot?.periods?.length===12 && snapshot.periods.every((p,i)=>p.period===i+1) &&
    Object.keys(locations).every(b=>queries.some(q=>q.building===b && q.rows?.length &&
      q.rows.every(row=>snapshot.periods.every(p=>row['c'+p.period]===''||row['c'+p.period]==='占用'))));
}

export function roomCapacity(room) {
  const raw=room?.cap;
  if(!['string','number'].includes(typeof raw)||String(raw).trim()==='')return null;
  const value=Number(raw);
  return Number.isSafeInteger(value)&&value>0?value:null;
}

export function capacityRange(minSeats='',maxSeats='') {
  const present=value=>value!=null&&String(value).trim()!=='';
  const min=roomCapacity({cap:minSeats}),max=roomCapacity({cap:maxSeats});
  let error='';
  if((present(minSeats)&&min===null)||(present(maxSeats)&&max===null))error='座位数请填写正整数';
  else if(min!==null&&max!==null&&min>max)error='最多座位数不能少于最少座位数';
  return {min,max,error};
}

export function prepareStudyDay(date,snapshot,config,today=beijingNow().date) {
  const complete=hasCompleteClassroomData(snapshot,date,today);
  return {complete,config,rooms:complete?roomsFor(snapshot,config||{buildings:{}},date,true):[]};
}

export function recommend(gap,date,snapshot,config,preference='balanced',today=beijingNow().date,choice=null,filter=null) {
  return recommendForDay(gap,prepareStudyDay(date,snapshot,config,today),preference,choice,filter);
}

export function recommendForDay(gap,day,preference='balanced',choice=null,filter=null) {
  const result={full:[],selected:null,message:''};
  const seats=capacityRange(filter?.minSeats,filter?.maxSeats);
  if(seats.error)return {...result,reason:'capacity',message:seats.error};
  if(gap.end-gap.start<=shortBreakMinutes)return {...result,message:'暂无连续空闲教室'};
  if(gap.conflict) return {...result,message:'相邻课程有时间冲突，请先调整课表。'};
  const previous=anchor(gap.before),next=anchor(gap.after);
  if((gap.before&&!courseLocations[previous]) || (gap.after&&!courseLocations[next])) return {...result,message:'请为相邻课程补充上课地点或参照教学楼。'};
  if(!day.complete) {
    return {...result,message:'这一天暂无完整教室数据。'};
  }
  // Filter the full inventory before ranking and limiting to three choices.
  // Travel checks use the same location and capacity constraints as the results.
  const {config}=day,limited=seats.min!==null||seats.max!==null;
  const buildings=filter&&new Set(filter.buildings??(filter.building?[filter.building]:[]));
  const rooms=filter?day.rooms.filter(room=>{
    const capacity=limited?roomCapacity(room):null;
    return (!buildings.size||buildings.has(room.building))&&(!filter.floor||floorInfo(room,config||{}).key===filter.floor)&&
      (!limited||(capacity!==null&&(seats.min===null||capacity>=seats.min)&&(seats.max===null||capacity<=seats.max)));
  }):day.rooms;
  for(const building of Object.keys(locations)) {
    const group=rooms.filter(r=>r.building===building);
    const hours=group[0]?.access.hours;
    if(!hours)continue;
    const previousDistance=gap.before?distanceMeters(courseLocations[previous],locations[building]):0;
    const nextDistance=gap.after?distanceMeters(locations[building],courseLocations[next]):0;
    for(const room of group) {
      const previousRoom=sameClassroom(gap.before,room),nextRoom=sameClassroom(gap.after,room);
      const previousTravel=gap.before&&!previousRoom?travelMinutes(previousDistance,previous===building):0;
      const nextTravel=gap.after&&!nextRoom?travelMinutes(nextDistance,next===building):0;
      const start=Math.max(gap.start,minute(hours.open),gap.before?minute(gap.before.end_time)+previousTravel:0);
      const end=Math.min(gap.end,minute(hours.close),gap.after?minute(gap.after.start_time)-nextTravel-(nextRoom?0:5):1440);
      if(start>=end||!covers(room,start,end))continue;
      result.full.push({building,start,end,previousDistance,nextDistance,previousTravel,nextTravel,previousRoom,nextRoom,room,...candidateFloors(room,gap,config)});
    }
  }
  const effectivePreference=gap.before&&gap.after?preference:gap.after?'next':'previous';
  const familiarRank=c=>effectivePreference==='next'?(c.nextRoom?0:c.previousRoom?1:2):
    effectivePreference==='previous'?(c.previousRoom?0:c.nextRoom?1:2):(c.previousRoom||c.nextRoom?0:1);
  result.full.sort((a,b)=>familiarRank(a)-familiarRank(b)||
    (gap.kind==='all-day'?(b.end-b.start)-(a.end-a.start):0)||compareCandidates(a,b,effectivePreference));
  const choices=Array.isArray(choice)?choice:[choice];
  const chosen=choices.map(p=>result.full.find(c=>c.building===p?.building&&String(c.room.room)===p?.room)).find(Boolean);
  result.full=result.full.slice(0,3);
  if(chosen&&!result.full.includes(chosen))result.full=[...result.full.slice(0,2),chosen];
  result.selected=chosen||result.full[0]||null;
  if(!result.full.length) {
    const freeWithoutTravel=rooms.some(room=>{
      if(!room.access.hours)return false;
      const start=Math.max(gap.start,minute(room.access.hours.open)),end=Math.min(gap.end,minute(room.access.hours.close));
      return end>start&&covers(room,start,end);
    });
    result.reason=freeWithoutTravel?'travel':'occupied';
    result.message=freeWithoutTravel?'课间时间不足以往返教室':'暂无连续空闲教室';
  }
  return result;
}
