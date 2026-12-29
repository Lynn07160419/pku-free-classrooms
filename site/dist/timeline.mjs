import {minute, currentStatus} from './engine.mjs';

// One scale for every visible room, including class and building boundaries.
export function timelineScale(periods, rooms) {
  const points=new Set(periods.flatMap(p=>[minute(p.start),minute(p.end)]));
  for(const room of rooms) {
    if(room.access.hours) {
      points.add(minute(room.access.hours.open));
      points.add(minute(room.access.hours.close));
    }
    for(const slot of room.reservation?.slots||[]) {points.add(slot.start);points.add(slot.end);}
    if(room.exams&&room.access.hours){
      const lo=minute(room.access.hours.open),hi=minute(room.access.hours.close);
      for(const {from,start,end,to} of room.exams)
        for(const t of [from,start,end,to])if(lo<t&&t<hi)points.add(t);
    }
    for(const window of room.windows)for(const time of window)points.add(time);
  }
  const ticks=[...points].sort((a,b)=>a-b);
  const labeledPeriods=new Set([1,3,5,7,10]);
  const anchors=new Set([ticks[0],ticks.at(-1),...periods.filter(p=>labeledPeriods.has(Number(p.period))).map(p=>minute(p.start))]);
  const labelTimes=ticks.filter(time=>anchors.has(time));
  return {from:ticks[0],to:ticks.at(-1),ticks,labelTimes,starts:periods.map(p=>minute(p.start)),ends:periods.map(p=>minute(p.end))};
}

export function timelineSegments(room, periods, scale) {
  const segments=[];
  for(let i=0;i<scale.ticks.length-1;i++) {
    const start=scale.ticks[i],end=scale.ticks[i+1];
    const status=currentStatus(room,periods,start);
    const occupied=periods.some(p=>room['c'+p.period]==='占用'&&minute(p.start)<=start&&minute(p.end)>start);
    const kind=status.kind==='unknown'&&occupied?'occupied':status.kind;
    const last=segments.at(-1);
    if(last?.kind===kind&&last.exam===status.exam)last.end=end;
    else segments.push(status.exam?{start,end,kind,exam:status.exam}:{start,end,kind});
  }
  return segments;
}

// On phones only persistent labels need reserved space. Minor class boundaries
// retain their time positions without giving every short break a full label slot.
export function timelineHorizontalLayout(scale,textScale=1,minimumWidth=0,compact=false) {
  let x=0;
  const anchors=compact?scale.ticks.filter((time,i)=>!i||i===scale.ticks.length-1||scale.labelTimes.includes(time)):scale.ticks;
  const positions=anchors.map((time,i)=>{
    if(i)x+=Math.max(48,(time-anchors[i-1])*(compact ? .6 : .8))*textScale;
    return {time,x};
  });
  const labels=compact?scale.ticks.map(time=>({time,x:timelineOffset({labels:positions,width:x},time)})):positions;
  const width=Math.max(x,minimumWidth),stretch=x?width/x:1;
  return {width,labels:labels.map(label=>({...label,x:label.x*stretch}))};
}

export function timelineOffset(layout,time) {
  const {labels}=layout;
  if(!labels.length)return 0;
  if(time<=labels[0].time)return 0;
  for(let i=1;i<labels.length;i++)if(time<=labels[i].time){
    const before=labels[i-1],after=labels[i];
    return before.x+(time-before.time)/(after.time-before.time)*(after.x-before.x);
  }
  return layout.width;
}
