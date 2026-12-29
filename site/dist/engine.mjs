import {reservationRooms,reservationStatus} from './reservation-engine.mjs';
export const minute=s=>{if(!/^\d{2}:\d{2}$/.test(s))throw Error('请输入有效时间');const [h,m]=s.split(':').map(Number);if(h>24||m>59||(h===24&&m!==0))throw Error('请输入有效时间');return h*60+m;};
export const clock=n=>`${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;
export function beijingNow(){const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));return {date:`${p.year}-${p.month}-${p.day}`,time:`${p.hour}:${p.minute}`};}
export function opening(config,building,date){const rules=(config.overrides||[]).filter(r=>r.buildings.includes(building)&&r.start_date<=date&&r.end_date>=date);if(rules.length>1)throw Error(`${building}开放规则冲突，请核实配置`);if(rules.length)return {kind:'override',hours:rules[0].hours,source:rules[0].source};return {kind:config.buildings[building]?'baseline':'unknown',hours:config.buildings[building]||null,source:config.buildings[building]?.source||config.source};}
export function merge(intervals){const result=[];for(const [a,b] of intervals.filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0])){const last=result.at(-1);if(last&&a<=last[1])last[1]=Math.max(b,last[1]);else result.push([a,b]);}return result;}
export function freeWindows(row,periods,access,estimate){if(!access.hours)return [];const open=minute(access.hours.open),close=minute(access.hours.close);if(close<=open)throw Error('开放时间配置无效');if(!estimate)return merge(periods.filter(p=>row[`c${p.period}`]==='').map(p=>[Math.max(open,minute(p.start)),Math.min(close,minute(p.end))]));const blocked=periods.filter(p=>row[`c${p.period}`]!=='').map(p=>[minute(p.start),minute(p.end)]);for(let i=1;i<periods.length;i++){const prev=periods[i-1],p=periods[i];if(row[`c${prev.period}`]==='占用'&&row[`c${p.period}`]==='占用'&&minute(p.start)-minute(prev.end)<=20)blocked.push([minute(prev.end),minute(p.start)]);}const free=[];let cursor=open;for(const [a,b] of merge(blocked)){if(b<=open||a>=close)continue;if(a>cursor)free.push([cursor,Math.min(a,close)]);cursor=Math.max(cursor,b);}if(cursor<close)free.push([cursor,close]);return free;}
// Keep actual exam times separate from the extra setup/exit time used by the finder.
export const examLead=30,examTail=10;
function examsOn(snapshot,date){
  const byRoom=new Map();
  for(const [day,begin,finish,key] of snapshot.exams?.events??[]){
    if(day!==date)continue;
    const start=minute(begin),end=minute(finish);
    if(!byRoom.has(key))byRoom.set(key,[]);
    byRoom.get(key).push({start,end,from:start-examLead,to:end+examTail});
  }
  return byRoom;
}

function withoutExams(windows,exams){
  // Subtract only. A break, closure or unknown period never becomes available.
  const blocks=merge(exams.map(e=>[e.from,e.to]));
  const result=[];
  for(const [begin,end] of windows){
    let cursor=begin;
    for(const [a,b] of blocks){
      if(a>=end)break;
      if(a>cursor)result.push([cursor,a]);
      cursor=Math.max(cursor,b);
      if(cursor>=end)break;
    }
    if(cursor<end)result.push([cursor,end]);
  }
  return result;
}

export function roomsFor(snapshot,config,date,estimate){
  const reserved=reservationRooms(snapshot.reservations,date),ids=new Set(reserved.map(r=>r.id));
  const schedule=examsOn(snapshot,date);
  const ordinary=snapshot.queries.filter(q=>q.date===date).flatMap(q=>{
    const access=opening(config,q.building,date);
    return q.rows.map(row=>{
      const windows=freeWindows(row,snapshot.periods,access,estimate);
      const exams=schedule.get(q.building+row.room);
      const room={...row,building:q.building,id:q.building+'-'+row.room,
        floor:config.room_floors?.[q.building]?.[row.room]??null,access,windows};
      if(exams){
        room.exams=exams;
        room.windows=withoutExams(windows,exams);
      }
      return room;
    });
  });
  return [...ordinary.filter(r=>!ids.has(r.id)),...reserved];
}

export function examReason(room,start,end=null){
  const hits=e=>start<e.to&&(end??start+1)>e.from;
  if(!room.exams?.some(hits))return '';
  if(room.exams.some(e=>start<e.end&&(end??start+1)>e.start))return '考试占用';
  return room.exams.some(e=>hits(e)&&start<e.start)?'考前预留':'考后预留';
}

export function examWarning(snapshot,{date,start,end}){
  const hits=(snapshot.exams?.warnings??[]).filter(([day,a,b])=>day===date&&
    start<minute(b)+examTail&&(end??start+1)>minute(a)-examLead);
  if(!hits.length)return '';
  const slots=hits.map(([,a,b])=>a+'–'+b).join('、');
  return slots+' 有'+hits[0][3]+'考试，部分考场尚未确认，请留意教室门口的通知。';
}

export function currentStatus(room,periods,time){
  if(room.requiresReservation)return reservationStatus(room,time);
  const {kind,hours}=room.access;
  const next=room.windows.find(([,end])=>end>time);
  if(kind==='unknown')return {kind:'unknown',label:'开放时间待核实',next:null};
  if(!hours||time<minute(hours.open)||time>=minute(hours.close)){
    return {kind:'closed',label:hours&&time<minute(hours.open)?hours.open+' 开楼':'已闭楼',next};
  }
  if(next&&next[0]<=time)return {kind:'free',label:'可自习',until:next[1],next};
  const exam=examReason(room,time);
  if(exam)return {kind:'occupied',label:exam,exam,next};
  const occupied=periods.some(p=>room['c'+p.period]==='占用'&&minute(p.start)<=time&&time<minute(p.end));
  const bridge=periods.some((p,i)=>i>0&&room['c'+p.period]==='占用'&&room['c'+periods[i-1].period]==='占用'&&
    minute(p.start)-minute(periods[i-1].end)<=20&&minute(periods[i-1].end)<=time&&time<minute(p.start));
  return {kind:occupied||bridge?'occupied':'unknown',label:occupied?'当前占用':bridge?'连续课程课间':'占用情况未确认',next};
}
export const covers=(room,start,end)=>room.windows.some(([a,b])=>a<=start&&b>=end);
function solveGroup(rooms,start,end,buffer){const nodes=rooms.flatMap(room=>room.windows.filter(([a,b])=>b>start&&a<end).map(([a,b])=>({room,a,b})));let frontier=nodes.flatMap((n,i)=>n.a<=start&&n.b>start?[{i,arrival:start,path:[i]}]:[]);const seen=new Map(frontier.map(s=>[s.i,s.arrival]));while(frontier.length){const done=frontier.find(s=>nodes[s.i].b>=end);if(done){const sessions=done.path.map(i=>({room:nodes[i].room,start:nodes[i].a,end:nodes[i].b}));sessions.at(-1).end=end;for(let i=sessions.length-1;i>0;i--){const prev=sessions[i-1],current=sessions[i];current.start=Math.max(current.start,Math.min(prev.end+buffer,current.end-1));prev.end=current.start-buffer;}sessions[0].start=start;return sessions;}const next=[];for(const s of frontier){const n=nodes[s.i];for(let i=0;i<nodes.length;i++){const dest=nodes[i];if(dest.room.id===n.room.id||dest.b<=n.b)continue;const arrival=Math.max(s.arrival+1+buffer,dest.a);if(arrival-buffer>n.b||arrival>=dest.b||arrival>=end)continue;if(seen.has(i)&&seen.get(i)<=arrival)continue;seen.set(i,arrival);next.push({i,arrival,path:[...s.path,i]});}}frontier=next;}return null;}
export function planTransfers(rooms,start,end,buffer=5){if(end<=start||buffer<0)throw Error('无效查询区间');const groups=new Map();for(const room of rooms){if(room.requiresReservation||!room.windows.length||covers(room,start,end))continue;const keys=[`building:${room.building}`];if(room.floor!==null)keys.unshift(`floor:${room.building}:${room.floor}`);for(const key of keys){if(!groups.has(key))groups.set(key,[]);groups.get(key).push(room);}}const plans=[];for(const [key,group] of groups){const sessions=solveGroup(group,start,end,buffer);if(sessions)plans.push({building:group[0].building,sameFloor:key.startsWith('floor:'),sessions,changes:sessions.length-1,walkingMinutes:(sessions.length-1)*buffer});}plans.sort((a,b)=>Number(b.sameFloor)-Number(a.sameFloor)||a.changes-b.changes);const unique=[];for(const p of plans)if(!unique.some(x=>x.building===p.building))unique.push(p);return unique.slice(0,3);}
