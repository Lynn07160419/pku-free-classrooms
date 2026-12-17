import {onCommittedInput} from '../text-input.mjs';
import {coursesForReview} from './course-import-data.mjs';
import {courseLocations} from '../course-locations.mjs';
import {createBrowserRecognizer} from './image-import-browser.mjs';
import {readSpreadsheet} from './spreadsheet-browser.mjs';
import {announce} from '../motion.mjs';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const days=['一','二','三','四','五','六','日'];

export function installCourseImport({api,onImported,onManual}) {
  let chooser,dialog,enabled=false,mode='image',request,sequence=0,busy=false,owner,closeReason='manual';
  const emptyDraft=()=>({rows:[],sheets:[],sheetIndex:0,semester:'',fileName:'',objectURL:null,text:'',failedText:'',failedFileName:'',status:'',error:'',scrollTop:0});
  const drafts={image:emptyDraft(),table:emptyDraft()};
  let draft=drafts[mode];
  const recognizer=createBrowserRecognizer();
  const find=id=>dialog.querySelector('#'+id);
  function mount(){
    const style=document.createElement('link');style.rel='stylesheet';style.href='/my/course-import.css';document.head.append(style);
    chooser=document.createElement('dialog');chooser.id='course-entry-dialog';chooser.setAttribute('aria-labelledby','course-entry-title');
    const icon=content=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${content}</svg>`;
    chooser.innerHTML=`<div class="dialog-heading"><h2 id="course-entry-title">添加课程</h2><button type="button" class="quiet" aria-label="关闭添加方式">×</button></div>
      <div class="course-entry-options">
        <button type="button" id="import-image">${icon('<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 6"/>')}<span><strong>截图导入</strong><small>正在测试中，欢迎反馈</small></span></button>
        <button type="button" id="import-table">${icon('<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M3 15h18M10 9v12"/>')}<span><strong>Excel / CSV 导入</strong><small>正在测试中，欢迎反馈</small></span></button>
        <button type="button" id="manual-course">${icon('<path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14z"/>')}<span><strong>手动输入</strong><small>直接填写一门课程</small></span></button>
      </div>`;
    document.body.append(chooser);
    chooser.querySelector('.quiet').onclick=()=>chooser.close();
    chooser.querySelector('#import-image').onclick=()=>openImport('image');
    chooser.querySelector('#import-table').onclick=()=>openImport('table');
    chooser.querySelector('#manual-course').onclick=()=>{chooser.close();onManual();};
    dialog=document.createElement('dialog');dialog.id='course-import-dialog';dialog.setAttribute('aria-labelledby','course-import-title');
    dialog.innerHTML=`<div class="dialog-heading"><div><h2 id="course-import-title">导入课表截图</h2><p class="import-beta">正在测试中，欢迎反馈</p></div><button type="button" class="quiet" id="import-close" aria-label="关闭课表导入">×</button></div>
      <form id="course-import-form" novalidate><div class="course-import-body">
        <div class="import-pick" id="image-pick"><p>选择带完整星期和节次的周课表。图片在浏览器里识别，不会上传。</p><button type="button" class="quiet import-file-button" id="choose-image">选择课表截图</button><input type="file" id="course-image" accept="image/png,image/jpeg,image/webp" hidden><span class="muted">也可以粘贴或拖入图片，最大 8 MB</span></div>
        <div class="import-pick" id="table-pick" hidden><p>选择课程明细表或按星期排列的课表。文件在浏览器里读取，不会上传。</p><button type="button" class="quiet import-file-button" id="choose-table">选择 Excel / CSV</button><input type="file" id="course-table" accept=".xlsx,.xls,.csv" hidden><a href="/downloads/course-template.csv" download="课表导入示例.csv">下载示例 CSV</a><span class="muted">也可以拖入文件，最大 8 MB</span></div>
        <div class="import-file-heading" hidden><p id="import-file-name" class="muted"></p><button type="button" class="text-button" id="change-import-file">更换文件</button></div>
        <label id="import-sheet-label" hidden>工作表<select id="import-sheet"></select><small class="muted">每次导入一个工作表，切换时保留已核对的修改。</small></label>
        <p id="import-status" role="status" aria-live="polite"></p><p id="import-error" class="error" role="alert"></p>
        <div id="import-review" hidden>
          <div class="import-semester"><label>第 1 教学周的周一<input type="date" id="import-semester" min="2000-01-01" max="2100-12-31" required aria-describedby="semester-help"></label><span id="semester-help" class="muted">用来把“第几周”换算成上课日期。</span></div>
          <div class="import-review-layout"><details id="import-original"><summary>对照原图</summary><a id="import-original-link" target="_blank" rel="noopener" aria-label="打开课表原图"><img id="import-preview" alt="待核对的课表截图"><span>查看大图</span></a></details><div id="import-rows"></div></div>
        </div>
        <details id="import-text" hidden><summary>识别出的文字</summary><pre></pre></details>
        <details id="import-failed-text" hidden><summary>本次识别出的文字</summary><p id="import-failed-file" class="muted"></p><pre></pre></details>
      </div><div class="form-actions"><button type="button" class="text-button" id="import-back">更换方式</button><span id="import-count" class="muted"></span><button type="submit" class="primary" id="confirm-import" hidden>导入 0 门课程</button></div></form>
      <datalist id="import-places">${Object.keys(courseLocations).map(x=>`<option value="${esc(x)}"></option>`).join('')}</datalist>`;
    document.body.append(dialog);
    find('import-close').onclick=()=>{if(!busy||request)dialog.close();};
    find('import-back').onclick=()=>{if(busy&&!request)return;pauseImport();dialog.close();chooser.showModal();};
    dialog.addEventListener('cancel',event=>{if(busy&&!request)event.preventDefault();});
    dialog.addEventListener('close',handleClose);
    find('choose-image').onclick=()=>find('course-image').click();
    find('choose-table').onclick=()=>find('course-table').click();
    find('change-import-file').onclick=()=>find(mode==='image'?'course-image':'course-table').click();
    for(const id of ['course-image','course-table'])find(id).onchange=()=>{
      const file=find(id).files[0];find(id).value='';void recognize(file);
    };
    find('import-sheet').onchange=()=>{
      captureDraft();draft.sheetIndex=Number(find('import-sheet').value);showSheet();
    };
    dialog.addEventListener('paste',e=>{
      if(mode!=='image')return;
      const file=[...(e.clipboardData?.files||[])].find(f=>f.type.startsWith('image/'));
      if(file){e.preventDefault();void recognize(file);}
    });
    dialog.addEventListener('dragover',e=>e.preventDefault());
    dialog.addEventListener('drop',e=>{e.preventDefault();void recognize(e.dataTransfer?.files[0]);});
    find('course-import-form').onsubmit=submit;
    find('import-semester').addEventListener('input',()=>{find('import-semester').removeAttribute('aria-invalid');find('import-error').textContent='';});
    onCommittedInput(find('import-rows'),event=>{
      const field=event.target,item=field.closest('.import-course');
      if(!item)return;
      field.removeAttribute('aria-invalid');
      item.querySelector('.import-row-error').textContent='';
      find('import-error').textContent='';
      if(field.matches('.import-select'))updateCount();
      else if(['title','weekday','start_time','end_time'].includes(field.name)){
        item.querySelector('.import-row-caption').textContent=caption(readRow(item));
      }
    });
  }
  function captureDraft(){
    draft.rows=[...find('import-rows').children].map((item,i)=>({...draft.rows[i],...readRow(item),
      selected:item.querySelector('.import-select').checked,expanded:item.querySelector('details').open}));
    if(draft.sheets[draft.sheetIndex])draft.sheets[draft.sheetIndex].courses=draft.rows;
    draft.semester=find('import-semester').value;
    draft.scrollTop=dialog.querySelector('.course-import-body').scrollTop;
    if(!busy){draft.status=find('import-status').textContent;draft.error=find('import-error').textContent;}
  }
  function updateChoices(){
    for(const kind of ['image','table']){
      const saved=drafts[kind],pending=(saved.sheets.length?saved.sheets.flatMap(sheet=>sheet.courses):saved.rows).filter(row=>!row.saved).length;
      chooser.querySelector(`#import-${kind} small`).textContent=saved.fileName
        ?`${pending?'继续核对':'查看已保存课程'} · ${saved.fileName}`:'正在测试中，欢迎反馈';
    }
  }
  function pauseImport(notify=false){
    if(request){
      sequence++;request.abort();request=null;setBusy(false);
      find('import-status').textContent=draft.status;find('import-error').textContent=draft.error;
    }
    captureDraft();recognizer.destroy();updateChoices();
    if(notify&&draft.rows.some(row=>!row.saved))announce('导入草稿已保留，重新打开即可继续。');
  }
  function handleClose(){
    if(!dialog.open)pauseImport(closeReason==='manual');
  }
  function clearDrafts(){
    closeReason='reset';sequence++;request?.abort();request=null;recognizer.destroy();busy=false;
    for(const kind of ['image','table']){
      if(drafts[kind].objectURL)URL.revokeObjectURL(drafts[kind].objectURL);
      drafts[kind]=emptyDraft();
    }
    draft=drafts[mode];
    if(dialog){renderDraft();setBusy(false);updateChoices();}
  }
  function openImport(nextMode){
    if(busy&&!request)return;
    pauseImport();closeReason='manual';mode=nextMode;draft=drafts[mode];chooser.close();
    dialog.dataset.mode=mode;
    find('course-import-title').textContent=mode==='image'?'导入课表截图':'导入 Excel / CSV';
    find('image-pick').hidden=mode!=='image';find('table-pick').hidden=mode!=='table';
    find('import-original').hidden=mode!=='image';
    renderDraft();dialog.showModal();
    dialog.querySelector('.course-import-body').scrollTop=draft.scrollTop;
    if(!draft.fileName)find(mode==='image'?'choose-image':'choose-table').focus();
  }
  function renderDraft(){
    find('import-semester').value=draft.semester;
    find('import-semester').removeAttribute('aria-invalid');
    find('import-file-name').textContent=draft.fileName;
    dialog.classList.toggle('has-file',!!draft.fileName);dialog.querySelector('.import-file-heading').hidden=!draft.fileName;
    find('import-sheet').innerHTML=draft.sheets.map((sheet,i)=>`<option value="${i}">${esc(sheet.name)}</option>`).join('');
    find('import-sheet').value=String(draft.sheetIndex);find('import-sheet-label').hidden=draft.sheets.length<2;
    if(draft.objectURL){find('import-preview').src=draft.objectURL;find('import-original-link').href=draft.objectURL;}
    else{find('import-preview').removeAttribute('src');find('import-original-link').removeAttribute('href');}
    renderText();
    find('import-status').textContent=draft.status;find('import-error').textContent=draft.error;
    showRows();
  }
  function renderText(){
    find('import-text').querySelector('pre').textContent=draft.text;find('import-text').hidden=!draft.text;
    find('import-failed-text').querySelector('pre').textContent=draft.failedText||'';
    find('import-failed-text').hidden=!draft.failedText;find('import-failed-text').open=!!draft.failedText;
    find('import-failed-file').textContent=draft.failedFileName||'';
  }
  function showRows(){
    find('import-rows').innerHTML=draft.rows.map((row,i)=>rowHTML(row,i)).join('');
    find('import-review').hidden=!draft.rows.length;
    find('import-original').open=matchMedia('(min-width:761px)').matches;
    updateCount();
  }
  function showSheet(){
    const sheet=draft.sheets[draft.sheetIndex];draft.rows=sheet.courses;
    draft.error=sheet.error||'';
    draft.status=draft.rows.length?`读取到 ${draft.rows.length} 门课程，请核对后导入。${(sheet.warnings||[]).join('')}`:'';
    find('import-error').textContent=draft.error;find('import-status').textContent=draft.status;showRows();
  }
  function updateCount(){
    const count=[...find('import-rows').children].filter(item=>item.querySelector('.import-select').checked&&!item.querySelector('.import-select').disabled).length;
    const saved=draft.rows.filter(row=>row.saved).length;
    find('import-count').textContent=draft.rows.length?`共 ${draft.rows.length} 门课程${saved?`，${saved} 门已保存`:''}`:'';
    find('confirm-import').hidden=!draft.rows.some(row=>!row.saved);
    find('confirm-import').textContent=busy&&!request?'正在导入…':`导入 ${count} 门课程`;
  }
  function setBusy(value,importing=false){
    busy=value;find('import-review').setAttribute('aria-busy',String(value));
    find('import-review').inert=value;
    for(const id of ['confirm-import','choose-image','choose-table','change-import-file','import-sheet'])find(id).disabled=value;
    for(const id of ['import-close','import-back'])find(id).disabled=value&&importing;
    updateCount();
  }
  async function recognize(file){
    if(!file||busy)return;
    find('import-error').textContent='';
    if(file.size>8*1024*1024){find('import-error').textContent='文件请控制在 8 MB 以内';return;}
    if(mode==='image'&&!['image/png','image/jpeg','image/webp'].includes(file.type)){find('import-error').textContent='请选择 PNG、JPG 或 WebP 图片';return;}
    if(mode==='table'&&!/\.(xlsx|xls|csv)$/i.test(file.name)){find('import-error').textContent='请选择 .xlsx、.xls 或 .csv 文件';return;}
    captureDraft();
    const previous=draft,kind=mode,seq=++sequence;let failedText='';request=new AbortController();setBusy(true);
    find('import-status').textContent=`正在${mode==='image'?'识别':'读取'} ${file.name}…`;
    try{
      const next={...emptyDraft(),semester:previous.semester,fileName:file.name};
      if(kind==='table'){
        const result=await readSpreadsheet(file,{signal:request.signal});if(seq!==sequence)return;
        next.sheets=result.sheets;next.sheetIndex=next.sheets.findIndex(sheet=>sheet.courses.length);
        if(next.sheetIndex<0)throw Error(next.sheets[0]?.error||'文件中没有可读取的课程');
        const sheet=next.sheets[next.sheetIndex];next.rows=sheet.courses;
        next.status=`读取到 ${next.rows.length} 门课程，请核对后导入。${(sheet.warnings||[]).join('')}`;
      }else{
        const result=await recognizer.recognize(file,{signal:request.signal,onProgress:message=>{if(seq===sequence)find('import-status').textContent=message;}});
        if(seq!==sequence)return;
        next.rows=result.courses||[];
        if(!next.rows.length){failedText=result.text||'';throw Error('暂未识别出课程，请换一张带完整星期和节次的周课表截图');}
        next.text=result.text||'';next.objectURL=URL.createObjectURL(file);
        next.status=`识别到 ${next.rows.length} 门课程，请核对后导入。`;
      }
      if(previous.objectURL)URL.revokeObjectURL(previous.objectURL);
      drafts[kind]=next;draft=next;renderDraft();updateChoices();
    }catch(error){
      if(seq===sequence){
        draft.failedText=failedText;draft.failedFileName=failedText?file.name:'';renderText();
        draft.error=`${error.message}${draft.fileName?'；已保留上一份文件和核对内容。':''}`;
        find('import-error').textContent=draft.error;find('import-status').textContent=draft.status;
      }
    }finally{if(seq===sequence){request=null;setBusy(false);}}
  }
  function caption(row){
    return `${row.title||'未命名课程'} 周${days[row.weekday]??'?'} ${row.start_time||'?'}-${row.end_time||'?'}`;
  }
  function rowHTML(row,i){
    const field=(label,name,type='text',extra='')=>`<label>${label}<input name="${name}" type="${type}" value="${esc(row[name])}" ${row.saved?'disabled':''} ${extra}></label>`;
    return `<article class="import-course"><div class="import-row-heading"><input type="checkbox" class="import-select" ${row.saved?'disabled':row.selected===false?'':'checked'} aria-label="导入第 ${i+1} 条课程"><details ${row.expanded??(i===0||!row.place||!row.weeks)?'open':''}><summary><span class="import-row-caption">${esc(caption(row))}</span><span class="import-edit-hint">${row.saved?'已保存':'核对'}</span></summary>
      <div class="import-row-fields">${field('课程名称','title','text','maxlength="100"')}<label>星期<select name="weekday" ${row.saved?'disabled':''}><option value="">请选择</option>${days.map((d,j)=>`<option value="${j}" ${String(j)===String(row.weekday)?'selected':''}>周${d}</option>`).join('')}</select></label>
      ${field('开始时间','start_time','time','required')}${field('结束时间','end_time','time','required')}${field('上课地点','place','text','list="import-places" maxlength="100" required')}${field('教室号','room','text','maxlength="30" placeholder="体育场馆可不填"')}
      ${field('上课周数','weeks','text','placeholder="如 1-16 或 1-8,10-16" required')}<label>单 / 双周<select name="parity" ${row.saved?'disabled':''}><option value="">请选择</option><option value="all" ${row.parity==='all'?'selected':''}>每周</option><option value="odd" ${row.parity==='odd'?'selected':''}>单周</option><option value="even" ${row.parity==='even'?'selected':''}>双周</option></select></label></div>
      ${(row.warnings||[]).map(x=>`<p class="import-warning">${esc(x)}</p>`).join('')}<p class="import-row-error error" role="status"></p><details class="import-source"><summary>${mode==='image'?'原图文字':'原表内容'}</summary><pre>${esc(row.source)}</pre></details>
      </details></div></article>`;
  }
  function readRow(item){return Object.fromEntries([...item.querySelectorAll('[name]')].map(x=>[x.name,x.value]));}
  function markError(error,item){
    const target=error.field==='semester'?find('import-semester'):item?.querySelector(`[name="${error.field}"]`);
    if(item){item.querySelector('details').open=true;item.querySelector('.import-row-error').textContent=error.message;}
    find('import-error').textContent=error.message;
    if(target){target.setAttribute('aria-invalid','true');target.focus({preventScroll:true});target.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});}
  }
  async function submit(e){
    e.preventDefault();if(busy)return;
    find('import-error').textContent='';dialog.querySelectorAll('[aria-invalid]').forEach(item=>item.removeAttribute('aria-invalid'));
    dialog.querySelectorAll('.import-row-error').forEach(item=>item.textContent='');
    captureDraft();const courses=[],selected=[];
    for(const [index,item] of [...find('import-rows').children].entries()){
      if(draft.rows[index].saved||!item.querySelector('.import-select').checked)continue;
      try{courses.push(...coursesForReview(readRow(item),find('import-semester').value));selected.push(index);}
      catch(error){markError(error,item);return;}
    }
    if(!courses.length){find('import-error').textContent='请至少选择一门课程';return;}
    if(courses.length>80){find('import-error').textContent='上课周数拆分后超过 80 条安排，请分批导入';return;}
    const seq=sequence;setBusy(true,true);find('import-status').textContent='正在导入课程…';
    let saved=false;
    try{
      const result=await api('/api/me/import/courses',{courses});saved=true;
      if(seq!==sequence)return;
      for(const index of selected)Object.assign(draft.rows[index],{saved:true,selected:false});
      draft.status=`${selected.length} 门课程已保存`;draft.error='';showRows();
      await onImported(result);
      if(seq!==sequence)return;
      find('import-status').textContent=draft.status;setBusy(false);closeReason='imported';dialog.close();
      announce(`已导入 ${result.imported} 条课程安排${result.skipped?`，跳过 ${result.skipped} 条相同安排`:''}。`);
    }catch(error){
      if(seq!==sequence)return;
      draft.error=saved?'课程已保存，课表刷新失败。请关闭窗口后刷新网页。':error.message;
      draft.status=saved?'课程已保存':'未完成导入，核对内容仍保留。重试会跳过完全相同的课程。';
      find('import-error').textContent=draft.error;find('import-status').textContent=draft.status;
    }finally{if(seq===sequence){setBusy(false);updateChoices();}}
  }
  return {open(){if(!enabled)return false;updateChoices();chooser.showModal();return true;},setEnabled(value,nextOwner){
    const changedOwner=nextOwner!==undefined&&owner!==undefined&&nextOwner!==owner;
    owner=nextOwner;enabled=value;if(enabled&&!chooser)mount();
    if(!enabled||changedOwner){
      if(dialog?.open)dialog.close();if(chooser?.open)chooser.close();clearDrafts();
    }
    document.getElementById('add-course').dataset.importChoices=String(enabled);
  }};
}
