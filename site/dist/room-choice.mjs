import {minute,clock} from './engine.mjs';

// Search the same room under e.g. "国关 C108", "国关c108" or "108".
const normalize = value => String(value).normalize('NFKC').toLowerCase().replace(/[\s·\-号]/g,'');
export function roomMatches(room,text){
  return normalize(room.building+room.room).includes(normalize(text));
}

export function durationText(minutes){
  const hours=Math.floor(minutes/60),rest=minutes%60;
  return (hours?hours+' 小时':'')+(hours&&rest?' ':'')+(rest||!hours?rest+' 分钟':'');
}

export const windowsFor = room => room.bookingWindows ?? room.windows;
export const windowAt = (room,start) => windowsFor(room).find(([a,b])=>a<=start&&b>start);

export function nextWindow(rooms,start,length=1){
  let next=Infinity;
  for(const room of rooms){
    for(const [a,b] of windowsFor(room)){
      const t=Math.max(a,start);
      if(t+length<=b)next=Math.min(next,t);
    }
  }
  return Number.isFinite(next)?next:null;
}

// First: actually usable for the whole request. Prefer an unlocked classroom
// to a group reservation. Don't recommend a room that will close en route.
// Never hide partial matches. Compare each row's times just once per query.
export const walkMinutes = distance => distance===0?0:Math.ceil(distance*1.4/60)+2;
const collator=new Intl.Collator('zh-CN',{numeric:true});
function compare(a,b){
  for(let i=0;i<a.rank.length;i++)if(a.rank[i]!==b.rank[i])return a.rank[i]-b.rank[i];
  return collator.compare(a.room.room,b.room.room)||a.order-b.order;
}
export function rankRooms(rooms,query,eligible,{distances=new Map(),now=false,stars=new Set()}={}){
  const {start,end}=query;
  const scored=rooms.map((room,order)=>{
    const win=windowAt(room,start),match=eligible.has(room);
    const distance=distances.get(room.building)??Infinity;
    const walking=now&&Number.isFinite(distance)?walkMinutes(distance):0;
    const remaining=(win?.[1]??start)-start-walking;
    const group=Number(!!room.requiresReservation);
    const saved=Number(!stars.has(room.id));
    let rank;
    if(match){
      rank=[0,Number(remaining<=0),group,Number(remaining<20&&!end),distance,saved,-remaining];
    }else{
      const windows=windowsFor(room);
      const next=windows.find(([a,b])=>b>start&&(!end||b-Math.max(a,start)>=end-start));
      const coverage=end?Math.max(0,...windows.map(([a,b])=>Math.min(end,b)-Math.max(a,start))):0;
      rank=[1,-coverage,next?Math.max(next[0],start):Infinity,group,distance,saved,-(next?.[1]??0)];
    }
    return {rank,room,order};
  });
  scored.sort(compare);
  if(distances.size||query.buildings?.length===1)return scored.map(x=>x.room);
  // The first screen offers a choice of buildings for equally practical
  // stays. Keep favourites first and never promote a shorter partial match.
  const seen=new Set(),first=[],rest=[];
  for(const {room,rank} of scored){
    const pinned=stars.has(room.id);
    const useful=eligible.has(room)&&!room.requiresReservation&&!rank[1]&&(end||-rank[6]>=90||pinned&&!rank[3]);
    if(useful&&(pinned||!seen.has(room.building))){
      first.push(room);seen.add(room.building);
    }else rest.push(room);
  }
  return first.concat(rest);
}

export function proposedRange(start,length=120){
  const time=minute(start);
  if(time>=1350)return null;
  return {start,end:clock(Math.min(1350,time+length))};
}
export function initialRange(now,tomorrowAvailable){
  const t=minute(now.time);
  const tomorrow=t>=1350&&tomorrowAvailable;
  const start=tomorrow||t<420?'08:00':t>=1350?'20:30':now.time;
  return {tomorrow,start,end:proposedRange(start).end};
}
