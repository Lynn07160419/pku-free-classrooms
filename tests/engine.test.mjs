import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {minute,opening,freeWindows,currentStatus,roomsFor,covers,planTransfers} from '../site/dist/engine.mjs';
const config=JSON.parse(fs.readFileSync(new URL('../config/opening_hours.json',import.meta.url)));
const snapshot=JSON.parse(fs.readFileSync(new URL('../tests/fixtures/2026-09-28_100728/snapshot.json',import.meta.url)));
const periods=snapshot.periods,access=opening(config,'一教','2026-09-28');
const row=Object.fromEntries(Array.from({length:12},(_,i)=>['c'+(i+1),'']));
const fake=(id,windows,building='一教',floor=null)=>({id,room:id,windows,building,floor});
function verifyPlan(p,start,end,buffer){assert.equal(p.sessions[0].start,start);assert.equal(p.sessions.at(-1).end,end);p.sessions.forEach((s,i)=>{assert(s.start<s.end);assert(covers(s.room,s.start,s.end));if(i)assert.equal(s.start-p.sessions[i-1].end,buffer);assert.equal(s.room.building,p.building);});}
test('opening boundaries, free until close, unknown buildings',()=>{const windows=freeWindows(row,periods,access,true);assert.deepEqual(windows,[[420,1350]]);const room={...row,windows,access};assert.equal(currentStatus(room,periods,419).kind,'closed');assert.equal(currentStatus(room,periods,420).kind,'free');assert.equal(currentStatus(room,periods,1350).kind,'closed');assert.deepEqual(freeWindows(row,periods,opening(config,'未知教学楼','2026-09-28'),true),[]);});
test('consecutive courses bridge short breaks without swallowing lunch',()=>{const r={...row,c3:'占用',c4:'占用',c5:'占用'};assert.deepEqual(freeWindows(r,periods,access,true),[[420,610],[720,780],[830,1350]]);assert.equal(currentStatus({...r,access,windows:freeWindows(r,periods,access,true)},periods,665).kind,'occupied');});
test('strict mode excludes breaks and missing fields',()=>{const r={...row};delete r.c1;assert(!freeWindows(r,periods,access,false).some(([a,b])=>a<=480&&b>480));assert(!freeWindows(row,periods,access,false).some(([a,b])=>a<=535&&b>535));assert(!freeWindows(r,periods,access,true).some(([a,b])=>a<=480&&b>480));});
test('date override expires and closure never generates free time',()=>{const c=structuredClone(config);c.overrides=[{buildings:['一教'],start_date:'2026-06-08',end_date:'2026-06-28',hours:null,source:{}}];assert.deepEqual(freeWindows(row,periods,opening(c,'一教','2026-06-28'),true),[]);assert.equal(opening(c,'一教','2026-09-28').hours.close,'22:30');});
test('single classroom covers range, no transfer suggestion',()=>{assert.deepEqual(planTransfers([fake('101',[[0,100]])],10,100,5),[]);});
test('full-range rooms do not hide transfer alternatives in the same or another building',()=>{
 const partial=[fake('101',[[0,50]],'一教','1'),fake('102',[[50,100]],'一教','1')];
 for(const building of ['一教','二教']){
  const full=fake('full',[[0,100]],building,'1');
  const plans=planTransfers([...partial,full],0,100,5);
  assert.equal(plans.length,1);assert.equal(plans[0].changes,1);assert.equal(plans[0].sameFloor,true);
  assert(plans[0].sessions.every(s=>s.room.id!=='full'));verifyPlan(plans[0],0,100,5);
 }
});
test('same building transfer includes walking time',()=>{const result=planTransfers([fake('101',[[0,50]]),fake('201',[[50,100]])],0,100,5);assert.equal(result.length,1);assert.equal(result[0].changes,1);verifyPlan(result[0],0,100,5);});
test('gap beyond walking buffer cannot be disguised as coverage',()=>{assert.deepEqual(planTransfers([fake('101',[[0,40]]),fake('201',[[46,100]])],0,100,5),[]);assert.equal(planTransfers([fake('101',[[0,40]]),fake('201',[[45,100]])],0,100,5).length,1);});
test('never join different buildings; unknown floors not claimed',()=>{assert.deepEqual(planTransfers([fake('101',[[0,50]],'一教'),fake('201',[[50,100]],'二教')],0,100,5),[]);const p=planTransfers([fake('101',[[0,50]]),fake('201',[[50,100]])],0,100,5)[0];assert.equal(p.sameFloor,false);});
test('verified same-floor solution preferred and minimum switches selected',()=>{const p=planTransfers([fake('101',[[0,50]],'一教','1'),fake('102',[[50,100]],'一教','1'),fake('201',[[0,35]],'一教','2'),fake('202',[[35,70]],'一教','2'),fake('203',[[70,100]],'一教','2')],0,100,5)[0];assert.equal(p.sameFloor,true);assert.equal(p.changes,1);verifyPlan(p,0,100,5);});
test('real data counts and range query invariants across all days',()=>{for(const date of ['2026-09-28','2026-09-29','2026-09-30']){const rooms=roomsFor(snapshot,config,date,true);assert.equal(rooms.length,301);assert.equal(rooms.filter(r=>r.access.kind==='unknown').length,0);for(const r of rooms)for(const [a,b] of r.windows){assert(a<b);assert(a>=minute(r.access.hours.open));assert(b<=minute(r.access.hours.close));for(const p of periods)if(r['c'+p.period]==='占用')assert(b<=minute(p.start)||a>=minute(p.end));}for(const b of Object.keys(config.buildings)){const subset=rooms.filter(r=>r.building===b);for(const [start,end] of [[480,1080],[600,1200],[780,1080]])for(const p of planTransfers(subset,start,end,5))verifyPlan(p,start,end,5);}}});
