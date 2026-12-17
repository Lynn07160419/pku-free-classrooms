import {addDays,schoolPeriods} from '../personal-engine.mjs';
import {courseLocations} from '../course-locations.mjs';
import {locations} from '../locations.mjs';

const invalid=(message,field)=>{throw Object.assign(Error(message),{field});};
export function parseWeeks(value,parity='all') {
  const text=String(value||'').normalize('NFKC').replace(/\s|第|周/g,'').replace(/[–—～~至]/g,'-').replace(/[，、]/g,',');
  if(!/^\d{1,2}(?:-\d{1,2})?(?:,\d{1,2}(?:-\d{1,2})?)*$/.test(text))invalid('请填写上课周数，如 1-16 或 1-8,10-16','weeks');
  const weeks=new Set();
  for(const part of text.split(',')){
    const [start,end=start]=part.split('-').map(Number);
    if(start<1||end>60||end<start)invalid('周数应在 1 至 60 之间，结束周不能早于开始周','weeks');
    for(let n=start;n<=end;n++)if(parity==='all'||(parity==='odd'?n%2===1:n%2===0))weeks.add(n);
  }
  if(!weeks.size)invalid('这段周数内没有所选的单周或双周','weeks');
  return [...weeks].sort((a,b)=>a-b);
}

const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const identityText=value=>String(value??'').normalize('NFKC').trim().replace(/\s+/g,' ');
const minutes=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
const classBreaks=new Set(schoolPeriods.slice(1).flatMap((next,i)=>{
  const end=schoolPeriods[i].end,gap=minutes(next.start)-minutes(end);
  return gap>0&&gap<=20?[`${end}/${next.start}`]:[];
}));

// Some timetables repeat the same course in each period instead of merging
// cells. Join those periods before review, including normal class breaks but
// not lunch/evening gaps. Incomplete or conflicting metadata stays separate.
export function mergeAdjacentCourses(courses){
  const groups=new Map(),result=[];
  for(const [index,course] of courses.entries()){
    const title=identityText(course.title),place=identityText(course.place),room=identityText(course.room);
    let key;
    if(title&&place&&(room||!Object.hasOwn(locations,place))
      &&/^[0-6]$/.test(String(course.weekday))
      &&['all','odd','even'].includes(course.parity)&&clock.test(course.start_time)&&clock.test(course.end_time)&&course.end_time>course.start_time
      &&!(course.warnings||[]).some(w=>/多门课程|多组地点或周数/.test(w))){
      try{key=JSON.stringify([title,Number(course.weekday),place,room,course.parity,parseWeeks(course.weeks,course.parity)]);}catch{}
    }
    const item={course,index};
    if(key){if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);}else result.push(item);
  }
  const source=course=>course.mergedCount?course.source:`${course.start_time}-${course.end_time}\n${course.source||''}`;
  for(const group of groups.values()){
    group.sort((a,b)=>a.course.start_time.localeCompare(b.course.start_time)||a.course.end_time.localeCompare(b.course.end_time)||a.index-b.index);
    const merged=[];
    for(const item of group){
      const previous=merged.at(-1),a=previous?.course,b=item.course;
      if(a&&(a.end_time===b.start_time||classBreaks.has(`${a.end_time}/${b.start_time}`))){
        previous.course={...a,end_time:b.end_time,mergedCount:(a.mergedCount||1)+(b.mergedCount||1),
          source:[source(a),source(b)].join('\n\n'),warnings:[...new Set([...(a.warnings||[]),...(b.warnings||[])])]};
        if(a.box&&b.box)previous.course.box=[Math.min(a.box[0],b.box[0]),Math.min(a.box[1],b.box[1]),Math.max(a.box[2],b.box[2]),Math.max(a.box[3],b.box[3])];
        previous.index=Math.min(previous.index,item.index);
      }else merged.push({...item});
    }
    result.push(...merged);
  }
  return result.sort((a,b)=>a.index-b.index).map(item=>item.course);
}

export function coursesForReview(row,semester) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(semester)||Number(semester.slice(0,4))<2000||Number(semester.slice(0,4))>2100
     ||Number.isNaN(Date.parse(semester))||new Date(semester+'T12:00:00Z').toISOString().slice(0,10)!==semester
     ||new Date(semester+'T12:00:00Z').getUTCDay()!==1)invalid('请选择第 1 教学周的周一','semester');
  const weekday=Number(row.weekday);
  if(row.weekday===''||!Number.isInteger(weekday)||weekday<0||weekday>6)invalid('请选择周几上课','weekday');
  if(!['all','odd','even'].includes(row.parity))invalid('请选择每周、单周或双周','parity');
  if(String(row.title||'').trim().length>100)invalid('课程名称不能超过 100 个字符','title');
  const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if(!time.test(row.start_time))invalid('请填写开始时间','start_time');
  if(!time.test(row.end_time)||row.end_time<=row.start_time)invalid('结束时间须晚于开始时间','end_time');
  const place=String(row.place||'').trim(),room=String(row.room||'').trim();
  if(!place)invalid('请补全上课地点','place');
  if(Object.hasOwn(locations,place)&&!room)invalid('请补全教室号','room');
  if(place.length>100||room.length>30)invalid('地点或教室号太长，请检查识别结果','place');
  const weeks=parseWeeks(row.weeks,row.parity),interval=row.parity==='all'?1:2,groups=[];
  for(const n of weeks){
    const last=groups.at(-1);
    if(last&&n-last.at(-1)===interval)last.push(n);else groups.push([n]);
  }
  return groups.map(group=>{
    const start_date=addDays(semester,(group[0]-1)*7+weekday),until=addDays(semester,(group.at(-1)-1)*7+weekday);
    if(Number(until.slice(0,4))>2100)invalid('上课日期不能超过 2100 年','weeks');
    return {title:String(row.title||'').trim(),start_date,start_time:row.start_time,end_time:row.end_time,
      building:Object.hasOwn(courseLocations,place)?place:'',place,room,
      recurrence:group.length===1?{freq:'none'}:{freq:'weekly',interval,weekdays:[weekday],end:'until',until}};
  });
}
