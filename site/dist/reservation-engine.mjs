const minutes=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
export const reservationLabels={F:'可预约',R:'已预约',U:'不可预约'};

// Keep the individual booking periods for the day view, even on an all-free day.
export function reservationPeriods(slots,states){
  if(typeof states!=='string'||states.length!==slots.length||!/^[FRU]+$/.test(states))return [];
  return slots.map(({start,end},i)=>({start,end,state:states[i]}));
}

// PKU Space splits a continuous day into periods. A break belongs to a
// span only when the two neighbouring periods have the same known state.
export function reservationSpans(slots,states){
  const spans=[];
  for(const period of reservationPeriods(slots,states)){
    const last=spans.at(-1);
    if(last?.state===period.state)last.end=period.end;
    else spans.push(period);
  }
  return spans;
}

export function reservationRooms(capture,date){
  if(!capture)return [];
  const slots=capture.slots.map(slot=>({start:minutes(slot.start),end:minutes(slot.end)}));
  return capture.rooms.map(row=>{
    const day=row.days.find(day=>day.date===date);
    const spans=reservationSpans(slots,day?.states);
    return {...row,id:`${row.building}-${row.room}`,requiresReservation:true,
      reservation:{...row,date,slots,spans,known:spans.length>0,fetchedAt:capture.fetched_at,rules:capture.rules},
      access:{kind:'reservation',hours:{open:capture.slots[0].start,close:capture.slots.at(-1).end}},
      // Walk-in recommendations and transfer plans must never use these slots.
      windows:[],bookingWindows:spans.filter(s=>s.state==='F').map(s=>[s.start,s.end])};
  });
}

export function reservationStatus(room,time){
  const {spans,known}=room.reservation;
  const next=room.bookingWindows.find(([,end])=>end>time)??null;
  if(!known)return {kind:'unknown',label:'预约数据待更新',next:null};
  const slot=spans.find(s=>s.start<=time&&time<s.end);
  if(!slot)return {kind:'unavailable',label:'不在预约时段',next};
  return {kind:{F:'bookable',R:'reserved',U:'unavailable'}[slot.state]??'unknown',
    label:reservationLabels[slot.state]??'预约数据待更新',until:slot.end,next};
}

export function reservationMatches(room,start,end=null){
  return room.bookingWindows.some(([a,b])=>a<=start&&b>start&&(end===null||b>=end));
}

export function reservationSummary(room,start,end,clock){
  const status=reservationStatus(room,start);
  if(status.kind==='bookable'&&end!==null&&end>status.until){
    return {...status,kind:'unavailable',label:'不能覆盖全程',sub:`仅可预约至 ${clock(status.until)}`};
  }
  let sub=status.label;
  if(status.kind==='bookable')sub=`可预约至 ${clock(status.until)}，至少 ${room.minimum_people} 人起约`;
  else if(status.next)sub=`下一可约 ${clock(status.next[0])}–${clock(status.next[1])}`;
  else if(status.kind!=='unknown')sub='当天暂无后续可预约时段';
  return {...status,sub};
}
