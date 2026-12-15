import {test} from 'node:test';
import assert from 'node:assert/strict';
import {durationText,initialRange,nextWindow,rankRooms,roomMatches,windowAt} from '../site/dist/room-choice.mjs';

const room=(building,id,start,end)=>({
  id:building+'-'+id,building,room:String(id),windows:[[start,end]]
});
const atTen={start:600,end:null};
test('search understands Chinese, full-width numbers, spacing and case',()=>{
  const lab=room('国关','C108',480,750);
  for(const term of ['国关 Ｃ１０８','c108','108号','国关-c108','国关'])assert(roomMatches(lab,term));
  assert(!roomMatches(lab,'国关 C109'));
});
test('full matches first, different buildings for long stays, no rooms lost',()=>{
  const one=room('一教',101,480,720),two=room('一教',102,480,710);
  const three=room('二教',203,450,700),short=room('三教',313,490,605);
  const unavailable=room('二教',202,650,1050);
  const rooms=[unavailable,two,short,three,one];
  const matches=new Set([one,two,three,short]);
  assert.deepEqual(rankRooms(rooms,atTen,matches),[one,three,two,short,unavailable]);
  assert.deepEqual(rankRooms(rooms,atTen,matches,{stars:new Set([two.id])}),[two,three,one,short,unavailable]);
  assert.equal(rooms[0],unavailable);
});
test('nearby ranking respects walking time and prefers walk-in over group booking',()=>{
  const distant=room('三教',305,470,1050),near=room('一教',101,480,780);
  const closeSoon=room('二教',204,550,603);
  const booking={...room('一教',402,420,1350),requiresReservation:true,windows:[],bookingWindows:[[420,1350]]};
  const rooms=[closeSoon,distant,near,booking];
  const distances=new Map([['三教',310],['一教',80],['二教',60]]);
  assert.deepEqual(rankRooms(rooms,atTen,new Set(rooms),{distances,now:true}),[near,distant,booking,closeSoon]);
  assert.deepEqual(rankRooms(rooms,atTen,new Set(rooms),{distances,now:true,stars:new Set([distant.id])}),[near,distant,booking,closeSoon]);
});
test('a saved unavailable classroom cannot hide a complete interval',()=>{
  const full=room('一教',108,550,720),partial=room('二教',202,650,800),least=room('三教',203,580,610);
  assert.deepEqual(rankRooms([least,partial,full],{start:600,end:720},new Set([full]),{stars:new Set([least.id])}),[full,partial,least]);
});
test('closed boundaries, first opening and full duration use the same windows as the result',()=>{
  const r={windows:[[420,600],[605,650],[720,780]]};
  assert.equal(windowAt(r,600),undefined);
  assert.equal(nextWindow([r],600),605);
  assert.equal(nextWindow([r],600,60),720);
  assert.equal(nextWindow([r],600,61),null);
  assert.equal(nextWindow([{windows:[],bookingWindows:[[480,1350]]}],550,120),550);
});
test('the time planner never produces a zero-length period at night',()=>{
  assert.deepEqual(initialRange({time:'00:20'},true),{tomorrow:false,start:'08:00',end:'10:00'});
  assert.deepEqual(initialRange({time:'10:45'},true),{tomorrow:false,start:'10:45',end:'12:45'});
  assert.deepEqual(initialRange({time:'21:30'},true),{tomorrow:false,start:'21:30',end:'22:30'});
  assert.deepEqual(initialRange({time:'23:59'},true),{tomorrow:true,start:'08:00',end:'10:00'});
  assert.deepEqual(initialRange({time:'23:59'},false),{tomorrow:false,start:'20:30',end:'22:30'});
  assert.equal(durationText(75),'1 小时 15 分钟');
});
