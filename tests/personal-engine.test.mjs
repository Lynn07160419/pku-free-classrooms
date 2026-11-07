import test from 'node:test';
import assert from 'node:assert/strict';
import {schoolPeriods,studyGaps,studySlots,recommend,savedStudyChoices,compareCandidates,travelMinutes,addDays} from '../site/dist/personal-engine.mjs';
import {minute,covers,roomsFor,planTransfers} from '../site/dist/engine.mjs';
import {locations} from '../site/dist/locations.mjs';

const date='2026-11-05';
const event=(start,end,building='一教')=>({date,start_time:start,end_time:end,building,place:building,title:''});
const events=[event('10:10','12:00'),event('15:10','17:00')];
const row=(room,overrides={})=>({room,cap:40,...Object.fromEntries(Array.from({length:12},(_,i)=>['c'+(i+1),''])),...overrides});
const snapshot={periods:schoolPeriods,queries:Object.keys(locations).map(building=>({date,building,rows:[row('101'),row('102',{c6:'占用'}),row('103',{c5:'占用'})]}))};
const config={buildings:Object.fromEntries(Object.keys(locations).map(b=>[b,{open:'07:00',close:'22:00'}]))};
const between=()=>studyGaps(events).find(g=>g.kind==='between');

test('continuous free intervals include noon without artificial boundaries, preserving actual classes',()=>{
 assert.deepEqual(studyGaps(events).map(g=>[g.kind,g.start,g.end]),[['between',720,910]]);
 assert.deepEqual(studyGaps([event('08:00','09:50'),event('19:40','20:30')]).map(g=>[g.start,g.end]),[[590,1180]]);
 assert.deepEqual(studyGaps([...events,event('12:59','13:01')]).map(g=>[g.start,g.end]),[[720,779],[781,910]]);
 assert.deepEqual(studyGaps([event('10:10','12:20'),event('12:40','13:00')]).map(g=>[g.kind,g.start,g.end]),[['between',740,760]]);
 assert.equal(studyGaps([events[0]]).length,0);
});

test('all buildings are ranked before the top three; distance preference changes the result',()=>{
 const gap=studyGaps([event('10:10','12:00','一教'),event('15:10','17:00','二教')]).find(g=>g.kind==='between');
 assert.equal(recommend(gap,date,snapshot,config,'previous',date).full[0].building,'一教');
 assert.equal(recommend(gap,date,snapshot,config,'next',date).full[0].building,'二教');
 const a={building:'一教',previousDistance:0,nextDistance:100},b={building:'二教',previousDistance:50,nextDistance:50};
 assert(compareCandidates(a,b,'balanced')>0);assert(compareCandidates(a,b,'previous')<0);assert(compareCandidates(a,b,'next')>0);
});

test('classroom routes reserve movement and five-minute arrival buffers, including the lunch hour',()=>{
 assert.equal(travelMinutes(0,true),3);assert.equal(travelMinutes(100),6);
 const continuous=recommend(between(),date,snapshot,config,'balanced',date).full[0];
 assert.deepEqual([continuous.start,continuous.end],[723,902]);
 const noonGap=studyGaps([events[0],event('13:00','14:50')])[0];
 const noon=recommend(noonGap,date,snapshot,config,'balanced',date).full[0];
 assert.deepEqual([noon.start,noon.end],[723,772]);
 for(const c of [continuous,noon])assert(covers(c.room,c.start,c.end));
 const tooShort=studyGaps([event('12:00','12:55'),event('13:00','14:50')])[0];
 assert.equal(recommend(tooShort,date,snapshot,config,'balanced',date).message,'暂无连续空闲教室');
});

test('missing dates/buildings, custom references and overlaps cannot produce false recommendations',()=>{
 const gap=between();
 assert.match(recommend(gap,date,{...snapshot,queries:snapshot.queries.slice(1)},config,'balanced',date).message,/完整/);
 assert.match(recommend(gap,'2026-11-09',snapshot,config,'balanced',date).message,/完整/);
 const unmapped={...gap,before:{...gap.before,building:'',place:'图书馆'}};
 assert.match(recommend(unmapped,date,snapshot,config,'balanced',date).message,/参照/);
 unmapped.before.reference_building='一教';assert(recommend(unmapped,date,snapshot,config,'balanced',date).full.length);
 const conflicted=studyGaps([...events,event('11:00','12:10')])[0];assert.match(recommend(conflicted,date,snapshot,config,'balanced',date).message,/冲突/);
 assert.equal(recommend(gap,date,snapshot,{buildings:{}},'balanced',date).full.length,0);
 assert.equal(addDays('2028-02-28',1),'2028-02-29');
});

test('no courses create an all-day slot; one course leaves two uninterrupted free intervals',()=>{
 const slots=studySlots([...events].reverse(),date,config);
 assert.deepEqual(slots.map(g=>[g.kind,g.start,g.end]),[['before',420,610],['between',720,910],['after',1020,1320]]);
 assert.equal(slots[0].before,null);assert.equal(slots.at(-1).after,null);
 assert.deepEqual(studySlots([events[0]],date,config).map(g=>[g.kind,g.start,g.end]),[['before',420,610],['after',720,1320]]);
 assert.deepEqual(studySlots([event('15:10','17:00')],date,config).map(g=>[g.kind,g.start,g.end]),[['before',420,910],['after',1020,1320]]);
 assert.deepEqual(studySlots([],date,config).map(g=>[g.kind,g.start,g.end]),[['all-day',420,1320]]);
 assert.deepEqual(studySlots([event('00:05','23:59')],date,config),[]);
 assert.deepEqual(studySlots([events[0]],date,{buildings:{}}),[]);
});

test('boundary recommendations use each building opening hours and only the adjacent class',()=>{
 const timetable=[events[0],event('15:10','17:00','二教')];
 const hours={buildings:Object.fromEntries(Object.keys(locations).map(b=>[b,{open:b==='一教'?'07:00':'07:30',close:b==='一教'?'22:30':'22:00'}]))};
 const publicData={...snapshot,queries:snapshot.queries.map(q=>({...q,rows:[row('101')]}))};
 const slots=studySlots(timetable,date,hours);
 const before=recommend(slots[0],date,publicData,hours,'previous',date);
 const after=recommend(slots.at(-1),date,publicData,hours,'next',date);
 assert.equal(before.full[0].building,'一教');assert.equal(after.full[0].building,'二教');
 assert.deepEqual([before.full[0].start,before.full[0].end],[420,602]);
 assert.deepEqual([after.full[0].start,after.full[0].end],[1023,1320]);
 for(const c of before.full){assert.equal(c.start,minute(hours.buildings[c.building].open));assert.equal(c.end+c.nextTravel+5,610);assert.equal(c.previousTravel,0);assert(covers(c.room,c.start,c.end));}
 for(const c of after.full){assert.equal(c.start,1020+c.previousTravel);assert.equal(c.end,minute(hours.buildings[c.building].close));assert.equal(c.nextTravel,0);assert(covers(c.room,c.start,c.end));}
 for(const preference of ['previous','next','balanced']){
  assert.equal(recommend(slots[0],date,publicData,hours,preference,date).full[0].building,'一教');
  assert.equal(recommend(slots.at(-1),date,publicData,hours,preference,date).full[0].building,'二教');
 }
});

test('all-day options cover opening through closing without requiring a class location',()=>{
 const hours={buildings:Object.fromEntries(Object.keys(locations).map(b=>[b,{open:b==='一教'?'07:00':'07:30',close:b==='一教'?'22:30':'22:00'}]))};
 const gap=studySlots([],date,hours)[0],r=recommend(gap,date,snapshot,hours,'balanced',date);
 assert.equal(r.full.length,3);assert.equal(r.full[0].building,'一教');assert.deepEqual([r.full[0].start,r.full[0].end],[420,1350]);
 for(const c of r.full){assert.equal(c.start,minute(hours.buildings[c.building].open));assert.equal(c.end,minute(hours.buildings[c.building].close));assert.equal(c.previousTravel+c.nextTravel,0);assert(covers(c.room,c.start,c.end));}
 const closed={...hours,overrides:[{buildings:['一教'],start_date:date,end_date:date,hours:null}]};
 assert(recommend(gap,date,snapshot,closed,'balanced',date).full.every(c=>c.building!=='一教'));
});

test('a possible transfer never substitutes for a continuously free room',()=>{
 const publicData={...snapshot,queries:snapshot.queries.map(q=>({...q,rows:q.rows.slice(1)}))};
 const gap=between();
 assert(planTransfers(roomsFor(publicData,config,date,true),780,902,5).length>0);
 for(const g of [gap,studySlots([],date,config)[0]]){
  const r=recommend(g,date,publicData,config,'balanced',date);assert.deepEqual(r.full,[]);assert.equal(r.message,'暂无连续空闲教室');assert(!r.transfers?.length);
 }
 const r=recommend(gap,date,snapshot,config,'balanced',date);
 assert.equal(r.full.length,3);assert.equal(r.message,'');assert(r.full.every(c=>c.room.room==='101'));
});

test('closed buildings, insufficient travel time, missing fields and overlapping boundary courses are excluded',()=>{
 const hours={...config,overrides:[{buildings:['一教'],start_date:date,end_date:date,hours:null}]};
 const slots=studySlots(events,date,hours);
 for(const gap of [slots[0],slots.at(-1)])assert(recommend(gap,date,snapshot,hours,'balanced',date).full.every(c=>c.building!=='一教'));
 for(const eventTimes of [['07:05','08:00'],['21:00','21:59']]){
  const gaps=studySlots([event(...eventTimes)],date,config),gap=eventTimes[0]==='07:05'?gaps[0]:gaps.at(-1);
  assert.equal(recommend(gap,date,snapshot,config,'balanced',date).message,'暂无连续空闲教室');
 }
 const gap=studySlots([],date,config)[0],incomplete=structuredClone(snapshot);delete incomplete.queries[0].rows[0].c12;
 assert.match(recommend(gap,date,incomplete,config,'balanced',date).message,/完整/);
 assert.match(recommend(gap,addDays(date,3),snapshot,config,'balanced',date).message,/完整/);
 for(const g of studySlots([event('10:10','12:00','')],date,config))assert.match(recommend(g,date,snapshot,config,'balanced',date).message,/参照/);
 for(const g of studySlots([event('10:10','12:00'),event('11:00','11:50')],date,config))assert.match(recommend(g,date,snapshot,config,'balanced',date).message,/冲突/);
});

test('a saved room stays selectable beyond the top three but never survives an occupied interval',()=>{
 const gap=studySlots([],date,config)[0],choice={building:'国关',room:'101'};
 const r=recommend(gap,date,snapshot,config,'balanced',date,choice);
 assert.equal(r.full.length,3);assert(r.full.some(c=>c.building==='国关'&&c.room.room==='101'));
 const changed=structuredClone(snapshot);changed.queries.find(q=>q.building==='国关').rows[0].c1='占用';
 assert(!recommend(gap,date,changed,config,'balanced',date,choice).full.some(c=>c.building==='国关'&&c.room.room==='101'));
});

test('one room covers the whole noon-to-afternoon break instead of choosing an occupied afternoon room at noon',()=>{
 const publicData={...snapshot,queries:snapshot.queries.map(q=>({...q,rows:[row('101',{c6:'占用'}),row('202')]}))};
 const gap=studyGaps([event('10:10','12:08','二教'),event('15:10','17:00','二教')])[0];
 const result=recommend(gap,date,publicData,config,'balanced',date);
 assert.equal(result.selected.building,'二教');assert.equal(result.selected.room.room,'202');
 assert.deepEqual([result.selected.start,result.selected.end],[731,902]);
 assert(result.full.every(c=>c.room.room==='202'&&covers(c.room,c.start,c.end)));
});

test('previously chosen rooms survive merged intervals only when they cover the entire new break',()=>{
 const gap=between(),legacy={
  [`${date}|between|780|910`]:{building:'国关',room:'101'},
  [`${date}|lunch|720|780`]:{building:'二教',room:'102'},
  '2026-11-06|between|780|910':{building:'一教',room:'103'}
 };
 const choices=savedStudyChoices(legacy,date,gap);
 assert.deepEqual(choices,[{building:'二教',room:'102'},{building:'国关',room:'101'}]);
 const result=recommend(gap,date,snapshot,config,'balanced',date,choices);
 assert.equal(result.selected.building,'国关');assert.equal(result.selected.room.room,'101');assert(result.full.includes(result.selected));
 legacy[`${date}|between|720|910`]={building:'三教',room:'101'};
 assert.deepEqual(savedStudyChoices(legacy,date,gap),[{building:'三教',room:'101'}]);
 assert.deepEqual(savedStudyChoices(legacy,date,studySlots([],date,config)[0]),[]);
});
