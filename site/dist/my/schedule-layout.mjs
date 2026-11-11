import {minute} from '../engine.mjs';

export const scheduleMinuteHeight = .8;
const minimumCourseMinutes = 18 / scheduleMinuteHeight;

export function scheduleWindow(events,studies=[],nowMinute=null) {
  let start=480,end=1080;
  if(events.length) {
    start=Math.floor((Math.min(...events.map(e=>minute(e.start_time)))-30)/60)*60;
    end=Math.ceil((Math.max(...events.map(e=>minute(e.end_time)))+30)/60)*60;
  }
  const window={start:Math.max(0,Math.min(start,...studies.map(s=>Math.floor(s.start/60)*60))),
    end:Math.min(1440,Math.max(end,...studies.map(s=>Math.ceil(s.end/60)*60)))};
  if(Number.isFinite(nowMinute)&&nowMinute>=0&&nowMinute<1440){
    window.start=Math.min(window.start,Math.floor(nowMinute/60)*60);
    window.end=Math.max(window.end,Math.min(1440,(Math.floor(nowMinute/60)+1)*60));
  }
  return window;
}

// Give overlapping courses separate lanes. The small visual minimum keeps a
// very short custom event focusable without covering the following event.
export function scheduleLanes(events,minimum=minimumCourseMinutes) {
  const sorted=events.map(event=>({event,start:minute(event.start_time),end:minute(event.end_time)}))
    .sort((a,b)=>a.start-b.start||b.end-a.end||String(a.event.id).localeCompare(String(b.event.id)));
  let group=[],ends=[],groupEnd=-1;
  const result=[];
  const finish=()=>{for(const item of group)result.push({...item,columns:ends.length});group=[];ends=[];};
  for(const item of sorted){
    if(item.start>=groupEnd){finish();groupEnd=-1;}
    const visualEnd=Math.max(item.end,item.start+minimum);
    let lane=ends.findIndex(end=>end<=item.start);
    if(lane<0)lane=ends.length;
    ends[lane]=visualEnd;groupEnd=Math.max(groupEnd,visualEnd);group.push({...item,lane});
  }
  finish();return result;
}

export function schedulePosition(start,end,window,minimum=minimumCourseMinutes) {
  const duration=window.end-window.start;
  return {top:(start-window.start)/duration*100,height:Math.min(window.end-start,Math.max(minimum,end-start))/duration*100};
}
