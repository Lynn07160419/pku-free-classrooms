// Some mobile browsers pan and shrink the visual viewport without resizing
// the layout viewport. Others resize both. Measure the part we can use.
const viewport=window.visualViewport;
const mobile=matchMedia('(max-width: 760px), (pointer: coarse)');
const root=document.documentElement;
const editable='textarea, input:not([type]), input:is([type=text],[type=search],[type=password],[type=number],[type=date],[type=time],[type=datetime-local])';
let width=innerWidth,restingHeight=innerHeight,frame=0;

function showField(field,top,bottom){
  // Only move the containing scroll area. Scrolling the document behind a
  // dialog can move the entire page when the keyboard is dismissed.
  // The wide layout also scrolls the building menu independently. The seat
  // fields and confirmation are its last rows, below any validation message.
  const menu=field.closest('.building-options');
  if(menu&&menu.scrollHeight>menu.clientHeight)menu.scrollTop=menu.scrollHeight;
  const scroller=field.closest('.course-form-body,.course-import-body,.feedback-body,.field-picker,dialog');
  if(scroller){
    const box=scroller.getBoundingClientRect();
    top=Math.max(top,box.top+scroller.clientTop);
    bottom=Math.min(bottom,box.top+scroller.clientTop+scroller.clientHeight);
  }else{
    const header=document.querySelector('body > header');
    if(header&&getComputedStyle(header).position==='sticky')top=Math.max(top,header.getBoundingClientRect().bottom);
  }
  const rect=field.getBoundingClientRect();
  if(!rect.height||bottom<=top)return;
  const gap=Math.min(10,Math.max(0,(bottom-top-rect.height)/2));
  top+=gap;bottom-=gap;
  let first=rect.top,last=rect.bottom;
  function include(node){
    if(!node)return;
    const box=node.getBoundingClientRect();
    if(box.height&&Math.max(last,box.bottom)-Math.min(first,box.top)<=bottom-top){
      first=Math.min(first,box.top);
      last=Math.max(last,box.bottom);
    }
  }
  // Keep the field first, then a nearby error, the action and its label.
  const descriptions=(field.getAttribute('aria-describedby')||'').split(' ').filter(Boolean).map(id=>document.getElementById(id));
  for(const node of descriptions)if(node?.matches('.error,.field-error'))include(node);
  if(field.closest('.capacity-inputs'))include(document.getElementById('place-done'));
  else if(!field.closest('.course-form-body,.course-import-body,.feedback-body')){
    include(field.form?.querySelector('button.primary,button[type=submit]:not(.danger)'));
  }
  include(field.labels?.[0]);
  for(const node of descriptions)include(node);
  const delta=first<top?first-top:last>bottom?last-bottom:0;
  if(Math.abs(delta)<1)return;
  const options={top:delta,behavior:'instant'};
  if(scroller)scroller.scrollBy(options);
  else window.scrollBy(options);
}

function update(){
  frame=0;
  const field=document.activeElement;
  const typing=field?.matches(editable)&&!field.readOnly&&!field.classList.contains('web-native');
  if(width!==innerWidth){width=innerWidth;restingHeight=innerHeight;}
  const height=Math.min(innerHeight,viewport?.height||innerHeight);
  const top=Math.max(0,viewport?.offsetTop||0);
  const enabled=mobile.matches&&Math.abs((viewport?.scale||1)-1)<.02;
  const shrinking=Math.max(restingHeight,innerHeight)-height>72;
  if(!enabled||!shrinking||(!typing&&!root.hasAttribute('data-keyboard'))){
    if(!typing)restingHeight=innerHeight;
    if(root.hasAttribute('data-keyboard')){
      root.removeAttribute('data-keyboard');
      for(const key of ['--keyboard-height','--keyboard-top','--keyboard-bottom'])root.style.removeProperty(key);
    }
    return;
  }
  root.dataset.keyboard=height<300?'short':'open';
  root.style.setProperty('--keyboard-height',height+'px');
  root.style.setProperty('--keyboard-top',top+'px');
  root.style.setProperty('--keyboard-bottom',Math.max(0,innerHeight-top-height)+'px');
  if(typing)showField(field,top,top+height);
}

function schedule(){
  if(!frame)frame=requestAnimationFrame(update);
}
document.addEventListener('focusin',schedule);
document.addEventListener('focusout',schedule);
document.addEventListener('input',event=>{
  if(!event.isComposing&&event.target.closest?.('.capacity-inputs,.study-seat-range'))schedule();
});
window.addEventListener('resize',schedule);
viewport?.addEventListener('resize',schedule);
viewport?.addEventListener('scroll',schedule);
