import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Execute production handlers with DOM/API doubles. No browser, account or server.
const source=readFileSync(new URL('../site/dist/my/my.mjs',import.meta.url),'utf8');
function section(start,end){
  const from=source.indexOf(start),to=source.indexOf(end,from);
  assert(from>=0&&to>from,`Production boundaries exist: ${start}`);
  return source.slice(from,to);
}
function run(context,...parts){
  if(!vm.isContext(context))vm.createContext(context);
  for(const part of parts)vm.runInContext(part,context,{filename:'my.mjs (production section)'});
  return context;
}
function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
const tick=()=>new Promise(setImmediate);
function element(){
  const attributes=new Map();
  return {value:'',checked:false,hidden:false,disabled:false,open:false,textContent:'',children:[],dataset:{},parentElement:{hidden:false},
    classList:{toggle(){}},setAttribute(name,value){attributes.set(name,String(value));},getAttribute(name){return attributes.get(name)??null;},removeAttribute(name){attributes.delete(name);},
    querySelectorAll(){return [];},addEventListener(){},close(){this.open=false;this.closes=(this.closes||0)+1;},showModal(){this.open=true;}};
}
function nodes(){
  const map=new Map();return id=>{if(!map.has(id))map.set(id,element());return map.get(id);};
}

function draftFixture(){
  const $=nodes(),context={$,session:{user:{username:'alice'}},courseDirty:false,courseDrafts:new Map(),editing:null,
    chosenBuilding:'',customTime:false,customTimeDraft:{start:'',end:''},periodStart:null,periodEnd:null,periodAnchor:null,
    editorBase:null,editorToday:'2026-12-01',editorSelectedDate:'2026-12-01',initialSchedule:'original',initialPhase:'0',initiallyStarted:true,firstDateChosen:false,
    editorPeriods:[{period:1,start:'08:00',end:'08:50'},{period:2,start:'09:00',end:'09:50'},{period:3,start:'10:10',end:'11:00'}],
    document:{querySelector:()=>element()},isSportsLocation:()=>false,syncPickers(){},previews:0,schedulePreview(){context.previews++;},
  };
  $('period-choices').children=context.editorPeriods.map((_,i)=>{const button=element(),small=element();button.dataset.period=String(i);button.querySelector=()=>small;return button;});
  $('course-form').querySelectorAll=()=>[$('course-start'),$('course-end'),$('course-room')];
  return run(context,
    section('function chooseBuilding(b){','function timeFields(){'),
    section('function timeFields(){','function openTimeFields(c){'),
    section("$('period-choices').onclick=e=>{",'const weekStart='),
    section('function draftKey(){',"$('course-dialog').addEventListener('cancel'"));
}

test('period-only edits become dirty and survive in the saved draft without input/change events',()=>{
  const c=draftFixture();assert.equal(c.courseDirty,false);
  c.$('period-choices').onclick({target:{closest:()=>c.$('period-choices').children[1]}});
  assert.equal(c.courseDirty,true);assert.equal(c.periodStart,1);assert.equal(c.periodEnd,1);assert.equal(c.$('course-start').value,'09:00');
  c.rememberCourseDraft();const draft=c.courseDrafts.get('new');
  assert.equal(draft.periodStart,1);assert.equal(draft.periodEnd,1);assert.equal(draft.fields[0].value,'09:00');assert.equal(c.previews,1);
});

test('place-only edits become dirty and save the chosen location without input/change events',()=>{
  const c=draftFixture(),choice={dataset:{building:'理教'}};
  c.$('place-choices').onclick({target:{closest:()=>choice}});
  assert.equal(c.courseDirty,true);assert.equal(c.chosenBuilding,'理教');assert.equal(c.$('course-room').disabled,false);
  c.rememberCourseDraft();assert.equal(c.courseDrafts.get('new').chosenBuilding,'理教');assert.equal(c.previews,1);
});

test('switching time-entry mode marks a draft; ignored period clicks do not',()=>{
  const c=draftFixture();c.$('period-choices').onclick({target:{closest:()=>null}});assert.equal(c.courseDirty,false);
  c.$('toggle-custom-time').onclick();assert.equal(c.courseDirty,true);assert.equal(c.customTime,true);
  c.courseDirty=false;c.$('period-choices').onclick({target:{closest:()=>c.$('period-choices').children[0]}});assert.equal(c.courseDirty,false);
});

function reloadFixture(){
  const $=nodes(),pending=deferred(),editing={id:'course-1',version:1,scope:'all',original_date:'2026-12-01'};
  const key=`${editing.id}|${editing.scope}|${editing.original_date}`,savedDraft={note:'unsaved changes'};
  const currentEvent={...editing,version:2,title:'new server value'};
  $('course-dialog').open=true;$('course-error').textContent='current error';
  const context={$,editing,editorSequence:1,session:{user:{username:'alice'}},courseDirty:true,courseDrafts:new Map([[key,savedDraft],['another',{note:'keep'}]]),
    calendar:{events:[currentEvent]},loadCalendar:()=>pending.promise,opened:[],editingCourse:(event,scope)=>({...event,scope}),
    openEditor(course,scope,event){context.opened.push({course,scope,event});},
  };
  run(context,section("$('reload-course').onclick=async()=>{",'async function checkSync(){'));
  return {c:context,pending,key,savedDraft,currentEvent};
}

for(const outcome of ['resolve','reject'])test(`conflict reload cannot alter a replacement editor after ${outcome}`,async()=>{
  const {c,pending,key,savedDraft}=reloadFixture();const loading=c.$('reload-course').onclick();
  c.editorSequence++;c.editing={id:'course-2',version:1,scope:'one',original_date:'2026-12-02'};
  c.$('course-error').textContent='new editor error';
  pending[outcome](outcome==='reject'?Error('late failure'):undefined);await loading;
  assert.equal(c.opened.length,0);assert.equal(c.$('course-dialog').closes||0,0);assert.equal(c.$('course-dialog').open,true);
  assert.equal(c.$('course-error').textContent,'new editor error');assert.equal(c.courseDrafts.get(key),savedDraft);assert.equal(c.courseDirty,true);
});

for(const change of ['account','closed'])test(`conflict reload ignores a response after ${change} changes`,async()=>{
  const {c,pending,key}=reloadFixture();const loading=c.$('reload-course').onclick();
  if(change==='account')c.session={user:{username:'bob'}};else c.$('course-dialog').open=false;
  pending.resolve();await loading;assert.equal(c.opened.length,0);assert(c.courseDrafts.has(key));
});

test('current conflict reload discards only its stale draft and opens the fresh server version',async()=>{
  const {c,pending,key,currentEvent}=reloadFixture();const loading=c.$('reload-course').onclick();pending.resolve();await loading;
  assert(!c.courseDrafts.has(key));assert(c.courseDrafts.has('another'));assert.equal(c.courseDirty,false);
  assert.equal(c.opened.length,1);assert.equal(c.opened[0].course.version,2);assert.equal(c.opened[0].event,currentEvent);assert.equal(c.$('course-dialog').closes,1);
});

function navigationFixture(){
  const $=nodes(),requests=[],context={$,session:{user:{username:'alice'}},selectedDate:'2026-12-01',navigationSequence:0,
    calendar:{events:[]},beijingNow:()=>({date:'2026-12-01'}),api(){},openEditor(){},
    loadCalendar(options){const pending=deferred();requests.push({...pending,date:context.selectedDate,options});return pending.promise;},
    installCourseImport(callbacks){context.importCallbacks=callbacks;return {setEnabled(){}};},
  };
  run(context,
    section('async function goDate(d) {',"$('calendar-date').addEventListener('change'"),
    section('const courseImport=installCourseImport(', 'function acceptSession(result) {'));
  return {c:context,requests};
}

test('A to B to A keeps aria-busy until the latest request and ignores stale errors',async()=>{
  const {c,requests}=navigationFixture();
  const first=c.goDate('2026-12-01'),second=c.goDate('2026-12-02'),last=c.goDate('2026-12-01');
  assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');assert.deepEqual(requests.map(r=>r.options.direction),[0,1,-1]);
  requests[0].resolve();await first;assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');
  requests[1].reject(Error('old B failure'));await second;assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');assert.equal(c.$('notice').textContent,'');
  requests[2].resolve();await last;assert.equal(c.$('calendar').getAttribute('aria-busy'),null);assert.equal(c.selectedDate,'2026-12-01');
});

test('a current date failure clears busy and remains visible after an older request fails',async()=>{
  const {c,requests}=navigationFixture();const old=c.goDate('2026-12-02'),current=c.goDate('2026-12-03');
  requests[1].reject(Error('current failure'));await current;assert.equal(c.$('calendar').getAttribute('aria-busy'),null);assert.equal(c.$('notice').textContent,'current failure');
  requests[0].reject(Error('old failure'));await old;assert.equal(c.$('notice').textContent,'current failure');
});

const imported={imported:2,skipped:1,first_date:'2026-12-10'};

test('onImported takes over a pending date request and releases its inherited busy state',async()=>{
  const {c,requests}=navigationFixture();c.calendar.events=[{id:'existing'}];
  const navigation=c.goDate('2026-12-02'),loading=c.importCallbacks.onImported(imported);
  assert.equal(requests.length,2);assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');
  requests[0].resolve();await navigation;assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');
  requests[1].resolve();await loading;
  assert.equal(c.$('calendar').getAttribute('aria-busy'),null);
  assert.equal(c.$('notice').textContent,'已导入 2 条课程安排，跳过 1 条相同安排。');
});

for(const phase of ['first','fallback'])test(`onImported releases inherited busy state when its ${phase} calendar load fails`,async()=>{
  const {c,requests}=navigationFixture();
  const navigation=c.goDate('2026-12-02'),loading=c.importCallbacks.onImported(imported);
  requests[0].resolve();await navigation;assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');
  if(phase==='fallback'){requests[1].resolve();await tick();assert.equal(requests.length,3);}
  const failed=assert.rejects(loading,/import refresh failed/);
  requests.at(-1).reject(Error('import refresh failed'));await failed;
  assert.equal(c.$('calendar').getAttribute('aria-busy'),null);assert.equal(c.$('notice').textContent,'');
});

for(const phase of ['first','fallback'])test(`a stale onImported ${phase} load failure cannot clear a newer date request's busy state`,async()=>{
  const {c,requests}=navigationFixture();const loading=c.importCallbacks.onImported(imported);
  if(phase==='fallback'){requests[0].resolve();await tick();assert.equal(requests.length,2);}
  const importRequest=requests.at(-1),navigation=c.goDate('2026-12-05'),navigationRequest=requests.at(-1);
  const failed=assert.rejects(loading,/stale import failure/);
  importRequest.reject(Error('stale import failure'));await failed;
  assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');assert.equal(c.$('notice').textContent,'');assert.equal(c.selectedDate,'2026-12-05');
  navigationRequest.resolve();await navigation;assert.equal(c.$('calendar').getAttribute('aria-busy'),null);
});

for(const phase of ['first','fallback'])test(`onImported stops after account changes during ${phase} calendar load`,async()=>{
  const {c,requests}=navigationFixture();c.$('notice').textContent='new account notice';
  const loading=c.importCallbacks.onImported(imported);
  if(phase==='fallback'){requests[0].resolve();await tick();assert.equal(requests.length,2);}
  c.session={user:{username:'bob'}};requests.at(-1).resolve();await loading;
  assert.equal(c.$('notice').textContent,'new account notice');assert.equal(requests.length,phase==='first'?1:2);
});

for(const phase of ['first','fallback'])test(`onImported stops after user navigation during ${phase} calendar load`,async()=>{
  const {c,requests}=navigationFixture();const loading=c.importCallbacks.onImported(imported);
  if(phase==='fallback'){requests[0].resolve();await tick();assert.equal(requests.length,2);}
  const importRequest=requests.at(-1),navigation=c.goDate('2026-12-05'),navigationRequest=requests.at(-1);
  importRequest.resolve();await loading;
  assert.equal(c.selectedDate,'2026-12-05');assert.equal(c.$('notice').textContent,'');assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');
  assert.equal(requests.length,phase==='first'?2:3);
  navigationRequest.resolve();await navigation;assert.equal(c.$('calendar').getAttribute('aria-busy'),null);
});

test('current onImported falls back once to the first imported date and reports the result',async()=>{
  const {c,requests}=navigationFixture();const loading=c.importCallbacks.onImported(imported);
  assert.equal(requests[0].date,'2026-12-01');requests[0].resolve();await tick();assert.equal(requests.length,2);assert.equal(requests[1].date,'2026-12-10');
  c.calendar.events=[{id:'imported'}];requests[1].resolve();await loading;
  assert.equal(c.$('notice').textContent,'已导入 2 条课程安排，跳过 1 条相同安排。');assert.equal(c.$('calendar').getAttribute('aria-busy'),null);
});

function sessionNavigationFixture(){
  const fixture=navigationFixture(),{c}=fixture;
  Object.assign(c,{courseDrafts:new Map(),courseDirty:false,firstCourseResult:null,revision:null,editing:null,selectedEvent:null,
    scheduleSlots:new Map(),activeStudyKey:null,calendarSequence:0,renderedWindow:null,renderedViewportKey:'',campusBlocked:false,
    preference:'balanced',studyChoices:{},document:{querySelectorAll:()=>[]},beginCalendarLoading(){},hideCalendarLoading(){},markPageReady(){}});
  c.$('calendar').replaceChildren=()=>{};c.$('course-form').reset=()=>{};
  run(c,section('function acceptSession(result) {','function markPageReady()'));
  return fixture;
}

for(const pending of ['navigation','import'])test(`account switching releases ${pending} busy state and invalidates callbacks even after returning to the same username`,async()=>{
  const {c,requests}=sessionNavigationFixture();
  const loading=pending==='navigation'?c.goDate('2026-12-02'):c.importCallbacks.onImported(imported);
  assert.equal(c.$('calendar').getAttribute('aria-busy'),'true');
  c.acceptSession({user:{username:'bob',revision:1}});assert.equal(c.$('calendar').getAttribute('aria-busy'),null);
  c.acceptSession({user:{username:'alice',revision:1}});c.$('notice').textContent='new session notice';
  if(pending==='navigation')requests[0].reject(Error('old session failure'));else requests[0].resolve();
  await loading;
  assert.equal(c.$('notice').textContent,'new session notice');assert.equal(c.$('calendar').getAttribute('aria-busy'),null);assert.equal(requests.length,1);
});
