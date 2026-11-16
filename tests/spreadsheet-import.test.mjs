import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {parseSheet,parseClock,parseWeekday,decodeCSV} from '../site/dist/my/spreadsheet-parser.mjs';
import {coursesForReview} from '../site/dist/my/course-import-data.mjs';
const XLSX=createRequire(import.meta.url)('../site/dist/vendor/sheetjs/xlsx.full.min.js');
const columns=['课程名称','星期','开始时间','结束时间','地点','教室号','周数','单双周'];

test('Chinese course lists preserve weeks, multiple days, exact room numbers and gaps',()=>{
  const {courses}=parseSheet([['2026秋季课表'],columns,
    ['高数','周一、周三','08:00','09:50','理科教学楼','203','第1-16周','单周'],
    ['体育','周五','13:00','14:50','邱德拔','','1-4,9-16','每周']],{name:'课程'});
  assert.equal(courses.length,3);assert.deepEqual(courses.map(c=>c.weekday),[0,2,4]);
  assert.equal(courses[0].place,'理教');assert.equal(courses[0].room,'203');assert.equal(courses[0].weeks,'1-16');
  assert.equal(courses[0].parity,'odd');assert.equal(coursesForReview(courses[0],'2026-09-07')[0].recurrence.until,'2026-12-14');
  assert.equal(coursesForReview(courses[2],'2026-09-07').length,2);
});
test('list aliases, numeric Excel times, split period/week columns and embedded room',()=>{
  const english=parseSheet([['Course Name','Day','Start Time','End Time','Location','Weeks'],['English','Thu',8/24,(9*60+50)/1440,'三教302','2-16(双周)']]).courses[0];
  assert.equal(english.start_time,'08:00');assert.equal(english.end_time,'09:50');assert.equal(english.weekday,3);assert.equal(english.parity,'even');assert.equal(english.room,'302');
  const periods=parseSheet([['课程','星期','开始节次','结束节次','教学楼','教室','开始周','结束周'],['体育',5,5,6,'第一体育馆','',1,16]]).courses[0];
  assert.equal(periods.start_time,'13:00');assert.equal(periods.end_time,'14:50');assert.equal(periods.place,'第一体育馆');
  assert.equal(parseWeekday('星期7'),6);assert.equal(parseWeekday('unknown'),-1);assert.equal(parseClock('24:00'),'');
});
test('grid merges span actual periods, while blank cells do not invent a span',()=>{
  const matrix=[['节次','周一','周二','周三'],['第1节','高等数学\n理教203\n1-16周(单周)','',''],['第2节','','体育\n邱德拔\n1-16周',''],['第3-4节','','','英语\n三教302\n2-16周(双周)']];
  const rows=parseSheet(matrix,{merges:[{s:{r:1,c:1},e:{r:2,c:1}}]}).courses;
  assert.equal(rows.length,3);assert.equal(rows[0].title,'高等数学');assert.equal(rows[0].end_time,'09:50');assert.equal(rows[0].parity,'odd');
  assert.equal(rows[1].start_time,'09:00');assert.equal(rows[1].place,'邱德拔');assert.equal(rows[2].end_time,'12:00');
  assert.equal(parseSheet(matrix).courses[0].end_time,'08:50');
});
test('labelled grid exports share the same wrapped metadata parsing as images',()=>{
  const rows=parseSheet([['时间','周一','周二','周三'],['10:10-12:00','课程名称：\n研究方法(主)\n上课信息：\n1-16周每周文史\n216教师：示例教师','','']]).courses;
  assert.equal(rows[0].title,'研究方法');assert.equal(rows[0].place,'文史');assert.equal(rows[0].room,'216');assert.equal(rows[0].weeks,'1-16');
});
test('repeated periods in Excel/CSV lists and grids use the same merge rule',()=>{
  const list=parseSheet([columns,
    ['社会研究','周二','18:40','19:30','理教','102','1-16','每周'],
    ['社会研究','周二','19:40','20:30','理教','102','1-16','每周'],
    ['社会研究','周二','20:40','21:30','理教','103','1-16','每周']]).courses;
  assert.equal(list.length,2);assert.equal(list[0].end_time,'20:30');assert.equal(list[0].mergedCount,2);
  assert.match(list[0].source,/第 2 行[\s\S]*第 3 行/);assert.equal(list[1].room,'103');
  const grid=parseSheet([['节次','周一','周二','周三'],
    ['第10节','','社会研究\n理教102\n1-16周','体育\n邱德拔\n1-8周'],
    ['第11节','','社会研究\n理教102\n1-16周','体育\n邱德拔\n9-16周']]).courses;
  assert.equal(grid.length,3);assert.equal(grid[0].start_time,'18:40');assert.equal(grid[0].end_time,'20:30');
  assert.deepEqual(grid.slice(1).map(c=>c.weeks),['1-8','9-16']);
});
test('CSV encodings, quoted separators and Excel numeric time values round-trip',()=>{
  const values=[columns,['社会,文化\n研究','周一','08:00','09:50','一教','001','1-16','每周']];
  for(const format of ['xlsx','biff8']){
    const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(values),'课程');
    const parsed=XLSX.read(XLSX.write(book,{type:'buffer',bookType:format}),{type:'buffer'});
    const row=parseSheet(XLSX.utils.sheet_to_json(parsed.Sheets['课程'],{header:1,raw:true})).courses[0];
    assert.equal(row.title,'社会,文化\n研究');assert.equal(row.room,'001');
  }
  const csv='\ufeff课程名称,星期,开始时间,结束时间,地点,教室号,周数\r\n"社会,文化\n研究",周一,08:00,09:50,一教,001,1-16';
  const decoded=decodeCSV(new TextEncoder().encode(csv));
  const sheet=XLSX.read(decoded,{type:'string',raw:true}).Sheets.Sheet1;
  assert.equal(parseSheet(XLSX.utils.sheet_to_json(sheet,{header:1,raw:true})).courses[0].room,'001');
  assert.equal(decodeCSV(Uint8Array.from([0xbf,0xce,0xb3,0xcc])),'课程');
  assert.equal(decodeCSV(Uint8Array.from([0xff,0xfe,0xfe,0x8b,0x0b,0x7a])),'课程');
});
test('missing and ambiguous values remain blank and cannot be saved silently',()=>{
  const rows=parseSheet([columns,['待补全','','08:00','','一教','','','每周']]).courses;
  assert.equal(rows[0].weekday,'');assert.equal(rows[0].start_time,'08:00');assert.equal(rows[0].end_time,'');
  assert.throws(()=>coursesForReview(rows[0],'2026-09-07'),/周几/);
  assert.throws(()=>parseSheet([['任意文本']]));
  assert.throws(()=>parseSheet(Array.from({length:501},()=>[])),/过大/);
  assert.throws(()=>parseSheet([columns,...Array.from({length:81},()=>['课程','周一','08:00','09:50','一教','101','1-16','每周'])]),/超过 80/);
});
