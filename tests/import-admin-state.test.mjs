import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {coursesForReview} from '../site/dist/my/course-import-data.mjs';

// Run the production state functions with DOM/API boundary doubles. These tests
// require neither browser assets nor a server; browser scripts cover rendering.
const importSource=readFileSync(new URL('../site/dist/my/course-import.mjs',import.meta.url),'utf8');
const adminSource=readFileSync(new URL('../site/dist/admin/admin.mjs',import.meta.url),'utf8');
const accessSource=readFileSync(new URL('../site/dist/admin/access.mjs',import.meta.url),'utf8');
function section(source,start,end){
  const from=source.indexOf(start),to=source.indexOf(end,from);
  assert(from>=0&&to>from,`Production function boundaries exist: ${start}`);
  return source.slice(from,to).replace(/^export /,'');
}
function run(context,...parts){
  if(!vm.isContext(context))vm.createContext(context);
  for(const part of parts)vm.runInContext(part,context);
  return context;
}
function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
function element(){
  const attributes=new Map();
  return {textContent:'',hidden:false,disabled:false,value:'',checked:false,open:false,children:[],style:{},dataset:{},isConnected:true,
    setAttribute(name,value){attributes.set(name,String(value));},getAttribute(name){return attributes.get(name)??null;},removeAttribute(name){attributes.delete(name);},
    replaceChildren(...children){this.children=children;this.textContent='';},querySelectorAll(){return [];},focus(){},close(){this.open=false;},showModal(){this.open=true;}};
}
function nodes(){
  const map=new Map();
  return id=>{if(!map.has(id))map.set(id,element());return map.get(id);};
}
const course={title:'数学',weekday:'0',start_time:'08:00',end_time:'09:00',place:'理教',room:'101',weeks:'1-2',parity:'all'};
const emptyDraft=()=>({rows:[],sheets:[],sheetIndex:0,semester:'',fileName:'',objectURL:null,text:'',failedText:'',failedFileName:'',status:'',error:'',scrollTop:0});
function reviewRow(row){
  const fields=Object.entries(course).map(([name])=>({name,value:String(row[name]??'')}));
  const selection={checked:row.selected!==false&&!row.saved,disabled:!!row.saved},details={open:row.expanded??true};
  return {fields,selection,querySelector(selector){return selector==='.import-select'?selection:details;},querySelectorAll(){return fields;}};
}
function importFixture(rows=[course]){
  const find=nodes(),draft={...emptyDraft(),rows:rows.map(row=>({...row})),semester:'2026-09-07',fileName:'original.xlsx'};
  const body={scrollTop:0},dialog=element(),chooser=element();dialog.querySelector=()=>body;
  const context={AbortController,mode:'table',draft,drafts:{table:draft,image:emptyDraft()},sequence:0,busy:false,request:null,enabled:true,owner:'alice',closeReason:'manual',find,dialog,chooser,
    emptyDraft,coursesForReview,recognizer:{recognize:async()=>({courses:[]}),destroy(){}},readSpreadsheet:async()=>{throw Error('无法读取');},
    URL:{revokeObjectURL(){},createObjectURL(){return 'blob:new';}},updateChoices(){},announcements:[],announce(message){context.announcements.push(message);},
    setBusy(value){context.busy=value;},renderText(){},showRows(){},markError(error){throw error;},api:async()=>({imported:1}),onImported:async()=>{},
    document:{getElementById:find},mount(){throw Error('Unexpected remount');},
    renderDraft(){find('import-rows').children=context.draft.rows.map(reviewRow);find('import-semester').value=context.draft.semester;},
  };
  const acceptedText=element(),failedText=element();
  find('import-text').querySelector=()=>acceptedText;find('import-failed-text').querySelector=()=>failedText;
  context.renderDraft();
  return run(context,
    section(importSource,'  function captureDraft(){','  function updateChoices(){'),
    section(importSource,'  function renderText(){','  function showRows(){'),
    section(importSource,'  function pauseImport(','  function renderDraft(){'),
    section(importSource,'  async function recognize(file){','  function rowHTML('),
    section(importSource,'  function readRow(','  function markError('),
    section(importSource,'  async function submit(e){','  return {open(){'),
    'globalThis.controller=(()=>{'+section(importSource,'  return {open(){','\n}')+'})();');
}
const submit=context=>context.submit({preventDefault(){}});

test('failed replacement preserves reviewed fields and filename; successful replacement commits once',async()=>{
  const c=importFixture(),previous=c.draft;
  c.find('import-rows').children[0].fields.find(field=>field.name==='room').value='203';
  await c.recognize({name:'broken.xlsx',size:10});
  assert.equal(c.draft,previous);assert.equal(c.draft.fileName,'original.xlsx');assert.equal(c.draft.rows[0].room,'203');
  assert.match(c.find('import-error').textContent,/已保留/);assert.equal(c.busy,false);
  c.readSpreadsheet=async()=>({sheets:[{name:'说明',courses:[]},{name:'课表',courses:[{...course,title:'新课程'}]}]});
  await c.recognize({name:'new.xlsx',size:10});
  assert.equal(c.draft.fileName,'new.xlsx');assert.equal(c.draft.sheetIndex,1);assert.equal(c.draft.semester,'2026-09-07');assert.equal(c.draft.rows[0].title,'新课程');
});

test('closing or changing entry method retains per-mode drafts and cancels late file reads',async()=>{
  const c=importFixture();
  c.find('import-rows').children[0].fields.find(field=>field.name==='title').value='已核对';
  c.find('import-rows').children[0].selection.checked=false;
  c.pauseImport(true);assert.equal(c.draft.rows[0].title,'已核对');assert.equal(c.draft.rows[0].selected,false);
  c.openImport('image');assert.equal(c.draft.rows.length,0);
  c.openImport('table');assert.equal(c.draft.rows[0].title,'已核对');assert.equal(c.find('import-rows').children[0].selection.checked,false);
  const pending=deferred(),previous=c.draft;c.readSpreadsheet=()=>pending.promise;
  const reading=c.recognize({name:'late.xlsx',size:10});c.pauseImport();
  pending.resolve({sheets:[{name:'新文件',courses:[{...course,title:'迟到'}]}]});await reading;
  assert.equal(c.draft,previous);assert.equal(c.draft.fileName,'original.xlsx');assert.equal(c.busy,false);
});

for(const hasDraft of [false,true])test(`OCR text remains available when no rows are found (${hasDraft?'existing draft':'first image'})`,async()=>{
  const c=importFixture(hasDraft?[course]:[]);c.mode='image';c.drafts.image=c.draft;
  if(!hasDraft)c.draft.fileName='';
  c.draft.text='之前的原文';const previous=c.draft;
  c.recognizer.recognize=async()=>({courses:[],text:'可复制的识别文字'});
  await c.recognize({name:'unstructured.png',type:'image/png',size:10});
  assert.equal(c.draft,previous);assert.equal(c.draft.text,'之前的原文');assert.equal(c.draft.rows.length,hasDraft?1:0);
  assert.equal(c.draft.failedText,'可复制的识别文字');assert.equal(c.draft.failedFileName,'unstructured.png');
  assert.equal(c.find('import-failed-text').hidden,false);assert.equal(c.find('import-failed-text').querySelector('pre').textContent,'可复制的识别文字');
});

test('saved rows cannot be resubmitted after the timetable refresh fails',async()=>{
  const c=importFixture([{...course},{...course,title:'另一门课',selected:false}]),batches=[];
  c.api=async(_,body)=>{batches.push(body.courses);return {imported:body.courses.length};};
  c.onImported=async()=>{throw Error('刷新失败');};
  await submit(c);assert.equal(batches.length,1);assert.equal(c.draft.rows[0].saved,true);assert.equal(c.draft.rows[1].saved,undefined);
  assert.match(c.find('import-error').textContent,/课程已保存/);assert.equal(c.busy,false);
  await submit(c);assert.equal(batches.length,1,'Saved row is excluded even if a stale checkbox is checked');
  c.find('import-rows').children[1].selection.checked=true;c.onImported=async()=>{};
  await submit(c);assert.equal(batches.length,2);assert.equal(batches[1].length,1);assert.equal(batches[1][0].title,'另一门课');
});

test('failed import retains the draft, permits retry, and blocks concurrent duplicate submission',async()=>{
  const c=importFixture(),batches=[];
  c.api=async(_,body)=>{batches.push(body.courses);throw Error('临时保存失败');};
  await submit(c);assert.equal(c.draft.rows[0].saved,undefined);assert.equal(c.busy,false);assert.match(c.find('import-status').textContent,/重试/);
  const pending=deferred();c.api=async(_,body)=>{batches.push(body.courses);return pending.promise;};
  const saving=submit(c);await submit(c);assert.equal(batches.length,2);assert.equal(c.busy,true);
  assert.deepEqual(batches[0],batches[1]);pending.resolve({imported:1});await saving;
  assert.equal(c.draft.rows[0].saved,true);assert.equal(c.busy,false);
});

for(const remaining of [false,true])test(`successful import replaces an earlier draft toast${remaining?' and preserves remaining rows without another toast':''}`,async()=>{
  const c=importFixture(remaining?[{...course},{...course,title:'稍后导入',selected:false}]:[course]);
  c.dialog.open=true;c.dialog.close();c.handleClose();
  assert.match(c.announcements.at(-1),/草稿已保留/);
  c.openImport('table');c.api=async()=>({imported:1,skipped:0});await submit(c);
  assert.equal(c.dialog.open,false);assert.equal(c.closeReason,'imported');
  assert.equal(c.announcements.at(-1),'已导入 1 条课程安排。');
  const announcementCount=c.announcements.length;
  c.handleClose();c.handleClose();
  assert.equal(c.announcements.length,announcementCount,'Current and delayed close events cannot restore the old draft toast');
  if(remaining){
    assert.equal(c.draft.rows[1].saved,undefined);
    c.openImport('table');c.dialog.close();c.handleClose();
    assert.match(c.announcements.at(-1),/草稿已保留/,'A later manual close still reports the retained draft');
  }
});

test('import success announces API counts including identical arrangements that were skipped',async()=>{
  const c=importFixture();c.dialog.open=true;c.api=async()=>({imported:0,skipped:2});await submit(c);c.handleClose();
  assert.equal(c.announcements.at(-1),'已导入 0 条课程安排，跳过 2 条相同安排。');
});

test('account change and disabling import discard both owners drafts, cancel reads, and release images',()=>{
  const c=importFixture(),revoked=[];c.drafts.image={...emptyDraft(),rows:[{...course}],objectURL:'blob:image'};c.drafts.table.objectURL='blob:table';
  c.URL.revokeObjectURL=url=>revoked.push(url);c.dialog.open=true;c.chooser.open=true;
  const request=new AbortController();c.request=request;c.busy=true;
  c.controller.setEnabled(true,'alice');assert.equal(c.draft.rows.length,1);assert.equal(request.signal.aborted,false);
  c.controller.setEnabled(true,'bob');
  assert.equal(c.owner,'bob');assert.equal(c.enabled,true);assert.equal(request.signal.aborted,true);assert.equal(c.dialog.open,false);assert.equal(c.chooser.open,false);
  assert.equal(c.drafts.image.rows.length,0);assert.equal(c.drafts.table.rows.length,0);assert.deepEqual(revoked.sort(),['blob:image','blob:table']);
  c.draft.rows=[{...course}];c.controller.setEnabled(false,'bob');assert.equal(c.draft.rows.length,0);assert.equal(c.enabled,false);
});

function adminFixture(){
  const byId=nodes(),context={currentData:{version:'old'},loadVersion:0,stats:element(),status:element(),refresh:element(),login:element(),dateSelect:element(),byId,
    loadAccessAdmin:async()=>{},accessCleared:0,clearAccessAdmin(){context.accessCleared++;},
    loadFeedbackAdmin:async()=>{},feedbackCleared:0,clearFeedbackAdmin(){context.feedbackCleared++;},
    announce(){},request:async()=>({status:503,ok:false}),render(data){context.currentData=data;}};
  return run(context,
    section(adminSource,'function clearStats() {',"window.addEventListener('admin-auth-required'"),
    section(adminSource,'async function load() {',"login.addEventListener('submit'"));
}

test('admin refresh preserves previous statistics during loading and on network failure',async()=>{
  const c=adminFixture(),previous=c.currentData,pending=deferred();c.request=()=>pending.promise;
  const loading=c.load();assert.equal(c.stats.hidden,false);assert.equal(c.currentData,previous);assert.equal(c.refresh.disabled,true);
  pending.reject(Error('offline'));await loading;
  assert.equal(c.currentData,previous);assert.match(c.status.textContent,/已保留/);assert.equal(c.refresh.disabled,false);
});

for(const status of [401,403])test(`current admin ${status} clears statistics and access data`,async()=>{
  const c=adminFixture();c.byId('stats-rows').textContent='private data';c.request=async()=>({status,ok:false});await c.load();
  assert.equal(c.currentData,null);assert.equal(c.stats.hidden,true);assert.equal(c.byId('stats-rows').textContent,'');assert.equal(c.accessCleared,1);assert.equal(c.login.hidden,false);
});

for(const status of [200,401,403])test(`late admin ${status} cannot replace or clear a new login`,async()=>{
  const c=adminFixture(),pending=deferred();c.request=()=>pending.promise;const oldLoad=c.load();
  c.requireLogin(401);const fresh={version:'new login'};c.request=async()=>({status:200,ok:true,json:async()=>fresh});await c.load();
  const cleared=c.accessCleared;pending.resolve({status,ok:status===200,json:async()=>({version:'old login'})});await oldLoad;
  assert.equal(c.currentData,fresh);assert.equal(c.stats.hidden,false);assert.equal(c.login.hidden,true);assert.equal(c.accessCleared,cleared);
});

function accessFixture(){
  const $=nodes(),settings={mode:'public',library_verification_enabled:false,transition_enabled:true,transition_start:'2026-12-01T08:00',transition_end:'2026-12-02T08:00',networks:[{cidr:'1.2.3.0/24',label:'学校'}]};
  const form=names=>{
    const elements=Object.fromEntries(names.map(name=>[name,{value:'draft',checked:true,type:name.endsWith('enabled')?'checkbox':'text'}]));
    return {form:{elements,reset(){},querySelectorAll(){return Object.values(elements);}},status:element(),dirty:true,version:1};
  };
  const forms={transition:form(['transition_enabled','transition_start','transition_end']),networks:form(['networks'])};
  const panel=element(),modes=[element(),element()];modes[0].dataset.accessMode='public';modes[1].dataset.accessMode='strict';
  panel.querySelectorAll=selector=>selector==='[data-access-mode]'?modes:[...modes,$('library-verification-enabled')];
  const recordLists=Object.fromEntries(['browsers','users'].map(key=>[key,{list:element(),status:element(),loaded:true}]));
  for(const state of Object.values(recordLists))state.list.textContent='private record';
  $('exam-form').querySelector=()=>element();
  $('exam-rows').value='unsaved exam';
  const context={$,settings,forms,panel,recordLists,current:{revision:1,settings},busy:false,authVersion:0,loadVersion:0,recordsVersion:0,feedback:element(),refreshStatus:element(),
    pendingConfirmation:null,dismissConfirmation(){context.pendingConfirmation=null;},events:[],window:{dispatchEvent(event){context.events.push(event);}},
    CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail;}},loadAccessAdmin:async()=>{},
    request:async()=>({revision:2,settings:{...settings,transition_start:'2027-01-01T08:00'}})};
  return run(context,
    section(accessSource,'const exams=$(', 'exams.ontoggle='),
    section(accessSource,'function setRefreshStatus(','function dismissConfirmation('),
    section(accessSource,'export function clearAccessAdmin(){','async function request('),
    section(accessSource,'function render(){','export async function loadAccessAdmin('),
    section(accessSource,'function lockControls(){','const modeImpact='),
    section(accessSource,'function stopRecordLoads(){','async function loadRecordList('));
}

for(const status of [401,403])test(`access ${status} clears sensitive state before reading the response body`,async()=>{
  const c=accessFixture(),body=deferred();const rejection=c.checkResponse({status,ok:false,json:()=>body.promise},c.authVersion);
  assert.equal(c.current,null);assert.equal(c.panel.hidden,true);assert.equal(c.forms.networks.form.elements.networks.value,'');assert.equal(c.forms.transition.dirty,false);
  assert.equal(c.recordLists.users.list.textContent,'');assert.equal(c.events[0].detail.status,status);
  assert.equal(c.$('exam-rows').value,'');assert.equal(c.$('exam-admin').hidden,true);
  body.resolve({error:'请重新登录'});await assert.rejects(rejection,error=>error.status===status);
});

for(const status of [401,403])test(`old access ${status} does not clear a newer authenticated generation`,async()=>{
  const c=accessFixture(),pending=deferred();c.AbortSignal=AbortSignal;c.fetch=()=>pending.promise;
  run(c,section(accessSource,'async function request(','function render(){'));
  const oldRequest=c.request('/api/me/access-settings');c.clearAccessAdmin();
  const fresh={revision:3,settings:c.settings};c.current=fresh;c.panel.hidden=false;c.forms.networks.form.elements.networks.value='new draft';
  pending.resolve({status,ok:false,json:async()=>({error:'old login'})});
  await assert.rejects(oldRequest,error=>error.stale===true);
  assert.equal(c.current,fresh);assert.equal(c.panel.hidden,false);assert.equal(c.forms.networks.form.elements.networks.value,'new draft');assert.equal(c.events.length,0);
});

test('saving one access form preserves the other; failed saves and edits made during requests are retained',async()=>{
  const c=accessFixture();c.forms.networks.form.elements.networks.value='未提交的地址段';
  await c.save({transition_start:'2027-01-01T08:00'},'transition');
  assert.equal(c.forms.transition.dirty,false);assert.equal(c.forms.networks.dirty,true);assert.equal(c.forms.networks.form.elements.networks.value,'未提交的地址段');
  c.forms.transition.dirty=true;c.request=async()=>{throw Error('保存失败');};await c.save({transition_start:'x'},'transition');
  assert.equal(c.forms.transition.dirty,true);assert.equal(c.forms.networks.form.elements.networks.value,'未提交的地址段');
  const pending=deferred();c.request=()=>pending.promise;const saving=c.save({transition_start:'2027-01-01T08:00'},'transition');
  c.forms.transition.version++;c.forms.transition.form.elements.transition_start.value='2028-01-01T08:00';
  pending.resolve({revision:3,settings:{...c.settings,transition_start:'2027-01-01T08:00'}});await saving;
  assert.equal(c.forms.transition.dirty,true);assert.equal(c.forms.transition.form.elements.transition_start.value,'2028-01-01T08:00');assert.equal(c.busy,false);
});


test('first access load failure exposes a retry message without showing uninitialized controls',async()=>{
  const c=accessFixture();c.current=null;c.panel.hidden=true;
  run(c,section(accessSource,'export async function loadAccessAdmin(){','function lockControls(){'));
  c.request=async()=>{throw Error('offline');};await c.loadAccessAdmin();
  assert.equal(c.current,null);assert.equal(c.panel.hidden,true);assert.equal(c.refreshStatus.hidden,false);assert.match(c.refreshStatus.textContent,/访问设置.*刷新.*重试/);
  for(const state of Object.values(c.forms))state.dirty=false;
  c.request=async()=>({revision:1,settings:c.settings});await c.loadAccessAdmin();
  assert.equal(c.panel.hidden,false);assert.equal(c.refreshStatus.hidden,true);
});
