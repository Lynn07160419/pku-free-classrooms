import test from 'node:test';
import assert from 'node:assert/strict';
import {queryCoverage,hasQueryDate,queryDates,examSlots} from '../site/dist/query-dates.mjs';
import {roomsFor,currentStatus} from '../site/dist/engine.mjs';

const today='2026-12-12';
const days=Array.from({length:14},(_,i)=>({date:`2026-12-${String(i+7).padStart(2,'0')}`,states:'F'}));
const snapshot={queries:['2026-12-12','2026-12-13','2026-12-14'].map(date=>({date,building:'二教',rows:[]})),periods:[],
  reservations:{slots:[{start:'08:00',end:'08:50'}],rooms:[{building:'二教',room:'514',days}],rules:[]}};

test('reservation dates extend independently through the entire captured window',()=>{
  for(const kind of ['all','reservation']){
    const options=queryDates(snapshot,kind,today);
    assert.equal(options.length,9);assert.equal(options.at(-1).date,'2026-12-20');
    assert(options.every(option=>option.available));
    assert(hasQueryDate(snapshot,'2026-12-20',kind));
  }
  assert.equal(queryDates(snapshot,'walkin',today).length,3);
  assert(!hasQueryDate(snapshot,'2026-12-20','walkin'));
});
test('reservation-only dates render real booking rooms instead of a portal-data error',()=>{
  assert.deepEqual(queryCoverage(snapshot,'2026-12-20'),{walkin:false,reservation:true});
  const [room]=roomsFor(snapshot,{buildings:{}},'2026-12-20',true);
  assert.equal(room.id,'二教-514');assert.equal(currentStatus(room,[],480).kind,'bookable');
  assert.deepEqual(room.windows,[]);
  assert.match(queryDates(snapshot,'all',today).at(-1).label,/预约教室/);
});
test('future exam days remain accessible without inventing ordinary vacancies or touching bookings',()=>{
  const date='2026-12-19';
  const source={...snapshot,exams:{events:[[date,'14:00','16:00','二教101'],[date,'14:00','16:30','二教102'],
    [date,'14:00','16:00','理教201'],['2026-12-21','14:00','16:00','二教103']],
    warnings:[[date,'14:00','16:00','思政课'],['2026-12-17','18:30','20:30','军事理论']]}};
  assert.deepEqual(examSlots(source,date),[
    {time:'14:00–16:00',rooms:['二教101','理教201'],pending:['思政课']},
    {time:'14:00–16:30',rooms:['二教102'],pending:[]},
  ]);
  assert.deepEqual(examSlots(source,'2026-12-17'),[{time:'18:30–20:30',rooms:[],pending:['军事理论']}]);
  assert.deepEqual(examSlots(source,date,key=>key==='二教101'),[{time:'14:00–16:00',rooms:['二教101'],pending:[]}]);
  assert.deepEqual(examSlots(source,date,key=>key==='二教514'),[]);
  assert.deepEqual(examSlots(source,'2026-12-18'),[]);
  assert.deepEqual(examSlots(snapshot,date),[]);
  const ordinary=queryDates(source,'walkin',today);
  assert.deepEqual(ordinary.slice(3).map(x=>x.date),['2026-12-17',date]);
  assert.match(ordinary.at(-1).label,/仅考试/);
  assert.equal(ordinary.at(-1).shortLabel,'周六 12/19');
  assert.equal(ordinary.at(-1).available,false);
  assert.equal(hasQueryDate(source,date,'walkin'),false);
  assert.match(queryDates(source,'all',today).find(x=>x.date===date).label,/预约和考试/);
  assert.deepEqual(queryDates(source,'reservation',today),queryDates(snapshot,'reservation',today));
  assert.deepEqual(roomsFor(source,{buildings:{}},date,true),roomsFor(snapshot,{buildings:{}},date,true));
});
test('switching room types retains an out-of-range choice with an explicit unavailable state',()=>{
  const options=queryDates(snapshot,'walkin',today,'2026-12-20');
  const selected=options.find(option=>option.date==='2026-12-20');
  assert(selected);assert.equal(selected.available,false);assert.match(selected.label,/暂无数据/);
  assert.equal(queryDates(snapshot,'reservation',today,'2026-12-20').at(-1).available,true);
});
test('unknown future days never become available merely because the UI can show a date',()=>{
  assert(!hasQueryDate(snapshot,'2026-12-21'));
  const [room]=roomsFor(snapshot,{buildings:{}},'2026-12-21',true);
  assert.equal(currentStatus(room,[],480).kind,'unknown');assert.deepEqual(room.bookingWindows,[]);
  assert(!queryDates(snapshot,'reservation',today).some(o=>o.date==='2026-12-21'));
});
test('captured dates remain correct across year boundaries and without booking data',()=>{
  const source={queries:[{date:'2026-12-31'}],reservations:{rooms:[{days:[{date:'2027-01-01'},{date:'2027-01-04'}]}]}};
  assert.deepEqual(queryDates(source,'all','2026-12-31').map(o=>o.date),['2026-12-31','2027-01-01','2027-01-04']);
  assert.match(queryDates(source,'all','2026-12-31')[1].label,/明天 01\/01/);
  assert.equal(hasQueryDate({queries:[{date:today}]},today),true);
  assert.deepEqual(queryCoverage({queries:[]},today),{walkin:false,reservation:false});
});
