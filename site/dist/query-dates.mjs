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

export function queryDates(snapshot,kind,today,selected=today){
  const ordinary=snapshot?.queries?.map(query=>query.date)||[];
  const booked=snapshot?.reservations?.rooms?.flatMap(room=>room.days.map(day=>day.date))||[];
  const source=kind==='walkin'?ordinary:kind==='reservation'?booked:[...ordinary,...booked];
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
    const suffix=!available?' · 暂无数据':kind==='all'&&!coverage.walkin?' · 预约教室':'';
    return {date,label:label+suffix,available,coverage};
  });
}
