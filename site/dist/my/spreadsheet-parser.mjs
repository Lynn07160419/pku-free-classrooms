import {readLocation,readTimeRange,readCourseCell} from './image-import-parser.mjs';
import {mergeAdjacentCourses} from './course-import-data.mjs';

const text=value=>String(value??'').trim();
const normalize=value=>text(value).normalize('NFKC').replace(/\s/g,'').replace(/[–—～~至]/g,'-');
const aliases={
  title:['课程名称','课程名','课程','科目','名称','title','course','coursename','name','subject'],
  weekday:['星期','周几','星期几','上课星期','上课日','weekday','day','dayofweek'],
  start_time:['开始时间','上课开始时间','上课时间','start','starttime','start_time'],
  end_time:['结束时间','下课时间','end','endtime','end_time'],
  time:['时间','时间段','上课时段','time','timerange'],
  periods:['节次','上课节次','节数','period','periods','classes'],
  start_period:['开始节次','起始节次','startperiod'],end_period:['结束节次','终止节次','endperiod'],
  place:['地点','上课地点','教学楼','楼栋','场馆','place','location','building'],
  room:['教室号','教室编号','房间','room','roomnumber'],
  weeks:['周数','上课周数','上课周次','周次','教学周','weeks','week','weekrange'],
  start_week:['开始周','起始周','startweek'],end_week:['结束周','终止周','endweek'],
  parity:['单双周','单/双周','周类型','parity','weektype'],
};
const headerKey=value=>normalize(value).toLowerCase().replace(/[()（）:：]/g,'');
const fieldFor=new Map(Object.entries(aliases).flatMap(([field,keys])=>keys.map(key=>[headerKey(key),field])));
const englishDays=['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];

export function parseWeekday(value){
  const s=normalize(value).toLowerCase();
  const m=s.match(/^(?:星期|周|礼拜)?([一二三四五六日天1-7])$/);
  if(m)return /\d/.test(m[1])?Number(m[1])-1:'一二三四五六日'.indexOf(m[1].replace('天','日'));
  return englishDays.findIndex(day=>s===day||s===day.slice(0,3));
}
function weekdays(value){
  const single=parseWeekday(value);if(single>=0)return [single];
  const parts=text(value).split(/[,，、;；/\s]+/).filter(Boolean),days=parts.map(parseWeekday);
  return parts.length&&days.every(x=>x>=0)?[...new Set(days)]:[''];
}
export function parseClock(value){
  if(typeof value==='number'&&value>=0&&value<1){
    const min=Math.round(value*1440);if(min<1440)return `${String(Math.floor(min/60)).padStart(2,'0')}:${String(min%60).padStart(2,'0')}`;
  }
  const m=normalize(value).match(/^(\d{1,2}):(\d{2})(?::00)?$/);
  return m&&Number(m[1])<24&&Number(m[2])<60?`${m[1].padStart(2,'0')}:${m[2]}`:'';
}
function weeksFrom(value){
  return normalize(value).replace(/第|周|[()]/g,'').replace(/单双|单|双|每|全部/g,'').replace(/[，、]/g,',');
}
function parityFrom(value){
  const s=normalize(value).toLowerCase();
  if(!s||/单双|每周|全部/.test(s)||s==='all')return 'all';
  if(/双|even/.test(s))return 'even';if(/单|odd/.test(s))return 'odd';
  return '';
}
function weekMetadata(value){
  const s=normalize(value),m=s.match(/(?:第)?(\d{1,2}(?:-\d{1,2})?(?:[,，、]\d{1,2}(?:-\d{1,2})?)*)周/);
  return m?{weeks:weeksFrom(m[1]),parity:/双/.test(s)?'even':/单/.test(s)?'odd':'all'}:null;
}
function locationFrom(value){
  const s=text(value);return readLocation(s)||[s,''];
}
function issueWarnings(row){
  const labels={weekday:'星期',start_time:'开始时间',end_time:'结束时间',place:'地点',weeks:'上课周数'};
  const missing=Object.entries(labels).filter(([key])=>row[key]===''||row[key]===undefined).map(([,label])=>label);
  return missing.length?[`请补全${missing.join('、')}`]:[];
}
function cellBlocks(value){
  return text(value).replace(/\r\n?/g,'\n').split(/\n\s*\n+/).filter(Boolean);
}
function parseGridCell(value){
  const lines=text(value).split(/\n|[;；]/).map(text).filter(Boolean);
  if(lines.some(line=>/^(课程名称|课程名)\s*[:：]/.test(line))){
    const course=readCourseCell(lines);return course?{...course,time:lines.map(readTimeRange).find(Boolean)}:null;
  }
  const location=lines.map(readLocation).filter(Boolean),weeks=lines.map(weekMetadata).filter(Boolean);
  const name=lines.find(line=>!readLocation(line)&&!/^第?[\d\s,，、\-–—~～]+周\s*(?:[（(]?[单双]周[）)]?)?$/.test(line)&&!readTimeRange(line)&&!/^(教师|老师|学分|课程号)[:：]/.test(line));
  if(!name||/^(午休|休息|暂无课程|无课)$/.test(name))return null;
  const time=lines.map(readTimeRange).find(Boolean);
  return {title:name.replace(/^(课程名称|课程名|课程)[:：]\s*/,''),place:location[0]?.[0]||'',room:location[0]?.[1]||'',
    weeks:weeks[0]?.weeks||'',parity:weeks[0]?.parity||'all',time,
    warnings:location.length>1||weeks.length>1?['这一格含多组地点或周数，请拆分课程后导入']:[]};
}

// The input is plain cell values. No formulas, links or HTML are evaluated.
export function parseSheet(matrix,{merges=[],name='课表'}={}){
  if(matrix.length>500||matrix.some(row=>row.length>60))throw Error('表格过大，请保留 500 行、60 列以内的课表后重试');
  const value=(r,c)=>matrix[r]?.[c]??'';
  const mergeAt=(r,c)=>merges.find(m=>r>=m.s.r&&r<=m.e.r&&c>=m.s.c&&c<=m.e.c);
  const mergedValue=(r,c)=>{const m=mergeAt(r,c);return m?value(m.s.r,m.s.c):value(r,c);};
  const headers=matrix.slice(0,30).map((row,r)=>{
    const fields={};row.forEach((cell,c)=>{const f=fieldFor.get(headerKey(cell));if(f&&!Object.hasOwn(fields,f))fields[f]=c;});
    row.forEach((cell,c)=>{if(headerKey(cell)==='教室')fields[Object.hasOwn(fields,'place')?'room':'place']=c;});
    return {r,fields,score:Object.keys(fields).length};
  });
  const header=headers.filter(h=>h.score>=3&&(Object.hasOwn(h.fields,'title')||Object.hasOwn(h.fields,'weekday'))).sort((a,b)=>b.score-a.score)[0];
  const courses=[];let kind;
  if(header){
    kind='课程明细';const {r:head,fields}=header;
    for(let r=head+1;r<matrix.length;r++){
      if(!Object.values(fields).some(c=>text(value(r,c))))continue;
      const v=field=>Object.hasOwn(fields,field)?mergedValue(r,fields[field]):'';
      const title=text(v('title'));let times;
      if(text(v('end_time'))||parseClock(v('start_time')))times=[parseClock(v('start_time')),parseClock(v('end_time'))];
      else times=readTimeRange(text(v('time'))||text(v('periods'))||text(v('start_time'))
        ||(text(v('start_period'))?`${v('start_period')}-${v('end_period')||v('start_period')}`:''));
      const [place,embeddedRoom]=locationFrom(v('place')),room=text(v('room'))||embeddedRoom;
      const rawWeeks=text(v('weeks'))||(text(v('start_week'))?`${v('start_week')}-${v('end_week')||v('start_week')}`:'');
      const source=`${name} 第 ${r+1} 行\n`+Object.entries(fields).map(([f,c])=>`${text(matrix[head][c])}：${text(v(f))}`).join('\n');
      for(const day of weekdays(v('weekday'))){
        const row={title,weekday:day,start_time:times?.[0]||'',end_time:times?.[1]||'',place,room,
          weeks:weeksFrom(rawWeeks),parity:parityFrom(v('parity')||(/[单双]/.test(rawWeeks)?rawWeeks:'')),source};
        row.warnings=issueWarnings(row);courses.push(row);
      }
    }
  }else{
    kind='星期课表';
    const headings=matrix.slice(0,30).map((row,r)=>({r,days:row.map((s,c)=>({c,day:parseWeekday(text(s).split(/\n/)[0])})).filter(x=>x.day>=0)}))
      .filter(x=>x.days.length>=3&&new Set(x.days.map(d=>d.day)).size===x.days.length).sort((a,b)=>b.days.length-a.days.length)[0];
    if(!headings)throw Error('没有找到课程表头。可下载示例，使用“课程名称、星期、开始时间、结束时间、地点、教室号、周数”等列。');
    const left=Math.min(...headings.days.map(d=>d.c)),axis=new Map();
    for(let r=headings.r+1;r<matrix.length;r++){
      const ranges=[];
      for(let c=0;c<left;c++)for(const line of text(mergedValue(r,c)).split(/\n/)){const range=readTimeRange(line);if(range)ranges.push(range);}
      if(ranges.length)axis.set(r,ranges.at(-1));
    }
    if(!axis.size)throw Error('没有找到左侧的节次或时间，请保留时间列后重试。');
    for(const {c,day} of headings.days)for(const [r] of axis){
      const m=mergeAt(r,c);if(m&&(m.s.r!==r||m.s.c!==c))continue;
      const raw=text(value(r,c));if(!raw)continue;
      const end=m?.e.r??r,covered=[...axis].filter(([n])=>n>=r&&n<=end).map(([,range])=>range);
      for(const block of cellBlocks(raw)){
        const parsed=parseGridCell(block);if(!parsed)continue;
        const {time,warnings,...data}=parsed,times=time||[covered[0]?.[0]||'',covered.at(-1)?.[1]||''];
        const row={...data,weekday:day,start_time:times[0],end_time:times[1],source:`${name} 第 ${r+1} 行\n${block}`};
        row.warnings=[...warnings,...issueWarnings(row)];courses.push(row);
      }
    }
  }
  if(!courses.length)throw Error('这个工作表没有找到课程，请换一个工作表或按示例整理后重试。');
  const combined=mergeAdjacentCourses(courses);
  if(combined.length>80)throw Error('这个工作表超过 80 条课程安排，请拆成多个工作表后分批导入。');
  return {courses:combined,kind};
}

export function decodeCSV(buffer){
  const bytes=new Uint8Array(buffer);
  if(bytes[0]===0xff&&bytes[1]===0xfe)return new TextDecoder('utf-16le').decode(bytes);
  if(bytes[0]===0xfe&&bytes[1]===0xff)return new TextDecoder('utf-16be').decode(bytes);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{return new TextDecoder('gb18030',{fatal:true}).decode(bytes);}
}
