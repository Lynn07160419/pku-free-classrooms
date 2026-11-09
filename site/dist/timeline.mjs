import {minute, currentStatus} from './engine.mjs';

// One scale for every visible room, including class and building boundaries.
export function timelineScale(periods, rooms) {
  const points=new Set(periods.flatMap(p=>[minute(p.start),minute(p.end)]));
  for(const room of rooms) {
    if(room.access.hours) {
      points.add(minute(room.access.hours.open));
      points.add(minute(room.access.hours.close));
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
    if(last?.kind===kind)last.end=end;
    else segments.push({start,end,kind});
  }
  return segments;
}

// Short class breaks get enough space for a horizontal timestamp. Every room
// uses the same rows; longer intervals retain proportionate extra height.
export function timelineVerticalLayout(scale,textScale=1) {
  let y=0;
  const labels=scale.ticks.map((time,i)=>{
    if(i)y+=Math.max(16,(time-scale.ticks[i-1])*.4)*textScale;
    return {time,y};
  });
  return {height:y,labels};
}

export function timelineOffset(layout,time) {
  const {labels}=layout;
  if(!labels.length)return 0;
  if(time<=labels[0].time)return 0;
  for(let i=1;i<labels.length;i++)if(time<=labels[i].time){
    const before=labels[i-1],after=labels[i];
    return before.y+(time-before.time)/(after.time-before.time)*(after.y-before.y);
  }
  return layout.height;
}
