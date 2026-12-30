import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {clock,minute,roomsFor,covers,currentStatus,examWarning,planTransfers} from '../site/dist/engine.mjs';
import {timelineScale,timelineSegments} from '../site/dist/timeline.mjs';
import {examSlots} from '../site/dist/query-dates.mjs';
import {schoolPeriods,recommend,studySlots} from '../site/dist/personal-engine.mjs';
import {closingMinute,initialRange} from '../site/dist/room-choice.mjs';

const config=JSON.parse(readFileSync(new URL('../config/opening_hours.json',import.meta.url)));
const schedule=JSON.parse(readFileSync(new URL('../config/exam_schedule.json',import.meta.url)));
const events=schedule.sources.flatMap(s=>s.events);
const date='2026-12-30',periods=schoolPeriods;
const row=room=>({room,cap:60,...Object.fromEntries(periods.map(p=>['c'+p.period,'']))});
const snapshot={periods,queries:Object.keys(config.buildings).map(building=>({
  date,building,rows:(building==='二教'?['316','307','315','101']:['316']).map(row)
})),exams:{events,warnings:schedule.warnings}};
const rooms=roomsFor(snapshot,config,date,true);
const find=id=>rooms.find(r=>r.id===id);

test('the date view preserves every exam and every unassigned course in the published window',()=>{
  const days=new Set([...events,...schedule.warnings].map(row=>row[0]));
  for(const day of days){
    const slots=examSlots(snapshot,day);
    const rows=field=>slots.flatMap(s=>s[field].map(name=>[day,...s.time.split('–'),name])).sort();
    assert.deepEqual(rows('rooms'),events.filter(row=>row[0]===day).sort());
    assert.deepEqual(rows('pending'),schedule.warnings.filter(row=>row[0]===day).sort());
  }
  assert.deepEqual(examSlots(snapshot,'2027-01-10'),[]);
});

test('observed exam times and buffers split the free day at exact minutes, without changing the underlying portal',()=>{
  const r=find('二教-316');
  assert.deepEqual(r.windows.map(w=>w.map(clock)),[['07:00','08:00'],['10:40','13:30'],['16:10','23:00']]);
  for(const [t,label] of [['07:59','可自习'],['08:00','考前预留'],['08:30','考试占用'],
    ['10:30','考后预留'],['10:40','可自习'],['13:30','考前预留'],['16:10','可自习']]){
    assert.equal(currentStatus(r,periods,minute(t)).label,label);
  }
  assert.equal(covers(r,640,810),true);
  assert.equal(covers(r,640,811),false);
  assert.equal(covers(find('一教-316'),480,600),true);
  assert.equal(snapshot.queries.find(q=>q.building==='二教').rows[0].c1,'');
  assert.equal(currentStatus(find('二教-307'),periods,655).label,'考试占用');
  assert.equal(currentStatus(find('二教-315'),periods,505).label,'可自习');
  assert.equal(currentStatus(find('二教-315'),periods,655).next[0],670);
});

test('all published exam windows stay out of both exact and estimated results and the timeline',()=>{
  for(const [day,start,end,key] of events){
    const building=key.slice(0,2),room=key.slice(2);
    const single={...snapshot,queries:[{building,date:day,rows:[row(room)]}]};
    const lo=minute(start)-30,hi=minute(end)+10;
    for(const estimate of [true,false]){
      const [r]=roomsFor(single,config,day,estimate);
      assert.ok(r.windows.every(([a,b])=>b<=lo||a>=hi),key);
      const segments=timelineSegments(r,periods,timelineScale(periods,[r]));
      assert.ok(segments.some(s=>s.exam==='考试占用'&&s.start<=minute(start)&&s.end>=minute(end)));
      assert.ok(segments.every(s=>s.kind!=='free'||s.end<=lo||s.start>=hi));
    }
  }
});

test('overlapping blocks never reopen a lesson or bridge through an exam in a transfer',()=>{
  const overlapping={periods,queries:[{date,building:'二教',rows:[{...row('316'),c5:'占用'}]}],
    exams:{events:[...events,[date,'10:15','11:30','二教316'],[date,'10:15','11:30','二教316']]}};
  const [r]=roomsFor(overlapping,config,date,true);
  assert.deepEqual(r.windows,[[420,480],[700,780],[970,1380]]);
  const plans=planTransfers([r,{...r,id:'二教-103',room:'103',windows:[[470,560]]}],450,560);
  assert.ok(plans.length);
  for(const plan of plans)for(const slot of plan.sessions)assert.ok(covers(slot.room,slot.start,slot.end));
  assert.deepEqual(planTransfers([r,{...r,id:'二教-103',room:'103',windows:[[490,560]]}],450,560),[]);
});

test('finals use the actual closing time for searches, planning and recommendations, never extending booking slots',()=>{
  const walkin=find('二教-316');
  assert.equal(currentStatus(walkin,periods,419).kind,'closed');
  assert.equal(currentStatus(walkin,periods,420).kind,'free');
  assert.equal(currentStatus(walkin,periods,1379).until,1380);
  assert.equal(currentStatus(walkin,periods,1380).kind,'closed');
  assert.equal(currentStatus(find('国关-316'),periods,1320).kind,'closed');
  assert.equal(timelineScale(periods,rooms).to,1380);
  const data={config,snapshot:{...snapshot,reservations:{
    slots:[{start:'21:40',end:'22:30'}],
    rooms:[{building:'四教',room:'504',days:[{date,states:'F'},{date:'2027-01-04',states:'F'}]}]
  }}};
  const booking=roomsFor(data.snapshot,config,date,true).find(r=>r.requiresReservation);
  assert.equal(currentStatus(booking,periods,1350).kind,'unavailable');
  const close=closingMinute(data,date);
  assert.equal(close,1380);
  assert.equal(closingMinute(data,date,'reservation'),1350);
  assert.equal(closingMinute(data,'2027-01-04'),1350);
  assert.deepEqual(initialRange({time:'22:45'},true,close),{tomorrow:false,start:'22:45',end:'23:00'});
  assert.deepEqual(initialRange({time:'23:00'},true,close),{tomorrow:true,start:'08:00',end:'10:00'});
  const [gap]=studySlots([],date,config);
  assert.equal(gap.end,1380);
  assert.equal(recommend(gap,date,snapshot,config,'balanced',date).selected.end,1380);
  assert.equal(studySlots([],'2027-01-11',config)[0].end,1350);
});

test('an old preferred classroom cannot override a newly published exam',()=>{
  const gap={start:540,end:625};
  const choice={building:'二教',room:'316'};
  const before=recommend(gap,date,{...snapshot,exams:undefined},config,'balanced',date,choice);
  const after=recommend(gap,date,snapshot,config,'balanced',date,choice);
  assert.equal(before.selected.room.id,'二教-316');
  assert.ok(after.selected&&after.full.every(r=>r.room.id!=='二教-316'));
  assert.deepEqual(roomsFor(snapshot,config,'2027-01-03',true),[]);
});

test('English finals block the confirmed room on the 29th only, without a campus-wide warning',()=>{
  const examDay='2026-12-29';
  const sample={...snapshot,queries:[examDay,date].map(day=>({date:day,building:'文史',rows:[row('305')]}))};
  const [during]=roomsFor(sample,config,examDay,true);
  const [tomorrow]=roomsFor(sample,config,date,true);
  assert.equal(examWarning(sample,{date:examDay,start:minute('19:00')}),'');
  assert.equal(currentStatus(during,periods,minute('18:00')).label,'考前预留');
  assert.equal(currentStatus(during,periods,minute('19:00')).label,'考试占用');
  assert.equal(currentStatus(during,periods,minute('20:39')).label,'考后预留');
  assert.equal(covers(during,minute('20:40'),minute('21:00')),true);
  assert.equal(covers(tomorrow,minute('18:00'),minute('21:00')),true);
});

test('public exams without confirmed rooms only warn during relevant windows',()=>{
  const day='2027-01-03';
  assert.match(examWarning(snapshot,{date:day,start:840,end:1260}),/14:00–16:00、18:30–20:30 有思政课/);
  assert.equal(examWarning(snapshot,{date:day,start:480,end:810}),'');
  assert.equal(examWarning(snapshot,{date:'2026-12-31',start:1120,end:null}).includes('思政课'),true);
  assert.equal(examWarning({}, {date:day,start:840}),'');
});
