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

// Class starts and ends stay on two consistent rows. On narrow screens the
// shared axis widens instead of creating a staircase of tiny, crowded labels.
export function timelineLabelRows(scale, availableWidth, widths, gap=8) {
  const startTimes=new Set(scale.starts),endTimes=new Set(scale.ends);
  const gutter=Math.ceil(Math.max(...widths)/2)+1;
  function place(width) {
    const labels=scale.ticks.map((time,i)=>{
      const x=(time-scale.from)/(scale.to-scale.from)*width;
      return {time,x,left:x-widths[i]/2,width:widths[i],
        row:startTimes.has(time)?0:endTimes.has(time)?1:null};
    });
    const occupied=[[],[]];
    const fits=(label,row)=>occupied[row].every(other=>label.left>=other.left+other.width+gap||other.left>=label.left+label.width+gap);
    for(const label of labels.filter(l=>l.row!==null)) {
      if(!fits(label,label.row))return null;
      occupied[label.row].push(label);
    }
    for(const label of labels.filter(l=>l.row===null)) {
      const row=[0,1].find(row=>fits(label,row));
      if(row===undefined)return null;
      label.row=row;occupied[row].push(label);
    }
    return labels;
  }
  let width=Math.max(1,availableWidth-2*gutter),labels;
  while(!(labels=place(width)))width=Math.ceil(width*1.06+1);
  return {width,gutter,labels};
}
