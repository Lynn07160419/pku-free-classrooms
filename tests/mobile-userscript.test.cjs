const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');
const source=fs.readFileSync('site/dist/downloads/pku-classrooms.user.js','utf8');
const fixture=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json'));
const template=fs.readFileSync('tests/fixtures/2026-09-28_100728/source-view.html','utf8');
function create(){
 const elements=[],stored={server:{url:'https://39.96.206.228:9443',token:'test-'+'a'.repeat(40)}},uploads=[],requests=[];
 const state={stored,uploads,requests,elements};
 const make=tag=>{const e={tag,textContent:'',style:{},children:[],events:{},append(...nodes){this.children.push(...nodes);},attachShadow(){return make('shadow');},setAttribute(){},addEventListener(type,fn){this.events[type]=fn;}};elements.push(e);return e;};
 const document={createElement:make,body:make('body')};
 class FakeDate extends Date{constructor(...args){super(...(args.length?args:['2026-09-28T12:00:00+08:00']));}static now(){return new Date('2026-09-28T12:00:00+08:00').getTime();}}
 const sandbox={document,Date:FakeDate,URL,URLSearchParams,Intl,AbortSignal,setTimeout:fn=>fn(),location:{origin:'https://portal.pku.edu.cn'},prompt:()=>null,
  GM_getValue:(k,f)=>stored[k]??f,GM_setValue:(k,v)=>stored[k]=v,GM_registerMenuCommand:()=>{},
  GM_xmlhttpRequest:options=>{uploads.push(options);if(state.uploadFails)options.onerror();else options.onload({status:200,responseText:'{"ok":true}'});},
  fetch:async(path,options)=>{requests.push({path,options});if(state.networkFails)throw Error('offline');return {ok:true,status:state.accessDenied?403:200,url:new URL(path,'https://portal.pku.edu.cn').href,text:async()=>{if(path.includes('freeClassroom.html'))return template;const q=new URL(path,'https://portal.pku.edu.cn').searchParams;const rows=structuredClone(fixture.queries.find(x=>x.building===q.get('buildingName')&&x.day===q.get('time')).rows);rows[0].cookies='must-not-upload';return JSON.stringify({success:true,results:rows.length,rows});}};}
 };
 vm.runInNewContext(source,sandbox);
 state.button=elements.find(e=>e.tag==='button'&&e.textContent==='同步课表');state.note=elements.find(e=>e.tag==='p');
 state.click=()=>state.button.events.click();return state;
}
test('Android tool collects all 30 groups and uploads without portal credentials',async()=>{
 const s=create();await s.click();assert.equal(s.requests.length,31);assert.equal(s.uploads.length,1);
 const u=s.uploads[0];assert.equal(u.anonymous,true);assert.equal(u.redirect,'error');assert.equal(JSON.parse(u.data).queries.length,30);assert(!u.data.includes('must-not-upload'));
 assert.equal(s.note.textContent,'服务器课表已更新');await s.click();assert.equal(s.uploads.length,1);assert.match(s.note.textContent,/五分钟/);
});
test('upload retry reuses complete snapshot and does not repeat portal queries',async()=>{
 const s=create();s.uploadFails=true;await s.click();assert.equal(s.button.textContent,'重试上传');assert.equal(s.requests.length,31);
 s.uploadFails=false;await s.click();assert.equal(s.requests.length,31);assert.equal(s.uploads.length,2);assert.equal(s.note.textContent,'服务器课表已更新');
});
test('portal rejection never uploads partial data',async()=>{
 const s=create();s.accessDenied=true;await s.click();assert.equal(s.uploads.length,0);assert.match(s.note.textContent,/登录|拒绝/);assert.equal(s.button.disabled,false);
});
test('concurrent taps do not duplicate a collection',async()=>{const s=create();await Promise.all([s.click(),s.click()]);assert.equal(s.requests.length,31);assert.equal(s.uploads.length,1);});
test('invalid destination cannot receive any token or classroom data',async()=>{const s=create();s.stored.server.url='https://example.com';await s.click();assert.equal(s.requests.length,0);assert.equal(s.uploads.length,0);});
