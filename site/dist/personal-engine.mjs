import {minute, roomsFor, covers, planTransfers, beijingNow} from './engine.mjs';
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
export const anchor = course => course.building || course.reference_building || '';
export const travelMinutes = (distance, sameBuilding=false) => sameBuilding ? 3 : 3 + Math.ceil(distance * 1.4 / 60);

export function studyGaps(events, periods=schoolPeriods) {
  const groups=[];
  for (const e of [...events].sort((a,b)=>a.start_time.localeCompare(b.start_time)||a.end_time.localeCompare(b.end_time))) {
    const start=minute(e.start_time),end=minute(e.end_time),last=groups.at(-1);
    if(last && start<last.end) { last.end=Math.max(last.end,end); last.events.push(e); }
    else groups.push({start,end,events:[e]});
  }
  const gaps=[];
  for(let i=1;i<groups.length;i++) {
    const before=groups[i-1],after=groups[i];
    const free=periods.filter(p=>minute(p.start)>=before.end && minute(p.end)<=after.start);
    let gap=null;
    for(const p of free) {
      const start=minute(p.start),end=minute(p.end);
      if(gap && p.period===gap.periods.at(-1)+1 && start-gap.end<=20) {
        gap.end=end;gap.periods.push(p.period);
      } else {
        gap={start,end,periods:[p.period],before:before.events[0],after:after.events[0],
          conflict:before.events.length>1||after.events.length>1||before.events.some(e=>e.conflict)||after.events.some(e=>e.conflict)};
        gaps.push(gap);
      }
    }
  }
  return gaps;
}

export function compareCandidates(a,b,preference='balanced') {
  const score=x=>preference==='next'?[x.nextDistance,x.previousDistance]:preference==='previous'?
    [x.previousDistance,x.nextDistance]:[x.previousDistance+x.nextDistance,Math.max(x.previousDistance,x.nextDistance)];
  const x=score(a),y=score(b);
  // Avoid floating point noise in symmetric routes.
  return Math.round((x[0]-y[0])*1000)/1000 || Math.round((x[1]-y[1])*1000)/1000 ||
    a.building.localeCompare(b.building,'zh-CN') || String(a.room?.room||'').localeCompare(String(b.room?.room||''),'zh-CN',{numeric:true});
}

export function recommend(gap,date,snapshot,config,preference='balanced',today=beijingNow().date) {
  const result={full:[],transfers:[],message:''};
  if(gap.conflict) return {...result,message:'前后课程有时间冲突，请先调整课表。'};
  const previous=anchor(gap.before),next=anchor(gap.after);
  if(!locations[previous] || !locations[next]) return {...result,message:'请为前后课程补充教学楼或参照教学楼。'};
  const dates=[today,addDays(today,1),addDays(today,2)];
  const queries=snapshot?.queries?.filter(q=>q.date===date)||[];
  if(!dates.includes(date) || Object.keys(locations).some(b=>!queries.some(q=>q.building===b && q.rows?.length))) {
    return {...result,message:'这一天暂无完整教室数据，课程仍可正常查看。'};
  }
  const rooms=roomsFor(snapshot,config,date,true),eligible=[];
  for(const building of Object.keys(locations)) {
    const previousDistance=distanceMeters(locations[previous],locations[building]);
    const nextDistance=distanceMeters(locations[building],locations[next]);
    const previousTravel=travelMinutes(previousDistance,previous===building);
    const nextTravel=travelMinutes(nextDistance,next===building);
    if(minute(gap.before.end_time)+previousTravel>gap.start || gap.end+nextTravel+5>minute(gap.after.start_time)) continue;
    const route={building,previousDistance,nextDistance,previousTravel,nextTravel};
    const group=rooms.filter(r=>r.building===building);
    for(const room of group.filter(r=>covers(r,gap.start,gap.end))) result.full.push({...route,room});
    // Evaluate every building before distance ranking; the legacy solver limits its own results.
    for(const plan of planTransfers(group,gap.start,gap.end,5)) result.transfers.push({...route,...plan});
    eligible.push(building);
  }
  result.full.sort((a,b)=>compareCandidates(a,b,preference));
  result.transfers.sort((a,b)=>compareCandidates(a,b,preference)||a.changes-b.changes);
  result.full=result.full.slice(0,3);result.transfers=result.transfers.slice(0,3);
  if(!result.full.length&&!result.transfers.length) result.message=eligible.length?
    '没有能覆盖整段自习时间且来得及往返的教室。':'这段时间不足以往返教学楼并提前 5 分钟到课。';
  return result;
}
