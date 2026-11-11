import test from 'node:test';
import assert from 'node:assert/strict';
import {timelineScale,timelineSegments,timelineHorizontalLayout,timelineOffset} from '../site/dist/timeline.mjs';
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

test('persistent labels use endpoints and selected period identities without changing the scale',()=>{
 const scale=timelineScale(schoolPeriods,rooms);
 assert.deepEqual(scale.labelTimes,[420,480,610,780,910,1120,1350]);
 assert.deepEqual(timelineScale(schoolPeriods,[rooms[1]]).labelTimes,[450,480,610,780,910,1120,1320]);
 const shifted=schoolPeriods.map(p=>p.period===3?{...p,start:'10:15'}:p).reverse();
 assert.deepEqual(timelineScale(shifted,rooms).labelTimes,[420,480,615,780,910,1120,1350]);
 const missing=timelineScale(schoolPeriods.filter(p=>p.period!==3),rooms);
 assert(!missing.labelTimes.includes(610));assert(missing.ticks.includes(610));
 const sameOpening=timelineScale(schoolPeriods,[{...rooms[0],access:{hours:{open:'08:00',close:'22:00'}},windows:[]}]);
 assert.deepEqual(sameOpening.labelTimes,[480,610,780,910,1120,1320]);
 assert.deepEqual(timelineHorizontalLayout(scale).labels.map(x=>x.time),scale.ticks);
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

test('horizontal intervals keep endpoint labels apart, including enlarged text',()=>{
 const scale=timelineScale(schoolPeriods,rooms);
 for(const size of [1,1.5,2]) {
  const layout=timelineHorizontalLayout(scale,size);
  assert.deepEqual(layout.labels.map(l=>l.time),scale.ticks);
  assert.equal(layout.labels[0].x,0);assert.equal(layout.labels.at(-1).x,layout.width);
  for(let i=1;i<layout.labels.length;i++)assert(layout.labels[i].x-layout.labels[i-1].x>=48*size);
  for(const label of layout.labels)assert.equal(timelineOffset(layout,label.time),label.x);
  const before=layout.labels.find(l=>l.time===610),after=layout.labels.find(l=>l.time===660);
  assert.equal(timelineOffset(layout,635),(before.x+after.x)/2);
  assert.equal(timelineOffset(layout,0),0);assert.equal(timelineOffset(layout,1440),layout.width);
 }
});

test('wide displays expand one shared horizontal scale without shifting boundaries independently',()=>{
 const scale=timelineScale(schoolPeriods,rooms),base=timelineHorizontalLayout(scale),wide=timelineHorizontalLayout(scale,1,base.width*1.5);
 assert.equal(wide.width,base.width*1.5);
 base.labels.forEach((label,i)=>assert.equal(wide.labels[i].x,label.x*1.5));
});

test('phone scales reserve space for persistent labels while keeping short breaks compact',()=>{
 const scale=timelineScale(schoolPeriods,rooms);
 for(const size of [1,2]){
  const full=timelineHorizontalLayout(scale,size),compact=timelineHorizontalLayout(scale,size,0,true);
  assert(compact.width<full.width*.6,'Phones need substantially less horizontal scrolling');
  assert.deepEqual(compact.labels.map(l=>l.time),scale.ticks);
  const anchors=compact.labels.filter(l=>scale.labelTimes.includes(l.time));
  for(let i=1;i<anchors.length;i++)assert(anchors[i].x-anchors[i-1].x>=48*size-.001);
  for(let i=1;i<compact.labels.length;i++)assert(compact.labels[i].x>compact.labels[i-1].x);
  for(const label of compact.labels)assert.equal(timelineOffset(compact,label.time),label.x);
  const a=timelineOffset(compact,530),b=timelineOffset(compact,540);
  assert(b-a<10*size,'A ten-minute break must not occupy a full label-width column');
  assert.equal(timelineOffset(compact,535),(a+b)/2);
 }
});
