import test from 'node:test';
import assert from 'node:assert/strict';
import {schoolPeriods,studyGaps,studySlots,recommend,roomCapacity,capacityRange,savedStudyChoices,compareCandidates,travelMinutes,addDays} from '../site/dist/personal-engine.mjs';
import {minute,covers,roomsFor,planTransfers} from '../site/dist/engine.mjs';
import {locations} from '../site/dist/locations.mjs';
import {sportsLocations,courseLocations} from '../site/dist/course-locations.mjs';
import {distanceMeters} from '../site/dist/geo.mjs';

const date='2026-11-05';
const event=(start,end,building='一教')=>({date,start_time:start,end_time:end,building,place:building,title:''});
const events=[event('10:10','12:00'),event('15:10','17:00')];
const row=(room,overrides={})=>({room,cap:40,...Object.fromEntries(Array.from({length:12},(_,i)=>['c'+(i+1),''])),...overrides});
const snapshot={periods:schoolPeriods,queries:Object.keys(locations).map(building=>({date,building,rows:[row('101'),row('102',{c6:'占用'}),row('103',{c5:'占用'})]}))};
const config={buildings:Object.fromEntries(Object.keys(locations).map(b=>[b,{open:'07:00',close:'22:00'}]))};
const between=()=>studyGaps(events).find(g=>g.kind==='between');

test('custom study searches all rooms by building and optional floor before selecting three',()=>{
 const data=structuredClone(snapshot),building='国关';
 data.queries.find(q=>q.building===building).rows=[row('C101'),row('C201'),row('C202'),row('C203'),row('C204'),row('C301',{c5:'占用'})];
 const gap=between(),filter={building,floor:'2'};
 assert(!recommend(gap,date,data,config,'balanced',date).full.some(c=>c.room.room==='C204'));
 const custom=recommend(gap,date,data,config,'balanced',date,null,filter);
 assert.deepEqual(custom.full.map(c=>c.room.room),['C201','C202','C203']);
 assert(custom.full.every(c=>c.building===building&&covers(c.room,c.start,c.end)));
 const saved={building,room:'C204'};
 const filtered=recommend(gap,date,data,config,'balanced',date,saved,filter);
 assert.equal(filtered.selected.room.room,'C204');assert.equal(filtered.full.length,3);
 assert.equal(recommend(gap,date,data,config,'balanced',date,saved).selected.room.room,'C204');
 const allFloors=recommend(gap,date,data,config,'balanced',date,null,{building});
 assert.equal(allFloors.full[0].room.room,'C101');
 const mapped={...config,room_floors:{[building]:{C101:'2',C201:'1'}}};
 assert.equal(recommend(gap,date,data,mapped,'balanced',date,null,filter).full[0].room.room,'C101');
 const empty=recommend(gap,date,data,config,'balanced',date,null,{building,floor:'3'});
 assert.deepEqual(empty.full,[]);assert.equal(empty.message,'暂无连续空闲教室');assert.equal(empty.reason,'occupied');
 // Rooms elsewhere must not cause a false "not enough travel time" message.
 assert(recommend(gap,date,data,config,'balanced',date).full.length);
 assert(!recommend(gap,date,data,config,'balanced',date,null,{building:'邱德拔'}).full.length);
});

test('capacity ranges filter the complete inventory, including saved choices, and reject unknown seats when bounded',()=>{
 const data=structuredClone(snapshot),building='文史',gap=between();
 data.queries.find(q=>q.building===building).rows=[row('101',{cap:20}),row('102',{cap:40}),row('103',{cap:60}),row('201',{cap:100}),row('202',{cap:null}),row('203',{cap:0}),row('204',{cap:'80'}),row('205',{cap:300})];
 const run=(bounds={},choice=null)=>recommend(gap,date,data,config,'balanced',date,choice,{building,...bounds});
 assert.deepEqual(run({minSeats:60,maxSeats:100}).full.map(c=>c.room.room),['103','201','204']);
 assert.deepEqual(run({minSeats:80,maxSeats:80}).full.map(c=>c.room.room),['204']);
 assert.deepEqual(run({maxSeats:40}).full.map(c=>c.room.room),['101','102']);
 assert.deepEqual(run({minSeats:100}).full.map(c=>c.room.room),['201','205']);
 assert.notEqual(run({minSeats:60},{building,room:'101'}).selected.room.room,'101');
 assert.equal(run({}, {building,room:'202'}).selected.room.room,'202');
 assert(!run({maxSeats:100},{building,room:'202'}).full.some(c=>c.room.room==='202'));
 assert.equal(run({minSeats:500}).message,'暂无连续空闲教室');
 for(const bounds of [{minSeats:100,maxSeats:80},{minSeats:-1},{maxSeats:1.5},{minSeats:'x'}]){
  const result=run(bounds);assert.equal(result.reason,'capacity');assert.equal(result.full.length,0);
 }
 assert.deepEqual(capacityRange('',''),{min:null,max:null,error:''});
 assert.equal(roomCapacity({cap:' 40 '}),40);
 for(const cap of [null,undefined,'',0,-1,1.5,true,'未知',Infinity])assert.equal(roomCapacity({cap}),null);
});

test('custom study retains completeness, closure, conflict, short-break and travel checks',()=>{
 const filter={building:'国关',floor:'1'},gap=between();
 const source=structuredClone(snapshot);
 source.queries.find(q=>q.building==='国关').rows.forEach(room=>room.room='C'+room.room);
 const run=(g=gap,data=source,hours=config)=>recommend(g,date,data,hours,'balanced',date,null,filter);
 assert.match(run(gap,{...snapshot,queries:snapshot.queries.slice(1)}).message,/完整教室数据/);
 assert.match(run({...gap,conflict:true}).message,/时间冲突/);
 assert(!run({...gap,end:gap.start+20}).full.length);
 const closed={...config,overrides:[{buildings:['国关'],start_date:date,end_date:date,hours:null}]};
 assert.equal(run(gap,source,closed).message,'暂无连续空闲教室');
 const short={...gap,end:741,after:event('12:21','14:50')};
 assert.equal(run(short).reason,'travel');
 assert.equal(run(short).message,'课间时间不足以往返教室');
});

test('sports venues anchor course travel directly while only teaching buildings supply study rooms',()=>{
 assert.equal(Object.keys(locations).length,10);assert.equal(Object.keys(courseLocations).length,14);
 assert.deepEqual(Object.keys(sportsLocations),['邱德拔','五四体育场','第一体育馆','第二体育馆']);
 for(const venue of Object.keys(sportsLocations)) {
  const timetable=[{...events[0],building:venue,place:venue,room:'',reference_building:''},events[1]];
  const gap=studyGaps(timetable)[0],r=recommend(gap,date,snapshot,config,'previous',date);
  assert.equal(r.full.length,3);assert.equal(r.message,'');
  const nearest=Object.keys(locations).sort((a,b)=>distanceMeters(sportsLocations[venue],locations[a])-distanceMeters(sportsLocations[venue],locations[b]))[0];
  assert.equal(r.selected.building,nearest);
  for(const c of r.full) {
   assert(Object.hasOwn(locations,c.building));assert(!Object.hasOwn(sportsLocations,c.building));
   assert.equal(c.previousDistance,distanceMeters(sportsLocations[venue],locations[c.building]));
   assert.equal(c.previousTravel,travelMinutes(c.previousDistance));assert.equal(c.start,720+c.previousTravel);
  }
  const toVenue={...gap,before:events[0],after:{...events[1],building:venue,place:venue,room:''}};
  const next=recommend(toVenue,date,snapshot,config,'next',date).selected;
  assert.equal(next.building,nearest);assert.equal(next.nextRoom,false);
  assert.equal(next.nextDistance,distanceMeters(locations[next.building],sportsLocations[venue]));
  assert.equal(next.end,910-next.nextTravel-5);
 }
});

test('continuous free intervals include noon without artificial boundaries, preserving actual classes',()=>{
 assert.deepEqual(studyGaps(events).map(g=>[g.kind,g.start,g.end]),[['between',720,910]]);
 assert.deepEqual(studyGaps([event('08:00','09:50'),event('19:40','20:30')]).map(g=>[g.start,g.end]),[[590,1180]]);
 assert.deepEqual(studyGaps([...events,event('12:59','13:01')]).map(g=>[g.start,g.end]),[[720,779],[781,910]]);
 assert.deepEqual(studyGaps([event('10:10','12:20'),event('12:40','13:00')]),[]);
 assert.equal(studyGaps([events[0]]).length,0);
});

test('all buildings are ranked before the top three; distance preference changes the result',()=>{
 const gap=studyGaps([event('10:10','12:00','一教'),event('15:10','17:00','二教')]).find(g=>g.kind==='between');
 assert.equal(recommend(gap,date,snapshot,config,'previous',date).full[0].building,'一教');
 assert.equal(recommend(gap,date,snapshot,config,'next',date).full[0].building,'二教');
 const a={building:'一教',previousDistance:0,nextDistance:100},b={building:'二教',previousDistance:50,nextDistance:50};
 assert(compareCandidates(a,b,'balanced')>0);assert(compareCandidates(a,b,'previous')<0);assert(compareCandidates(a,b,'next')>0);
});

test('nearest-class preferences rank same floor, nearby floors, other same-building rooms, then nearby buildings with low floors first',()=>{
 const course={...event('15:10','17:00'),room:'403'};
 const gap={...between(),after:course};
 const publicData={...snapshot,queries:snapshot.queries.map(q=>({...q,rows:['601','101','501','301','405','研讨室'].map(n=>row(n))}))};
 let r=recommend(gap,date,publicData,config,'next',date);
 assert.deepEqual(r.full.map(c=>[c.building,c.room.room]),[['一教','405'],['一教','301'],['一教','501']]);
 const own=publicData.queries.find(q=>q.building==='一教');
 own.rows.find(r=>r.room==='405').c6='占用';
 r=recommend(gap,date,publicData,config,'next',date);
 assert.deepEqual(r.full.map(c=>c.room.room),['301','501','601']);
 own.rows=own.rows.filter(r=>r.room==='研讨室');
 r=recommend(gap,date,publicData,config,'next',date);
 assert.equal(r.full[0].building,'一教');assert.equal(r.full[0].room.room,'研讨室');
 own.rows[0].c6='占用';
 r=recommend(gap,date,publicData,config,'next',date);
 assert(r.full.every(c=>c.building!=='一教'));assert.equal(new Set(r.full.map(c=>c.building)).size,1);
 assert.deepEqual(r.full.map(c=>c.room.room),['101','301','405']);
 const previousGap={...between(),before:{...events[0],room:'403'}};
 own.rows=['101','301','405','501'].map(n=>row(n));
 assert.deepEqual(recommend(previousGap,date,publicData,config,'previous',date).full.map(c=>c.room.room),['405','301','501']);
});

test('floor ranking respects verified mappings, C-prefixed rooms, unknown rooms and custom reference buildings',()=>{
 const gap={...between(),after:{...events[1],room:'403'}};
 const publicData={...snapshot,queries:snapshot.queries.map(q=>({...q,rows:['101','405','501'].map(n=>row(n))}))};
 const mapped={...config,room_floors:{'一教':{'403':'4','405':'1','501':'4'}}};
 assert.equal(recommend(gap,date,publicData,mapped,'next',date).selected.room.room,'501');
 const reference={...gap,after:{...gap.after,building:'',place:'其他地点',reference_building:'一教'}};
 assert.equal(recommend(reference,date,publicData,config,'next',date).selected.room.room,'101');
 publicData.queries.find(q=>q.building==='国关').rows=['C101','C201','C301','不详'].map(n=>row(n));
 const cRoom={...gap,after:{...gap.after,building:'国关',room:'C203'}};
 assert.deepEqual(recommend(cRoom,date,publicData,config,'next',date).full.map(c=>c.room.room),['C201','C101','C301']);
 const unknown={...gap,after:{...gap.after,room:'不详'}};
 assert.equal(recommend(unknown,date,publicData,config,'next',date).selected.room.room,'101');
});

test('balanced same-building routes consider both course floors; one-sided slots use their only class',()=>{
 const timetable=[{...events[0],room:'201'},{...events[1],room:'401'}];
 const publicData={...snapshot,queries:snapshot.queries.map(q=>({...q,rows:['101','203','303','403','501'].map(n=>row(n))}))};
 const gaps=studySlots(timetable,date,config),gap=gaps.find(g=>g.kind==='between');
 assert.equal(recommend(gap,date,publicData,config,'balanced',date).selected.room.room,'303');
 assert.equal(recommend(gap,date,publicData,config,'previous',date).selected.room.room,'203');
 assert.equal(recommend(gap,date,publicData,config,'next',date).selected.room.room,'403');
 assert.equal(recommend(gaps[0],date,publicData,config,'previous',date).selected.room.room,'203');
 assert.equal(recommend(gaps.at(-1),date,publicData,config,'next',date).selected.room.room,'403');
});

test('classroom routes reserve movement and five-minute arrival buffers, including the lunch hour',()=>{
 assert.equal(travelMinutes(0,true),3);assert.equal(travelMinutes(100),6);
 const continuous=recommend(between(),date,snapshot,config,'balanced',date).full[0];
 assert.deepEqual([continuous.start,continuous.end],[723,902]);
 const noonGap=studyGaps([events[0],event('13:00','14:50')])[0];
 const noon=recommend(noonGap,date,snapshot,config,'balanced',date).full[0];
 assert.deepEqual([noon.start,noon.end],[723,772]);
 for(const c of [continuous,noon])assert(covers(c.room,c.start,c.end));
 assert.deepEqual(studyGaps([event('12:00','12:55'),event('13:00','14:50')]),[]);
});

test('evening breaks keep the previous and next classrooms in the first choices, with no same-room movement',()=>{
 const timetable=[{...event('17:10','18:00','一教'),room:'103'},{...event('18:40','20:30','二教'),room:'102'}];
 const gap=studyGaps(timetable)[0];
 for(const preference of ['balanced','previous','next']) {
  const r=recommend(gap,date,snapshot,config,preference,date);
  const previous=r.full.find(c=>c.building==='一教'&&c.room.room==='103');
  const next=r.full.find(c=>c.building==='二教'&&c.room.room==='102');
  assert(previous&&next);assert.equal(previous.start,1080);assert.equal(previous.previousTravel,0);
  assert.equal(next.end,1120);assert.equal(next.nextTravel,0);
  if(preference==='previous')assert.equal(r.selected,previous);
  if(preference==='next')assert.equal(r.selected,next);
  assert(r.full.every(c=>c.end>c.start&&covers(c.room,c.start,c.end)));
 }
 const same={...gap,after:{...timetable[1],building:'一教',room:'103'}};
 const r=recommend(same,date,snapshot,config,'balanced',date);
 assert.equal(r.selected.room.room,'103');assert.deepEqual([r.selected.start,r.selected.end],[1080,1120]);
 assert.equal(r.selected.previousTravel+r.selected.nextTravel,0);
});

test('familiar classrooms must still be free; impossible travel is not reported as no empty classroom',()=>{
 const gap=studyGaps([{...event('17:10','18:00'),room:'103'},{...event('18:40','20:30','二教'),room:'102'}])[0];
 const publicData=structuredClone(snapshot);
 publicData.queries.find(q=>q.building==='一教').rows.find(r=>r.room==='103').c10='占用';
 const longer={...gap,end:1140,after:{...gap.after,start_time:'19:00'}};
 assert(!recommend(longer,date,publicData,config,'previous',date).full.some(c=>c.building==='一教'&&c.room.room==='103'));
 const distant=studyGaps([event('17:10','18:00','政管'),event('18:21','19:30','国关')])[0];
 const r=recommend(distant,date,snapshot,config,'balanced',date);
 assert.equal(r.full.length,0);assert.equal(r.reason,'travel');assert.equal(r.message,'课间时间不足以往返教室');
});

test('only the next classroom skips the arrival buffer, and it must stay free until the class starts',()=>{
 const timetable=[{...event('17:10','18:00'),room:'103'},{...event('18:40','20:30','二教'),room:'102'}];
 const gap=studyGaps(timetable)[0],publicData=structuredClone(snapshot);
 publicData.queries.find(q=>q.building==='二教').rows.find(r=>r.room==='102').c10='占用';
 const r=recommend(gap,date,publicData,config,'balanced',date,{building:'二教',room:'102'});
 assert.equal(r.selected.room.room,'102');assert.equal(r.selected.end,1120);
 const neighbor=recommend(gap,date,publicData,config,'balanced',date,{building:'二教',room:'101'}).selected;
 assert.equal(neighbor.nextRoom,false);assert.equal(neighbor.nextTravel,3);assert.equal(neighbor.end,1112);
 const shifted={...gap,end:1124,after:{...gap.after,start_time:'18:44'}};
 assert(!recommend(shifted,date,publicData,config,'next',date).full.some(c=>c.nextRoom));
 const earlyClosing={...config,buildings:{...config.buildings,'二教':{open:'07:00',close:'18:30'}}};
 assert.equal(recommend(gap,date,publicData,earlyClosing,'next',date).selected.end,1110);
});

test('study before the first class can run up to class time in that same classroom',()=>{
 const course={...event('10:10','12:00'),room:'101'},publicData=structuredClone(snapshot);
 publicData.queries.find(q=>q.building==='一教').rows.find(r=>r.room==='101').c3='占用';
 const gap=studySlots([course],date,config).find(g=>g.kind==='before');
 const r=recommend(gap,date,publicData,config,'balanced',date);
 assert.equal(r.selected.room.room,'101');assert.deepEqual([r.selected.start,r.selected.end],[420,610]);
 assert(r.full.filter(c=>!c.nextRoom).every(c=>c.end===610-c.nextTravel-5));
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
  const gaps=studySlots([event(...eventTimes)],date,config),kind=eventTimes[0]==='07:05'?'before':'after';
  assert(!gaps.some(g=>g.kind===kind));
 }
 const gap=studySlots([],date,config)[0],incomplete=structuredClone(snapshot);delete incomplete.queries[0].rows[0].c12;
 assert.match(recommend(gap,date,incomplete,config,'balanced',date).message,/完整/);
 assert.match(recommend(gap,addDays(date,3),snapshot,config,'balanced',date).message,/完整/);
 for(const g of studySlots([event('10:10','12:00','')],date,config))assert.match(recommend(g,date,snapshot,config,'balanced',date).message,/参照/);
 for(const g of studySlots([event('10:10','12:00'),event('11:00','11:50')],date,config))assert.match(recommend(g,date,snapshot,config,'balanced',date).message,/冲突/);
});

test('breaks of twenty minutes or less stay blank, including opening and closing edges',()=>{
 for(const minutes of [10,19,20]) {
  assert.deepEqual(studyGaps([event('10:10','12:00'),event(`12:${minutes}`,'13:00')]),[]);
  const slots=studySlots([event('07:20','21:40')],date,config);
  assert.deepEqual(slots,[]);
 }
 assert.equal(studyGaps([event('10:10','12:00'),event('12:21','13:00')]).length,1);
 assert.equal(studySlots([event('07:21','21:39')],date,config).length,2);
});

test('twenty-minute rule applies to the original break, not to the remaining time after travel',()=>{
 for(const [nextTime,duration] of [['12:31',20],['12:32',21]]) {
  const gap=studyGaps([event('10:10','12:00'),event(nextTime,'13:00')])[0];
  const r=recommend(gap,date,snapshot,config,'balanced',date);
  assert(r.full.length);assert.equal(r.selected.end-r.selected.start,duration);
  assert(r.full.every(c=>c.end>c.start));
 }
 for(const [start,end,kind,available] of [
  ['07:28','08:00','before',true],['07:29','08:00','before',true],
  ['21:00','21:37','after',true],['21:00','21:36','after',true]
 ]) {
  const gap=studySlots([event(start,end)],date,config).find(g=>g.kind===kind);
  const r=recommend(gap,date,snapshot,config,'balanced',date);
  assert.equal(Boolean(r.full.length),available);
  assert(r.full.every(c=>c.end>c.start));
 }
 const shortHours={buildings:Object.fromEntries(Object.keys(locations).map(b=>[b,{open:'12:00',close:'12:20'}]))};
 assert.deepEqual(studySlots([],date,shortHours),[]);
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
