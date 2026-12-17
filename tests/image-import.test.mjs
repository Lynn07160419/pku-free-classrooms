import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWeeks,coursesForReview,mergeAdjacentCourses} from '../site/dist/my/course-import-data.mjs';
import {parseTimetable,readTimeRange,readCourseCell,imageBorders,imageColumnBorders} from '../site/dist/my/image-import-parser.mjs';

const row={title:'高等数学',weekday:0,start_time:'08:00',end_time:'09:50',place:'理教',room:'203',weeks:'1-16',parity:'all'};
test('academic weeks keep gaps and odd/even dates relative to an explicit Monday',()=>{
  assert.deepEqual(parseWeeks('第 1–6 周','odd'),[1,3,5]);
  assert.deepEqual(parseWeeks('第１－３周，５～６周'),[1,2,3,5,6]);
  const even=coursesForReview({...row,weekday:3,parity:'even'},'2026-09-07')[0];
  assert.equal(even.start_date,'2026-09-17');assert.equal(even.recurrence.interval,2);assert.equal(even.recurrence.until,'2026-12-24');
  const gaps=coursesForReview({...row,weeks:'1-2,5-6,9'},'2026-09-07');
  assert.equal(gaps.length,3);assert.equal(gaps[2].start_date,'2026-11-02');assert.deepEqual(gaps[2].recurrence,{freq:'none'});
  assert.throws(()=>parseWeeks('16-1'));assert.throws(()=>parseWeeks('1-61'));assert.throws(()=>parseWeeks('2','odd'));
});
test('missing information cannot silently become a valid saved course',()=>{
  for(const patch of [{place:''},{room:''},{weeks:''},{start_time:''},{end_time:'07:00'},{weekday:''}])assert.throws(()=>coursesForReview({...row,...patch},'2026-09-07'));
  for(const date of ['', '2026-09-08','2026-02-31'])assert.throws(()=>coursesForReview(row,date));
  const sports=coursesForReview({...row,place:'邱德拔',room:''},'2026-09-07')[0];assert.equal(sports.building,'邱德拔');assert.equal(sports.room,'');
  assert.equal(coursesForReview({...row,place:'图书馆',room:''},'2026-09-07')[0].building,'');
});
const line=(text,x,y)=>({text,confidence:.99,box:[[x-25,y-8],[x+25,y-8],[x+25,y+8],[x-25,y+8]]});
const headers=['周一','周二','周三'].map((d,i)=>line(d,200+i*200,30));
test('read explicit grid coordinates including a merged period cell',()=>{
  const lines=[...headers,line('第1节',40,100),line('第2节',40,180),line('第3节',40,260),
    line('高等数学',200,90),line('理教203',200,115),line('1-16周(单周)',200,140),
    line('体育',400,250),line('邱德拔',400,275)];
  const borders=(left,right)=>left<100?[60,140,220,300]:left<300?[60,220,300]:[60,140,220,300];
  const parsed=parseTimetable(lines,700,320,borders);
  assert.equal(parsed.length,2);assert.equal(parsed[0].end_time,'09:50');assert.equal(parsed[0].parity,'odd');
  assert.equal(parsed[1].place,'邱德拔');assert.equal(parsed[1].weeks,'');
  assert.deepEqual(parseTimetable(lines.filter(x=>!x.text.startsWith('周')),700,320,borders),[]);
  assert.deepEqual(readTimeRange('第3–4节'),['10:10','12:00']);assert.equal(readTimeRange('第13节'),null);
});
test('Monday headers tolerate an OCR dash and an attached date without dropping the column',()=>{
  const grid=[...headers,line('周四',800,30),line('第1节',40,100),line('第2节',40,180),
    line('社会研究',200,90),line('理教102',200,115),line('1-16周',200,135),
    line('其他课程',400,90),line('一教101',400,115),line('1-16周',400,135)];
  for(const title of ['周一','周—','星期－','周１','周一 11/16','星期一 16','11月16日(周一)','周一(2026.11.16)']){
    const rows=parseTimetable(grid.map((item,i)=>i?item:{...item,text:title}),900,230,()=>[60,220]);
    assert.deepEqual(rows.map(row=>[row.title,row.weekday]),[['社会研究',0],['其他课程',1]],title);
  }
  // A course note containing a weekday must not become a column heading.
  for(const title of ['每周一','周一上课','周一1-16周','周一和周二']){
    const rows=parseTimetable(grid.map((item,i)=>i?item:{...item,text:title}),900,230,()=>[60,220]);
    assert(!rows.some(row=>row.weekday===0),title);
  }
});
test('missing weekday text is recovered from column rules and the time axis without inventing cropped columns',()=>{
  const width=900,height=320,data=new Uint8ClampedArray(width*height*4).fill(255);
  const rect=(x1,y1,x2,y2,color)=>{for(let y=y1;y<y2;y++)for(let x=x1;x<x2;x++)data.set([...color,255],(y*width+x)*4);};
  rect(0,0,width,60,[238,238,238]);
  for(const x of [0,100,300,500,700])rect(x,0,x+2,height,[205,205,205]);
  for(const y of [60,140,220,300])rect(0,y,width,y+2,[205,205,205]);
  // The visible 一 is only a stroke: OCR supplies no word for it.
  rect(190,28,210,30,[40,40,40]);
  const pixels={data,width,height},horizontal=imageBorders(pixels),vertical=imageColumnBorders(pixels);
  assert(vertical(0,100).some(x=>Math.abs(x-100)<3));
  const axis=[line('1',40,100),line('2',40,180),line('3',40,260)];
  const lesson=x=>[line('研究方法',x,90),line('理教102',x,112),line('1-16周',x,132)];
  const headings=['一','二','三','四'].map((day,i)=>line(day,200+i*200,30));
  for(const missing of [0,1]){
    const rows=parseTimetable([...headings.filter((_,i)=>i!==missing),...axis,...lesson(200+missing*200)],width,height,horizontal,vertical);
    assert.equal(rows.length,1);assert.equal(rows[0].weekday,missing);assert.equal(rows[0].start_time,'08:00');
  }
  const incomplete=[...headings.slice(1),...axis,...lesson(200)];
  assert.equal(parseTimetable(incomplete,width,height,horizontal).length,0,'Text spacing alone does not invent a missing day');
  assert.equal(parseTimetable(incomplete,width,height,horizontal,()=>[300,500,700]).length,0,'Both column edges are required');
  const cropped=[...headings.slice(1).map(h=>({...h,box:h.box.map(([x,y])=>[x-200,y])})),...axis,...lesson(200)];
  const remaining=parseTimetable(cropped,width,height,horizontal,vertical);
  assert.deepEqual(remaining.map(row=>row.weekday),[1],'A screenshot beginning on Tuesday does not gain a Monday column');
});
test('a room number joined to teacher metadata cannot become a fabricated course',()=>{
  const lines=[...headers,line('第4节',40,100),line('216教师： 示例教师',200,100)];
  assert.deepEqual(parseTimetable(lines,700,150),[]);
  const complete=[...headers,line('第3-4节',40,120),line('示例课程',200,70),line('文史楼216教师： 示例教师',200,95),line('1-16周',200,120)];
  const courses=parseTimetable(complete,700,170);
  assert.equal(courses[0].title,'示例课程');assert.equal(courses[0].place,'文史');assert.equal(courses[0].room,'216');
  assert.equal(courses[0].start_time,'10:10');assert.equal(courses[0].end_time,'12:00');
});
test('labelled cells keep wrapped titles separate from weeks, rooms and teacher data',()=>{
  const course=readCourseCell(['课程名称：','城市与社会','研究方法(主)','上课信息：','1-16周 每周 文史','216教师： 示例教师']);
  assert.equal(course.title,'城市与社会研究方法');assert.equal(course.place,'文史');assert.equal(course.room,'216');assert.equal(course.weeks,'1-16');
  const sports=readCourseCell(['课程名称：','体育(主)','上课信息：','1-16周 每周 教','师：示例教师 备注：','邱德拔151']);
  assert.equal(sports.place,'邱德拔');assert.equal(sports.room,'151');assert.equal(sports.title,'体育');
  assert.equal(readCourseCell(['课程名称：','上课信息：','1-16周每周一教101']),null);
  const unknown=readCourseCell(['课程名称：','English Literature','上课信息：','地点：校外场地','2-16周(双周)']);
  assert.equal(unknown.title,'English Literature');assert.equal(unknown.place,'校外场地');assert.equal(unknown.parity,'even');
  const adjacent=readCourseCell(['课程','理教203','1-16周']);
  assert.equal(adjacent.room,'203');assert.equal(adjacent.weeks,'1-16');
  const inline=readCourseCell(['课程名称：测试课','上课信息：理教203 1-16周(单周)']);
  assert.equal(inline.room,'203');assert.equal(inline.weeks,'1-16');assert.equal(inline.parity,'odd');
});
test('colour fills, dense text and antialiased pale edges preserve merged cell boundaries',()=>{
  const width=700,height=420,data=new Uint8ClampedArray(width*height*4).fill(255);
  const rect=(x1,y1,x2,y2,color)=>{for(let y=y1;y<y2;y++)for(let x=x1;x<x2;x++){const at=(y*width+x)*4;data.set([...color,255],at);}};
  for(const y of [60,140,220,300,380])rect(0,y,width,y+2,[210,210,210]);
  rect(100,60,300,220,[130,245,210]);rect(100,220,300,300,[240,120,120]);
  rect(300,60,500,219,[252,252,215]);
  // A pale block fading into white over three pixels must still end at row 2.
  rect(300,219,500,220,[253,253,225]);rect(300,220,500,221,[254,254,235]);rect(300,221,500,222,[255,255,245]);
  for(const y of [85,90,110,115])for(let x=112;x<285;x+=6)rect(x,y,x+4,y+2,[45,45,45]);
  const borders=imageBorders({data,width,height});
  const mint=borders(110,290),pale=borders(310,490);
  for(const ys of [mint,pale]){
    assert(ys.some(y=>Math.abs(y-60)<3));assert(ys.some(y=>Math.abs(y-220)<3));
    assert(!ys.some(y=>y>65&&y<215),'A filled course and its text have no internal grid rule');
  }
  const lines=[...headers,line('第1节',40,100),line('第2节',40,180),line('第3节',40,260),line('第4节',40,340),
    line('课程名称：',200,78),line('合并课格(主)',200,100),line('上课信息：',200,122),line('1-16周每周理教',200,150),line('203教师：测试',200,175),
    line('体育',400,90),line('邱德拔',400,115),line('1-16周',400,140)];
  const parsed=parseTimetable(lines,width,height,borders);
  assert.equal(parsed.length,2);assert.equal(parsed[0].title,'合并课格');
  assert.equal(parsed[0].end_time,'09:50');assert.equal(parsed[1].end_time,'09:50');
});

test('repeated adjacent course cells become one reviewed and saved lesson',()=>{
  const lines=[...headers,line('第10节',40,100),line('第11节',40,180),
    ...[90,170].flatMap(y=>[line('社会研究',200,y),line('理教102',200,y+18),line('1-16周',200,y+34)])];
  const courses=parseTimetable(lines,700,240,()=>[60,140,220]);
  assert.equal(courses.length,1);assert.equal(courses[0].start_time,'18:40');assert.equal(courses[0].end_time,'20:30');
  assert.equal(courses[0].mergedCount,2);assert.match(courses[0].source,/18:40-19:30[\s\S]*19:40-20:30/);
  assert.deepEqual(courses[0].box,[100/700,60/240,300/700,220/240]);
  const saved=coursesForReview(courses[0],'2026-09-07');
  assert.equal(saved.length,1);assert.equal(saved[0].end_time,'20:30');assert.equal(saved[0].recurrence.until,'2026-12-21');
});

test('continuous lessons merge across short school breaks and retain source evidence',()=>{
  const first={...row,start_time:'08:00',end_time:'08:50',source:'第一格',warnings:['核对文字']};
  const second={...row,start_time:'09:00',end_time:'09:50',source:'第二格',warnings:['核对文字']};
  const third={...row,start_time:'10:10',end_time:'11:00',source:'第三格',warnings:[]};
  const original=structuredClone([third,first,second]);
  const merged=mergeAdjacentCourses([third,first,second]);
  assert.equal(merged.length,1);assert.equal(merged[0].start_time,'08:00');assert.equal(merged[0].end_time,'11:00');
  assert.equal(merged[0].mergedCount,3);assert.deepEqual(merged[0].warnings,['核对文字']);
  assert.match(merged[0].source,/第一格[\s\S]*第二格[\s\S]*第三格/);
  assert.deepEqual([third,first,second],original,'The original OCR rows remain untouched');
  assert.deepEqual(mergeAdjacentCourses(merged),merged,'Running normalization again does not duplicate source text');
  assert.equal(mergeAdjacentCourses([{...row,start_time:'08:15',end_time:'08:55'},{...row,start_time:'08:55',end_time:'09:30'}]).length,1);
  assert.equal(mergeAdjacentCourses([first,{...second,weekday:'0',weeks:'第 1–16 周',room:'２０３'}]).length,1);
});

test('separate classes, uncertain fields, breaks and overlapping times are not merged',()=>{
  const first={...row,start_time:'18:40',end_time:'19:30'};
  const next={...row,start_time:'19:40',end_time:'20:30'};
  for(const patch of [{title:'另一门课'},{weekday:1},{place:'一教'},{room:'204'},{weeks:'9-16'},{parity:'odd'},
    {title:''},{weekday:''},{weekday:null},{place:''},{room:''},{weeks:''},{weeks:'16-1'},
    {warnings:['这一格可能有多门课程，请分开核对']}]){
    assert.equal(mergeAdjacentCourses([first,{...next,...patch}]).length,2,JSON.stringify(patch));
  }
  // Even identically incomplete rows cannot be merged with confidence.
  for(const patch of [{title:''},{place:''},{room:''},{weeks:''},{weekday:null}])assert.equal(mergeAdjacentCourses([{...first,...patch},{...next,...patch}]).length,2);
  for(const [end,start] of [['12:00','13:00'],['18:00','18:40'],['08:50','09:05'],['09:50','11:10'],['09:50','09:40']]){
    assert.equal(mergeAdjacentCourses([{...row,start_time:'08:00',end_time:end},{...row,start_time:start,end_time:'21:00'}]).length,2,`${end}/${start}`);
  }
  const sports=mergeAdjacentCourses([{...first,place:'邱德拔',room:''},{...next,place:'邱德拔',room:''}]);
  assert.equal(sports.length,1,'Sports venues do not require a room number');
});
