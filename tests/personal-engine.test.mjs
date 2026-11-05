import test from 'node:test';
import assert from 'node:assert/strict';
import {schoolPeriods,studyGaps,recommend,compareCandidates,travelMinutes,addDays} from '../site/dist/personal-engine.mjs';
import {locations} from '../site/dist/locations.mjs';

const date='2026-11-05';
const event=(start,end,building='一教')=>({date,start_time:start,end_time:end,building,place:building,title:''});
const events=[event('10:10','12:00'),event('15:10','17:00')];
const row=(room,overrides={})=>({room,cap:40,...Object.fromEntries(Array.from({length:12},(_,i)=>['c'+(i+1),''])),...overrides});
const snapshot={periods:schoolPeriods,queries:Object.keys(locations).map(building=>({date,building,rows:[row('101'),row('102',{c6:'占用'}),row('103',{c5:'占用'})]}))};
const config={buildings:Object.fromEntries(Object.keys(locations).map(b=>[b,{open:'07:00',close:'22:00'}]))};

test('3-4 to 7-8 yields exactly 5-6, without lunch',()=>{
 const gaps=studyGaps(events);assert.equal(gaps.length,1);
 assert.deepEqual([gaps[0].start,gaps[0].end,gaps[0].periods],[780,890,[5,6]]);
});
test('lunch and dinner split; partially occupied class periods are excluded',()=>{
 const gaps=studyGaps([event('08:00','09:50'),event('19:40','20:30')]);
 assert.deepEqual(gaps.map(g=>g.periods),[[3,4],[5,6,7,8,9],[10]]);
 const partial=studyGaps([...events,event('12:59','13:01')]);
 assert.deepEqual(partial.map(g=>g.periods),[[6]]);
 assert.equal(studyGaps([events[0]]).length,0);
});
test('full and transfer options coexist, with fixed five-minute transfer gaps',()=>{
 const r=recommend(studyGaps(events)[0],date,snapshot,config,'balanced',date);
 assert.equal(r.full.length,3);assert(r.transfers.length>0);assert.equal(r.full[0].building,'一教');
 for(const p of r.transfers){assert(p.sessions.length>=2);assert.equal(p.sessions[0].start,780);assert.equal(p.sessions.at(-1).end,890);
  for(let i=1;i<p.sessions.length;i++)assert.equal(p.sessions[i].start-p.sessions[i-1].end,5);
 }
});
test('all candidates ranked before the top three; preference actually changes closest options',()=>{
 const gap=studyGaps([event('10:10','12:00','一教'),event('15:10','17:00','二教')])[0];
 assert.equal(recommend(gap,date,snapshot,config,'previous',date).full[0].building,'一教');
 assert.equal(recommend(gap,date,snapshot,config,'next',date).full[0].building,'二教');
 const a={building:'一教',previousDistance:0,nextDistance:100},b={building:'二教',previousDistance:50,nextDistance:50};
 assert(compareCandidates(a,b,'balanced')>0);assert(compareCandidates(a,b,'previous')<0);assert(compareCandidates(a,b,'next')>0);
});
test('travel uses explicit rule and candidates do not shorten the interval',()=>{
 assert.equal(travelMinutes(0,true),3);assert.equal(travelMinutes(100),6);
 const gap=studyGaps([event('12:00','12:59'),events[1]])[0];
 const r=recommend(gap,date,snapshot,config,'balanced',date);assert.equal(r.full.length,0);assert.equal(r.transfers.length,0);assert.match(r.message,/不足/);
 const next=studyGaps([events[0],event('14:55','17:00')])[0];
 assert.equal(recommend(next,date,snapshot,config,'balanced',date).full.length,0);
});
test('missing dates/buildings, custom reference, overlaps, and opening hours are respected',()=>{
 const gap=studyGaps(events)[0];
 assert.match(recommend(gap,date,{...snapshot,queries:snapshot.queries.slice(1)},config,'balanced',date).message,/完整/);
 assert.match(recommend(gap,'2026-11-09',snapshot,config,'balanced',date).message,/完整/);
 const unmapped={...gap,before:{...gap.before,building:'',place:'图书馆'}};
 assert.match(recommend(unmapped,date,snapshot,config,'balanced',date).message,/参照/);
 unmapped.before.reference_building='一教';assert(recommend(unmapped,date,snapshot,config,'balanced',date).full.length);
 const conflicted=studyGaps([...events,event('11:00','12:10')])[0];assert.match(recommend(conflicted,date,snapshot,config,'balanced',date).message,/冲突/);
 assert.equal(recommend(gap,date,snapshot,{buildings:{}},'balanced',date).full.length,0);
 assert.equal(addDays('2028-02-28',1),'2028-02-29');
});
