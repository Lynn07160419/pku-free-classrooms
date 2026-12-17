import './keyboard.mjs';

// A pending IME candidate is visible in .value, but is not yet user input.
// Capture once so controls added later (including imported rows) work too.
const composing=new WeakSet();
document.addEventListener('compositionstart',e=>composing.add(e.target),true);
for(const type of ['compositionend','blur']){
  document.addEventListener(type,e=>composing.delete(e.target),true);
}

export function isComposing(event){
  return event.isComposing||event.keyCode===229||composing.has(event.target);
}

// Keep candidate keys in the input method. Page shortcuts must not treat them
// as confirmation of a time, dismissal of a dialog or a form submission.
let candidateKey=null;
document.addEventListener('keydown',event=>{
  if((event.key!=='Enter'&&event.key!=='Escape')||!isComposing(event))return;
  if(!event.target.matches?.('input,textarea'))return;
  event.stopPropagation();
  // Native popovers otherwise close and search fields clear on Escape.
  if(event.key==='Escape'&&event.target.closest('[popover], input[type=search]'))event.preventDefault();
  // The browser may fire change and submit/cancel in this key's default
  // action, even if compositionend has just fired (keyCode 229).
  candidateKey=event;
  setTimeout(()=>{if(candidateKey===event)candidateKey=null;},0);
},true);
for(const type of ['submit','cancel']){
  document.addEventListener(type,event=>{
    const field=document.activeElement;
    if(!composing.has(field)&&candidateKey?.target!==field)return;
    const ownsField=type==='submit'?field?.form===event.target:event.target.contains(field);
    if(!ownsField)return;
    event.preventDefault();
    event.stopPropagation();
  },true);
}

export function onCommittedInput(root,handle){
  // Browsers may or may not send a final input after compositionend. Some
  // mobile keyboards also finish an edit with just a change on focus loss.
  const committed=new WeakMap();
  const isText=field=>['text','search','textarea'].includes(field.type);
  root.addEventListener('focusin',({target})=>{
    if(isText(target))committed.set(target,target.value);
  });
  function update(event){
    if(isComposing(event))return;
    const field=event.target;
    if(isText(field)){
      if(committed.get(field)===field.value)return;
      committed.set(field,field.value);
    }else if(event.type==='change'||event.type==='focusout')return;
    handle(event);
  }
  for(const type of ['input','compositionend','change','focusout'])root.addEventListener(type,update);
}
