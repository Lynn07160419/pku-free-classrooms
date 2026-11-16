import {coursesForReview} from './course-import-data.mjs';
import {courseLocations} from '../course-locations.mjs';
import {createBrowserRecognizer} from './image-import-browser.mjs';
import {readSpreadsheet} from './spreadsheet-browser.mjs';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const days=['一','二','三','四','五','六','日'];

export function installCourseImport({api,onImported,onManual}) {
  let chooser,dialog,enabled=false,mode='image',objectURL,request,sequence=0,rows=[],busy=false,sheets=[],sheetIndex=0;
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
          <label class="import-confirm"><input id="import-confirm" type="checkbox">我已核对课程、时间和上课周数</label>
        </div>
        <details id="import-text" hidden><summary>识别出的文字</summary><pre></pre></details>
      </div><div class="form-actions"><button type="button" class="text-button" id="import-back">更换方式</button><span id="import-count" class="muted"></span><button type="submit" class="primary" id="confirm-import" hidden>确认导入</button></div></form>
      <datalist id="import-places">${Object.keys(courseLocations).map(x=>`<option value="${esc(x)}"></option>`).join('')}</datalist>`;
    document.body.append(dialog);
    find('import-close').onclick=()=>{if(!busy||request)dialog.close();};
    find('import-back').onclick=()=>{dialog.close();chooser.showModal();};
    dialog.addEventListener('cancel',e=>{if(busy&&!request)e.preventDefault();});
    dialog.addEventListener('close',()=>{
      if(dialog.open)return;
      sequence++;request?.abort();recognizer.destroy();request=null;rows=[];busy=false;
      sheets=[];sheetIndex=0;find('import-sheet').replaceChildren();find('import-sheet-label').hidden=true;
      if(objectURL)URL.revokeObjectURL(objectURL);objectURL=null;
      find('import-preview').removeAttribute('src');find('import-original-link').removeAttribute('href');find('import-rows').replaceChildren();find('import-text').querySelector('pre').textContent='';
      find('course-import-form').reset();find('import-review').hidden=true;find('import-text').hidden=true;
      find('confirm-import').hidden=true;find('confirm-import').disabled=false;
      find('import-status').textContent='';find('import-error').textContent='';find('import-count').textContent='';
      find('import-file-name').textContent='';dialog.classList.remove('has-file');dialog.querySelector('.import-file-heading').hidden=true;
      for(const id of ['choose-image','choose-table','change-import-file','import-close','import-back','import-sheet'])find(id).disabled=false;
      find('import-review').inert=false;
    });
    find('choose-image').onclick=()=>find('course-image').click();
    find('course-image').onchange=()=>{void recognize(find('course-image').files[0]);};
    find('choose-table').onclick=()=>find('course-table').click();
    find('change-import-file').onclick=()=>find(mode==='image'?'course-image':'course-table').click();
    find('course-table').onchange=()=>{void recognize(find('course-table').files[0]);};
    find('import-sheet').onchange=()=>{
      if(sheets[sheetIndex]?.courses.length)sheets[sheetIndex].courses=[...find('import-rows').children].map((item,i)=>({...rows[i],...readRow(item),selected:item.querySelector('.import-select').checked}));
      sheetIndex=Number(find('import-sheet').value);showSheet();
    };
    dialog.addEventListener('paste',e=>{
      if(mode!=='image')return;
      const file=[...(e.clipboardData?.files||[])].find(f=>f.type.startsWith('image/'));
      if(file){e.preventDefault();void recognize(file);}
    });
    dialog.addEventListener('dragover',e=>e.preventDefault());
    dialog.addEventListener('drop',e=>{e.preventDefault();void recognize(e.dataTransfer?.files[0]);});
    find('course-import-form').onsubmit=submit;
    find('import-semester').addEventListener('input',()=>{find('import-semester').removeAttribute('aria-invalid');find('import-error').textContent='';find('import-confirm').checked=false;});
    find('import-rows').addEventListener('input',event=>{
      event.target.removeAttribute('aria-invalid');
      const changed=event.target.closest('.import-course');if(changed)changed.querySelector('.import-row-error').textContent='';
      find('import-confirm').checked=false;find('import-error').textContent='';
      for(const item of find('import-rows').children){
        const row=readRow(item);item.querySelector('.import-row-caption').textContent=`${row.title||'未命名课程'}  周${days[row.weekday]??'?'} ${row.start_time||'?'}-${row.end_time||'?'}`;
      }
      updateCount();
    });
  }
  function openImport(nextMode){
    mode=nextMode;chooser.close();dialog.dataset.mode=mode;
    find('course-import-title').textContent=mode==='image'?'导入课表截图':'导入 Excel / CSV';
    find('image-pick').hidden=mode!=='image';find('table-pick').hidden=mode!=='table';
    find('import-original').hidden=mode!=='image';
    dialog.showModal();find(mode==='image'?'choose-image':'choose-table').focus();
  }
  function showRows(){
    find('import-rows').innerHTML=rows.map((row,i)=>rowHTML(row,i)).join('');
    find('import-review').hidden=!rows.length;find('confirm-import').hidden=!rows.length;
    find('import-confirm').checked=false;
    find('import-original').open=matchMedia('(min-width:761px)').matches;
    if(rows.length)updateCount();else find('import-count').textContent='';
  }
  function showSheet(){
    const sheet=sheets[sheetIndex];rows=sheet.courses;
    find('import-error').textContent=sheet.error||'';
    find('import-status').textContent=rows.length?`读取到 ${rows.length} 条课程安排，核对后再导入。${(sheet.warnings||[]).join('')}`:'';
    showRows();
  }
  function updateCount(){
    const count=[...find('import-rows').children].filter(x=>x.querySelector('.import-select').checked).length;
    find('import-count').textContent=`已选择 ${count} 条安排`;
  }
  async function recognize(file){
    if(!file||busy)return;
    find('import-error').textContent='';
    if(file.size>8*1024*1024){find('import-error').textContent='文件请控制在 8 MB 以内';return;}
    if(mode==='image'&&!['image/png','image/jpeg','image/webp'].includes(file.type)){find('import-error').textContent='请选择 PNG、JPG 或 WebP 图片';return;}
    if(mode==='table'&&!/\.(xlsx|xls|csv)$/i.test(file.name)){find('import-error').textContent='请选择 .xlsx、.xls 或 .csv 文件';return;}
    const seq=++sequence;busy=true;request=new AbortController();
    rows=[];find('import-rows').replaceChildren();find('import-review').hidden=true;find('confirm-import').hidden=true;find('import-text').hidden=true;
    sheets=[];sheetIndex=0;find('import-sheet-label').hidden=true;
    find('import-confirm').checked=false;find('import-count').textContent='';find('choose-image').disabled=true;find('choose-table').disabled=true;
    find('import-file-name').textContent=file.name;
    dialog.classList.add('has-file');dialog.querySelector('.import-file-heading').hidden=false;find('change-import-file').disabled=true;
    find('import-status').textContent=mode==='image'?'正在识别课表…':'正在读取表格…';
    if(objectURL)URL.revokeObjectURL(objectURL);objectURL=null;
    if(mode==='image'){objectURL=URL.createObjectURL(file);find('import-preview').src=objectURL;find('import-original-link').href=objectURL;}
    try{
      if(mode==='table'){
        const result=await readSpreadsheet(file,{signal:request.signal});if(seq!==sequence)return;
        sheets=result.sheets;sheetIndex=Math.max(0,sheets.findIndex(s=>s.courses.length));
        find('import-sheet').innerHTML=sheets.map((sheet,i)=>`<option value="${i}">${esc(sheet.name)}</option>`).join('');
        find('import-sheet').value=String(sheetIndex);find('import-sheet-label').hidden=sheets.length<2;
        if(sheets.length)showSheet();else find('import-error').textContent='文件中没有工作表';
        return;
      }
      const result=await recognizer.recognize(file,{signal:request.signal,onProgress:message=>{if(seq===sequence)find('import-status').textContent=message;}});
      if(seq!==sequence)return;
      rows=result.courses||[];
      find('import-status').textContent=rows.length?`识别到 ${rows.length} 条课程安排，核对后再导入。`:'暂未识别出课程，请换一张带完整星期和节次的周课表截图。';
      find('import-text').querySelector('pre').textContent=result.text||'';find('import-text').hidden=!result.text;
      showRows();
    }catch(e){if(seq===sequence)find('import-error').textContent=e.message;}
    finally{if(seq===sequence){request=null;busy=false;find('choose-image').disabled=false;find('choose-table').disabled=false;find('change-import-file').disabled=false;find('course-image').value='';find('course-table').value='';if(find('import-error').textContent)find('import-status').textContent='';}}
  }
  function rowHTML(row,i){
    const field=(label,name,type='text',extra='')=>`<label>${label}<input name="${name}" type="${type}" value="${esc(row[name])}" ${extra}></label>`;
    return `<article class="import-course"><div class="import-row-heading"><input type="checkbox" class="import-select" ${row.selected===false?'':'checked'} aria-label="导入第 ${i+1} 条课程"><details ${i===0||!row.place||!row.weeks?'open':''}><summary><span class="import-row-caption">${esc(row.title||'未命名课程')} 周${days[row.weekday]??'?'} ${esc(row.start_time)}-${esc(row.end_time)}</span><span class="import-edit-hint">核对</span></summary>
      <div class="import-row-fields">${field('课程名称','title','text','maxlength="100"')}<label>星期<select name="weekday"><option value="">请选择</option>${days.map((d,j)=>`<option value="${j}" ${String(j)===String(row.weekday)?'selected':''}>周${d}</option>`).join('')}</select></label>
      ${field('开始时间','start_time','time','required')}${field('结束时间','end_time','time','required')}${field('上课地点','place','text','list="import-places" maxlength="100" required')}${field('教室号','room','text','maxlength="30" placeholder="体育场馆可不填"')}
      ${field('上课周数','weeks','text','placeholder="如 1-16 或 1-8,10-16" required')}<label>单 / 双周<select name="parity"><option value="">请选择</option><option value="all" ${row.parity==='all'?'selected':''}>每周</option><option value="odd" ${row.parity==='odd'?'selected':''}>单周</option><option value="even" ${row.parity==='even'?'selected':''}>双周</option></select></label></div>
      ${(row.warnings||[]).map(x=>`<p class="import-warning">${esc(x)}</p>`).join('')}<p class="import-row-error error" role="status"></p><details class="import-source"><summary>${mode==='image'?'原图文字':'原表内容'}</summary><pre>${esc(row.source)}</pre></details>
      </details></div></article>`;
  }
  function readRow(item){return Object.fromEntries([...item.querySelectorAll('[name]')].map(x=>[x.name,x.value]));}
  function markError(error,item){
    const target=error.field==='semester'?find('import-semester'):item?.querySelector(`[name="${error.field}"]`);
    if(item){item.querySelector('details').open=true;item.querySelector('.import-row-error').textContent=error.message;}
    find('import-error').textContent=error.message;
    if(target){target.setAttribute('aria-invalid','true');target.focus();target.scrollIntoView({block:'center',behavior:'smooth'});}
  }
  async function submit(e){
    e.preventDefault();if(busy)return;
    find('import-error').textContent='';dialog.querySelectorAll('[aria-invalid]').forEach(x=>x.removeAttribute('aria-invalid'));
    dialog.querySelectorAll('.import-row-error').forEach(x=>x.textContent='');
    const courses=[];
    for(const item of find('import-rows').children){
      if(!item.querySelector('.import-select').checked)continue;
      try{courses.push(...coursesForReview(readRow(item),find('import-semester').value));}
      catch(error){markError(error,item);return;}
    }
    if(!courses.length){find('import-error').textContent='请至少选择一条课程';return;}
    if(courses.length>80){find('import-error').textContent='上课周数拆分后超过 80 条安排，请分批导入';return;}
    if(!find('import-confirm').checked){find('import-error').textContent='请先核对识别结果，再勾选确认';find('import-confirm').focus();return;}
    busy=true;const seq=sequence;find('import-review').inert=true;
    for(const id of ['confirm-import','choose-image','choose-table','change-import-file','import-close','import-back','import-sheet'])find(id).disabled=true;
    find('import-status').textContent='正在导入课程…';
    let saved=false;
    try{
      const result=await api('/api/me/import/courses',{courses});saved=true;
      if(seq!==sequence)return;
      await onImported(result);dialog.close();
    }catch(error){
      find('import-error').textContent=saved?'课程已保存，课表刷新失败。请关闭窗口后刷新网页。':error.message;
      if(saved){find('confirm-import').hidden=true;find('import-status').textContent='课程已保存';}
      else find('import-status').textContent='未完成导入，核对内容仍保留。再次提交会跳过完全相同的课程。';
    }finally{busy=false;find('import-review').inert=false;for(const id of ['confirm-import','choose-image','choose-table','change-import-file','import-close','import-back','import-sheet'])find(id).disabled=false;}
  }
  return {open(){if(!enabled)return false;chooser.showModal();return true;},setEnabled(value){
    enabled=value;if(enabled&&!chooser)mount();
    if(!enabled){if(dialog?.open)dialog.close();if(chooser?.open)chooser.close();}
    document.getElementById('add-course').dataset.importChoices=String(enabled);
  }};
}
