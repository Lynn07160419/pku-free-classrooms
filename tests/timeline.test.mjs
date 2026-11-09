import test from 'node:test';
import assert from 'node:assert/strict';
import {timelineScale,timelineSegments,timelineLabelRows} from '../site/dist/timeline.mjs';
import {roomsFor,minute} from '../site/dist/engine.mjs';
import {schoolPeriods} from '../site/dist/personal-engine.mjs';

const row={room:'101',cap:40,...Object.fromEntries(schoolPeriods.map(p=>['c'+p.period,''])),c3:'占用',c4:'占用'};
const snapshot={periods:schoolPeriods,queries:['一教','二教'].map(building=>({building,date:'2026-11-09',rows:[row]}))};
const config={buildings:{'一教':{open:'07:00',close:'22:30'},'二教':{open:'07:30',close:'22:00'}}};
const rooms=roomsFor(snapshot,config,'2026-11-09',true);

test('shared ticks include every class and building boundary, with no fixed 23:00 label',()=>{
 const scale=timelineScale(schoolPeriods,rooms);
 const expected=[...new Set([...schoolPeriods.flatMap(p=>[minute(p.start),minute(p.end)]),420,450,1320,1350])].sort((a,b)=>a-b);
 assert.deepEqual(scale.ticks,expected);assert.equal(scale.from,420);assert.equal(scale.to,1350);
 const shifted=schoolPeriods.map(p=>p.period===1?{...p,start:'08:05',end:'08:55'}:p);
 assert(timelineScale(shifted,rooms).ticks.includes(485));assert(timelineScale(shifted,rooms).ticks.includes(535));
});

test('all bars use the shared scale and retain occupied, free, closed and unknown intervals',()=>{
 const scale=timelineScale(schoolPeriods,rooms);
 for(const room of rooms) {
  const segments=timelineSegments(room,schoolPeriods,scale);
  assert.equal(segments[0].start,scale.from);assert.equal(segments.at(-1).end,scale.to);
  for(const [i,s] of segments.entries()) {
   assert(scale.ticks.includes(s.start)&&scale.ticks.includes(s.end));
   if(i)assert.equal(segments[i-1].end,s.start);
  }
  assert.deepEqual(segments.find(s=>s.kind==='occupied'),{start:610,end:720,kind:'occupied'});
 }
 assert.equal(timelineSegments(rooms[1],schoolPeriods,scale)[0].kind,'closed');
 const missing={...rooms[0],access:{kind:'unknown',hours:null},windows:[]};
 const segments=timelineSegments(missing,schoolPeriods,scale);
 assert(segments.some(s=>s.kind==='occupied'));assert(segments.some(s=>s.kind==='unknown'));
});

test('all starts and ends use two stable rows, widening on phones instead of stacking labels',()=>{
 const scale=timelineScale(schoolPeriods,rooms);
 for(const width of [254,327,375,775])for(const labelWidth of [34,68]) {
  const layout=timelineLabelRows(scale,width,scale.ticks.map(()=>labelWidth)),labels=layout.labels;
  assert(layout.width+2*layout.gutter>=width);assert(labels.every(l=>l.row===0||l.row===1));
  assert(labels.filter(l=>scale.starts.includes(l.time)).every(l=>l.row===0));
  assert(labels.filter(l=>scale.ends.includes(l.time)).every(l=>l.row===1));
  assert.deepEqual(labels.map(l=>l.time),scale.ticks);
  for(const [i,label] of labels.entries()) {
   assert(label.left>=-layout.gutter&&label.left+label.width<=layout.width+layout.gutter);
   for(const other of labels.slice(0,i).filter(l=>l.row===label.row))assert(other.left+other.width+8<=label.left);
  }
 }
});
