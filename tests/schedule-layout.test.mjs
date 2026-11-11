import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleWindow,scheduleLanes,schedulePosition} from '../site/dist/my/schedule-layout.mjs';
const event=(id,start_time,end_time)=>({id,start_time,end_time});

test('visible events determine an hour-aligned axis, including early and late custom classes',()=>{
  assert.deepEqual(scheduleWindow([]),{start:480,end:1080});
  assert.deepEqual(scheduleWindow([event('a','10:10','12:00'),event('b','15:10','17:00')]),{start:540,end:1080});
  assert.deepEqual(scheduleWindow([event('a','00:05','00:10'),event('b','23:40','23:59')]),{start:0,end:1440});
});
test('overlapping courses get distinct lanes across a connected overlap group',()=>{
  const courses=[event('a','09:00','10:30'),event('b','09:30','11:00'),event('c','10:30','11:30'),event('d','11:30','12:00')];
  const placed=scheduleLanes(courses);
  assert.deepEqual(placed.map(x=>[x.event.id,x.lane,x.columns]),[['a',0,2],['b',1,2],['c',0,2],['d',0,1]]);
  for(const a of placed)for(const b of placed)if(a!==b&&a.start<b.end&&b.start<a.end)assert.notEqual(a.lane,b.lane);
});
test('touching courses share a lane; tiny custom events remain reachable and do not cover the next',()=>{
  assert.deepEqual(scheduleLanes([event('a','08:00','08:50'),event('b','08:50','09:40')]).map(x=>x.columns),[1,1]);
  const tiny=scheduleLanes([event('a','08:00','08:01'),event('b','08:05','08:30')]);
  assert.deepEqual(tiny.map(x=>[x.lane,x.columns]),[[0,2],[1,2]]);
});

test('a denser phone scale keeps tiny courses in separate lanes for their visible minimum',()=>{
 const minimum=18/.6;
 const placed=scheduleLanes([event('a','08:00','08:01'),event('b','08:25','08:50')],minimum);
 assert.deepEqual(placed.map(x=>[x.lane,x.columns]),[[0,2],[1,2]]);
 const position=schedulePosition(480,481,{start:420,end:1080},minimum);
 assert.equal(position.height/100*660*.6,18);
});
test('events and study gaps use the same minute scale and stay within the axis',()=>{
  const window={start:540,end:1080};
  assert.deepEqual(schedulePosition(780,890,window),{top:240/540*100,height:110/540*100});
  const tiny=schedulePosition(1079,1080,window);
  assert.equal(tiny.top+tiny.height,100);
});
test('boundary study intervals extend the axis to opening and closing, without adding an extra hour',()=>{
 const window=scheduleWindow([event('a','10:10','12:00'),event('b','15:10','17:00')],[{start:420,end:602},{start:1023,end:1350}]);
 assert.deepEqual(window,{start:420,end:1380});
 const tiny=schedulePosition(420,425,window,0);
 assert.equal(tiny.height,5/960*100);
});

test('today includes the live clock before and after scheduled activities',()=>{
 const courses=[event('a','10:10','12:00')];
 assert.equal(scheduleWindow(courses,[],0).start,0);
 assert.equal(scheduleWindow(courses,[],23*60+59).end,1440);
 assert.deepEqual(scheduleWindow(courses,[],660),scheduleWindow(courses));
 assert.equal(scheduleWindow([],[],1080).end,1140);
});
