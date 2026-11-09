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
  return {from:ticks[0],to:ticks.at(-1),ticks,starts:periods.map(p=>minute(p.start)),ends:periods.map(p=>minute(p.end))};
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

// Vertical labels share one baseline. Keep the time scale proportional and
// widen it only when nearby boundaries would otherwise overlap.
export function timelineLabelLayout(scale, availableWidth, widths, gap=1) {
  const gutter=Math.ceil(Math.max(...widths)/2)+1;
  let width=Math.max(1,availableWidth-2*gutter);
  for(let i=1;i<scale.ticks.length;i++) {
    const separation=(widths[i-1]+widths[i])/2+gap;
    width=Math.max(width,Math.ceil(separation*(scale.to-scale.from)/(scale.ticks[i]-scale.ticks[i-1])));
  }
  const labels=scale.ticks.map((time,i)=>{
    const x=(time-scale.from)/(scale.to-scale.from)*width;
    return {time,x,left:x-widths[i]/2,width:widths[i]};
  });
  return {width,gutter,labels};
}
