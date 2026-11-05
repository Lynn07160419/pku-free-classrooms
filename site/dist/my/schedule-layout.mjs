import {minute} from '../engine.mjs';

export function scheduleWindow(events) {
  if(!events.length)return {start:480,end:1080};
  const first=Math.min(...events.map(e=>minute(e.start_time)));
  const last=Math.max(...events.map(e=>minute(e.end_time)));
  return {start:Math.max(0,Math.floor((first-30)/60)*60),end:Math.min(1440,Math.ceil((last+30)/60)*60)};
}

// Give overlapping courses separate lanes. The small visual minimum keeps a
// very short custom event focusable without covering the following event.
export function scheduleLanes(events) {
  const sorted=events.map(event=>({event,start:minute(event.start_time),end:minute(event.end_time)}))
    .sort((a,b)=>a.start-b.start||b.end-a.end||String(a.event.id).localeCompare(String(b.event.id)));
  let group=[],ends=[],groupEnd=-1;
  const result=[];
  const finish=()=>{for(const item of group)result.push({...item,columns:ends.length});group=[];ends=[];};
  for(const item of sorted){
    if(item.start>=groupEnd){finish();groupEnd=-1;}
    const visualEnd=Math.max(item.end,item.start+18);
    let lane=ends.findIndex(end=>end<=item.start);
    if(lane<0)lane=ends.length;
    ends[lane]=visualEnd;groupEnd=Math.max(groupEnd,visualEnd);group.push({...item,lane});
  }
  finish();return result;
}

export function schedulePosition(start,end,window) {
  const duration=window.end-window.start;
  return {top:(start-window.start)/duration*100,height:Math.min(window.end-start,Math.max(18,end-start))/duration*100};
}
