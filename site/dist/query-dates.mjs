// The portal and PKU Space publish different date ranges.
export function queryCoverage(snapshot,date){
  return {
    walkin:!!snapshot?.queries?.some(query=>query.date===date),
    reservation:!!snapshot?.reservations?.rooms?.some(room=>room.days.some(day=>day.date===date)),
  };
}

export function hasQueryDate(snapshot,date,kind='all'){
  const coverage=queryCoverage(snapshot,date);
  return kind==='all'?coverage.walkin||coverage.reservation:!!coverage[kind];
}

// Show actual exam times, not the additional setup and exit buffers used in search.
export function examSlots(snapshot,date,matchesRoom){
  const slots=new Map();
  for(const [field,entries] of [['rooms',snapshot.exams?.events],['pending',snapshot.exams?.warnings]]){
    for(const [day,start,end,value] of entries??[]){
      if(day!==date||matchesRoom&&(field==='pending'||!matchesRoom(value)))continue;
      const time=start+'–'+end;
      if(!slots.has(time))slots.set(time,{time,rooms:[],pending:[]});
      slots.get(time)[field].push(value);
    }
  }
  return [...slots.values()].sort((a,b)=>a.time.localeCompare(b.time));
}

export function queryDates(snapshot,kind,today,selected=today){
  const ordinary=snapshot?.queries?.map(query=>query.date)||[];
  const booked=snapshot?.reservations?.rooms?.flatMap(room=>room.days.map(day=>day.date))||[];
  const exams=new Set([...(snapshot?.exams?.events??[]),...(snapshot?.exams?.warnings??[])].map(row=>row[0]));
  const source=kind==='walkin'?[...ordinary,...booked.filter(day=>exams.has(day))]:kind==='reservation'?booked:[...ordinary,...booked];
  const dates=new Set(source.filter(date=>date>=today));
  dates.add(today);
  if(selected)dates.add(selected); // Changing type never silently changes the chosen day.
  const relative=['今天','明天','后天'];
  return [...dates].sort().map(date=>{
    const coverage=queryCoverage(snapshot,date),available=hasQueryDate(snapshot,date,kind);
    const difference=Math.round((Date.parse(date)-Date.parse(today))/86400000);
    const day=date.slice(5).replace('-','/');
    const weekday='日一二三四五六'[new Date(date+'T00:00:00Z').getUTCDay()];
    const label=`${relative[difference]||'周'+weekday} ${day}`;
    let suffix=available?'':' · 暂无数据';
    if(coverage.reservation&&!coverage.walkin){
      if(kind==='all')suffix=exams.has(date)?' · 预约和考试':' · 预约教室';
      if(kind==='walkin'&&exams.has(date))suffix=' · 仅考试';
    }
    return {date,label:label+suffix,shortLabel:label,available,coverage};
  });
}
