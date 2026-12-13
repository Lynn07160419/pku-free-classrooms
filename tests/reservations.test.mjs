import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {roomsFor,currentStatus,covers,planTransfers,clock} from '../site/dist/engine.mjs';
import {reservationMatches,reservationPeriods,reservationSpans,reservationSummary} from '../site/dist/reservation-engine.mjs';
import {timelineScale,timelineSegments} from '../site/dist/timeline.mjs';
import {prepareStudyDay} from '../site/dist/personal-engine.mjs';
import {floorInfo} from '../site/dist/floors.mjs';
import {matchesCapacity,capacityRange} from '../site/dist/capacity.mjs';
const read=p=>JSON.parse(fs.readFileSync(new URL(p,import.meta.url)));
const config=read('../config/opening_hours.json');
const source=read('./fixtures/2026-09-28_100728/snapshot.json');
const date='2026-09-28';
const capture={fetched_at:date+'T07:00:00+08:00',slots:[{start:'08:00',end:'08:50'},{start:'09:00',end:'09:50'},{start:'21:40',end:'22:30'}],rules:[],rooms:[{building:'二教',room:'514',cap:10,floor:5,minimum_people:3,days:[{date,states:'FRU'}]}]};
const snapshot=()=>({...structuredClone(source),reservations:structuredClone(capture)});
const booked=s=>roomsFor(s,config,date,true).find(r=>r.id==='二教-514');
const slots=read('../config/reservation_rooms.json').slots;
function withStates(states){
  const s=snapshot();
  s.reservations.slots=slots;
  s.reservations.rooms[0].days[0].states=states;
  return booked(s);
}

test('reservation inventory replaces portal duplicates including their capacity and floor',()=>{
  const s=snapshot(),before=roomsFor(source,config,date,true),after=roomsFor(s,config,date,true);
  assert.equal(after.filter(r=>r.id==='二教-514').length,1);
  assert.equal(after.length,before.length+(before.some(r=>r.id==='二教-514')?0:1));
  assert.equal(booked(s).cap,10);
  assert.deepEqual(floorInfo(booked(s),config),{key:'5',inferred:false});
  assert(matchesCapacity(booked(s),capacityRange('5','10')));
  assert(!matchesCapacity(booked(s),capacityRange('20','')));
});
test('a break between different statuses is not bookable',()=>{
  const r=booked(snapshot());
  assert.equal(currentStatus(r,source.periods,480).kind,'bookable');
  assert.equal(currentStatus(r,source.periods,540).kind,'reserved');
  assert.equal(currentStatus(r,source.periods,1300).kind,'unavailable');
  assert.equal(currentStatus(r,source.periods,535).kind,'unavailable');
  assert(reservationMatches(r,480,530));
  assert(!reservationMatches(r,480,590));
  assert(!reservationMatches(r,530));
  assert.equal(reservationSummary(r,480,590,clock).kind,'unavailable');
});
test('the detail view retains every source period even when the availability is continuous',()=>{
  for(const states of ['F'.repeat(13),'UFRRRRFFFFFFF','R'.repeat(13)]){
    const periods=reservationPeriods(slots,states);
    assert.deepEqual(periods,slots.map(({start,end},i)=>({start,end,state:states[i]})));
    assert.equal(periods.length,13);
  }
  for(const states of [undefined,'','F'.repeat(12),'FFFFFF?FFFFFF']){
    assert.deepEqual(reservationPeriods(slots,states),[]);
  }
});
test('a fully bookable day covers short breaks, lunch and dinner without altering the original periods',()=>{
  const states='F'.repeat(13),before=structuredClone(slots),r=withStates(states);
  assert.deepEqual(reservationSpans(slots,states),[{start:'08:00',end:'22:30',state:'F'}]);
  assert.deepEqual(slots,before);
  assert.deepEqual(r.bookingWindows,[[480,1350]]);
  assert(reservationMatches(r,480,1350));
  assert(!reservationMatches(r,479));
  assert(!reservationMatches(r,1350));
  assert(!reservationMatches(r,480,1351));
  for(const time of [535,600,750,1100]){
    const status=currentStatus(r,source.periods,time);
    assert.equal(status.kind,'bookable');
    assert.equal(status.until,1350);
    assert(reservationMatches(r,time,1350));
    assert.match(reservationSummary(r,time,1350,clock).sub,/可预约至 22:30/);
  }
  const scale=timelineScale(source.periods,[r]);
  assert(scale.ticks.includes(1300));
  assert.deepEqual(timelineSegments(r,source.periods,scale).filter(s=>s.kind==='bookable'),
    [{start:480,end:1350,kind:'bookable'}]);
});
test('reserved and unavailable periods split runs even when their neighbours are bookable',()=>{
  for(const state of ['R','U']){
    const states='FF'+state.repeat(4)+'F'.repeat(7),r=withStates(states);
    assert.deepEqual(reservationSpans(slots,states),[
      {start:'08:00',end:'09:50',state:'F'},
      {start:'10:10',end:'14:50',state},
      {start:'15:10',end:'22:30',state:'F'}
    ]);
    assert.deepEqual(r.bookingWindows,[[480,590],[910,1350]]);
    assert(reservationMatches(r,480,590));
    assert(!reservationMatches(r,590));
    assert(!reservationMatches(r,480,1350));
    assert(!reservationMatches(r,750));
    assert(!reservationMatches(r,900));
    assert(reservationMatches(r,910,1350));
    const partial=reservationSummary(r,535,630,clock);
    assert.equal(partial.kind,'unavailable');
    assert.equal(partial.sub,'仅可预约至 09:50');
    assert.equal(reservationSummary(r,600,null,clock).sub,'下一可约 15:10–22:30');
  }
});
test('incomplete or unknown periods do not create an apparent continuous window',()=>{
  for(const states of ['F'.repeat(12),'FFFFFF?FFFFFF']){
    const r=withStates(states);
    assert.deepEqual(r.bookingWindows,[]);
    assert.equal(currentStatus(r,source.periods,535).kind,'unknown');
  }
});
test('uncaptured date and missing capture retain reservation-only identity without free windows',()=>{
  const s=snapshot();s.reservations.rooms[0].days=[];
  const r=booked(s);assert(r.requiresReservation);assert.equal(currentStatus(r,source.periods,480).kind,'unknown');
  assert.deepEqual(r.windows,[]);assert.deepEqual(r.bookingWindows,[]);assert(!reservationMatches(r,480));
  assert(!covers(r,480,490));
});
test('booking rooms cannot enter automatic study recommendations or transfer routes',()=>{
  const s=snapshot(),r=booked(s);
  assert(!prepareStudyDay(date,s,config,date).rooms.some(r=>r.id==='二教-514'));
  assert(!covers(r,480,500));
  // Even a caller accidentally supplying walk-in windows cannot plan this room.
  const a={...r,windows:[[480,500]]},b={...r,id:'other',room:'other',requiresReservation:false,windows:[[500,530]]};
  assert.deepEqual(planTransfers([a,b],480,530,0),[]);
});
test('timeline includes the final booking slot and preserves non-bookable states',()=>{
  const r=booked(snapshot()),scale=timelineScale(source.periods,[r]);
  assert(scale.ticks.includes(1300));assert(scale.ticks.includes(1350));
  const segments=timelineSegments(r,source.periods,scale);
  assert(segments.some(s=>s.start===480&&s.end===530&&s.kind==='bookable'));
  assert(segments.some(s=>s.start<=1300&&s.end>=1350&&s.kind==='unavailable'));
});
test('complete captured inventory covers all 25 rooms with explicit booking requirements',()=>{
  const catalog=read('../config/reservation_rooms.json');
  const rooms=roomsFor({...source,reservations:catalog},config,date,true).filter(r=>r.requiresReservation);
  assert.equal(rooms.length,25);
  assert.deepEqual(Object.fromEntries(['二教','四教','地学'].map(b=>[b,rooms.filter(r=>r.building===b).length])),{'二教':10,'四教':7,'地学':8});
  assert(rooms.every(r=>r.minimum_people===3&&!r.windows.length&&!r.bookingWindows.length));
});
