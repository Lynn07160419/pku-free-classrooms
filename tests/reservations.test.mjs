import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {roomsFor,currentStatus,covers,planTransfers,clock} from '../site/dist/engine.mjs';
import {reservationMatches,reservationSummary} from '../site/dist/reservation-engine.mjs';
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

test('reservation inventory replaces portal duplicates including their capacity and floor',()=>{
  const s=snapshot(),before=roomsFor(source,config,date,true),after=roomsFor(s,config,date,true);
  assert.equal(after.filter(r=>r.id==='二教-514').length,1);
  assert.equal(after.length,before.length+(before.some(r=>r.id==='二教-514')?0:1));
  assert.equal(booked(s).cap,10);
  assert.deepEqual(floorInfo(booked(s),config),{key:'5',inferred:false});
  assert(matchesCapacity(booked(s),capacityRange('5','10')));
  assert(!matchesCapacity(booked(s),capacityRange('20','')));
});
test('only explicit free slots qualify; breaks and unavailable are never reservations',()=>{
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
