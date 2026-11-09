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
  return {from:ticks[0],to:ticks.at(-1),ticks};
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

// Keep every label, staggering close boundaries instead of dropping timestamps.
// Widths come from the rendered text so this also handles text zoom on phones.
export function timelineLabelRows(scale, width, widths, gap=6) {
  const rowEnds=[];
  return scale.ticks.map((time,i)=>{
    const x=(time-scale.from)/(scale.to-scale.from)*width;
    const left=Math.max(0,Math.min(x-widths[i]/2,width-widths[i]));
    let row=rowEnds.findIndex(end=>end+gap<=left);
    if(row<0)row=rowEnds.length;
    rowEnds[row]=left+widths[i];
    return {time,x,left,row,width:widths[i]};
  });
}
