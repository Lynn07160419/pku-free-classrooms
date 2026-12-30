import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Execute the real selector code with a small DOM and a synchronous motion stub.
// This checks lifecycle and coordinates, not browser rendering or keyboard UI.
const source=fs.readFileSync(new URL('../site/dist/field-pickers.mjs',import.meta.url),'utf8')
  .replace(/^import .*;\n/m,'').replace(/^export /gm,'')
  +'\nglobalThis.pickerTest={open,close,position,requestPosition,fields,state:()=>({active,panel,retiring:retiring.size})};';

function fixture({native=true,exit=true,reduced=false}={}){
  let document,serial=0,reads=0;
  const frames=new Map(),timers=new Map(),motions=[];
  class Events {
    constructor(){this.listeners=new Map();}
    addEventListener(type,callback){const list=this.listeners.get(type)||[];list.push(callback);this.listeners.set(type,list);}
    dispatchEvent(event){
      event.target ||= this;
      this['on'+event.type]?.(event);
      for(const callback of this.listeners.get(event.type)||[])callback(event);
      if(event.bubbles&&!event.stopped)this.parentElement?.dispatchEvent(event);
      return !event.defaultPrevented;
    }
  }
  class Event {
    constructor(type,options={}){this.type=type;Object.assign(this,options);}
    preventDefault(){this.defaultPrevented=true;}
    stopPropagation(){this.stopped=true;}
  }
  class Element extends Events {
    constructor(tag='div'){
      super();this.tagName=tag.toUpperCase();this.children=[];this.attributes=new Map();this.dataset={};this.style={};
      this.className='';this.textContent='';this.value='';this.labels=[];this.inert=false;this.disabled=false;
      this.classList={
        add:name=>{this.className=[...new Set([...this.className.split(' ').filter(Boolean),name])].join(' ');},
        toggle:(name,force)=>{const set=new Set(this.className.split(' ').filter(Boolean));const add=force??!set.has(name);if(add)set.add(name);else set.delete(name);this.className=[...set].join(' ');return add;},
      };
    }
    get isConnected(){return this===document.body||this.parentElement?.isConnected||false;}
    get firstElementChild(){return this.children[0];}
    get selectedOptions(){return this.options.filter(option=>option.value===this.value);}
    append(...children){for(const child of children){child.remove();child.parentElement=this;this.children.push(child);}}
    replaceChildren(...children){for(const child of this.children)child.parentElement=null;this.children=[];this.append(...children);}
    remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(child=>child!==this);this.parentElement=null;}
    setAttribute(name,value){this.attributes.set(name,String(value));}
    getAttribute(name){return this.attributes.get(name)??null;}
    removeAttribute(name){this.attributes.delete(name);}
    matches(selector){
      if(selector.includes(','))return selector.split(',').some(part=>this.matches(part.trim()));
      if(selector===':popover-open')return !!this.popoverOpen;
      if(selector.includes(':not(:disabled)')){if(this.disabled)return false;selector=selector.replace(':not(:disabled)','');}
      if(selector.startsWith('.'))return this.className.split(' ').includes(selector.slice(1));
      const attr=selector.match(/^\[([^=]+)="([^"]*)"\]$/);
      if(attr){const value=attr[1].startsWith('data-')?this.dataset[attr[1].slice(5)]:this.getAttribute(attr[1]);return value===attr[2];}
      return this.tagName===selector.toUpperCase();
    }
    querySelectorAll(selector){return this.children.flatMap(child=>[...(child.matches(selector)?[child]:[]),...child.querySelectorAll(selector)]);}
    querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
    closest(selector){return this.matches(selector)?this:this.parentElement?.closest(selector)||null;}
    contains(element){return element===this||this.children.some(child=>child.contains(element));}
    focus(){document.activeElement=this;}
    click(){this.dispatchEvent(new Event('click',{bubbles:true}));}
    getBoundingClientRect(){
      if(this.rect){reads++;return this.rect;}
      const width=Math.min(292,parseFloat(this.style.maxWidth)||292),height=Math.min(440,parseFloat(this.style.maxHeight)||440);
      const left=parseFloat(this.style.left)||0,top=parseFloat(this.style.top)||0;
      return {left,top,width,height,right:left+width,bottom:top+height};
    }
    showPopover(){this.popoverOpen=true;this.dispatchEvent(new Event('toggle',{newState:'open'}));}
    hidePopover(){
      if(!this.popoverOpen)return;
      this.popoverOpen=false;
      if(exit&&!media.matches){let finish;this.animation={playState:'running',finished:new Promise(resolve=>finish=resolve),finish(){this.playState='finished';finish();}};}
      this.dispatchEvent(new Event('toggle',{newState:'closed'}));
    }
    getAnimations(){return this.animation?[this.animation]:[];}
  }
  if(!native)Element.prototype.showPopover=undefined;
  const media=new Events();media.matches=reduced;
  document=new Events();document.body=new Element('body');document.documentElement=new Element('html');document.createElement=tag=>new Element(tag);document.hidden=false;
  const window=new Events();window.visualViewport=new Events();Object.assign(window.visualViewport,{offsetLeft:0,offsetTop:0,width:393,height:800});
  const context={document,window,HTMLElement:Element,Event,Intl,Date,Map,Promise,Math,Number,String,RegExp,Object,
    innerWidth:393,innerHeight:800,matchMedia:()=>media,getComputedStyle:()=>({scrollPaddingTop:'0px'}),
    setTimeout:callback=>{timers.set(++serial,callback);return serial;},clearTimeout:id=>timers.delete(id),
    requestAnimationFrame:callback=>{frames.set(++serial,callback);return serial;},cancelAnimationFrame:id=>frames.delete(id),
    MutationObserver:class{observe(){}},queueMicrotask,
    transitionContent:(element,change,options)=>{motions.push({element,options});return change();},
  };
  vm.runInNewContext(source,context,{filename:'field-pickers.mjs'});
  const api=context.pickerTest;
  function entry(type='select',host=document.body){
    const el=new Element(type==='select'?'select':'input');el.type=type;el.value=type==='select'?'a':type==='date'?'2026-11-15':'10:10';el.setAttribute('aria-label','选择');
    if(type==='select')el.options=['a','b','c'].map(value=>({value,textContent:value,get selected(){return el.value===value;}}));
    const trigger=new Element('button');trigger.append(new Element('span'));trigger.rect={left:24,top:80,right:304,bottom:124,width:280,height:44};
    const wrap=new Element('span');wrap.append(el,trigger);host.append(wrap);const item={el,trigger,wrap};api.fields.set(el,item);return item;
  }
  return {api,document,window,media,Element,Event,entry,timers,frames,motions,
    flushFrames(){const pending=[...frames.values()];frames.clear();for(const callback of pending)callback();},
    flushTimers(){const pending=[...timers.values()];timers.clear();for(const callback of pending)callback();},
    get reads(){return reads;},resetReads(){reads=0;},
  };
}

test('date choices keep coverage in the menu and accessible label while the button stays compact',()=>{
  const f=fixture(),day=f.entry();
  day.el.options[1].textContent='周一 01/04 · 预约和考试';
  day.el.options[1].dataset={shortLabel:'周一 01/04'};
  f.api.open(day);
  const choice=f.api.state().panel.querySelectorAll('.picker-option')[1];
  assert.equal(choice.textContent,'周一 01/04 · 预约和考试');
  choice.click();
  assert.equal(day.trigger.firstElementChild.textContent,'周一 01/04');
  assert.match(day.trigger.getAttribute('aria-label'),/预约和考试/);
});

test('native close preserves exit, while a new picker clears the retired panel',async()=>{
  const f=fixture(),first=f.entry(),second=f.entry('time');f.api.open(first);const old=f.api.state().panel;
  f.api.close();assert(old.isConnected);assert(old.inert);assert.equal(first.trigger.getAttribute('aria-expanded'),'false');assert.equal(f.document.activeElement,first.trigger);assert.equal(f.api.state().retiring,1);
  f.api.open(second);assert(!old.isConnected);assert.equal(f.api.state().retiring,0);assert.equal(f.document.body.querySelectorAll('.field-picker').length,1);
  const current=f.api.state().panel;f.api.close();current.animation.finish();await new Promise(setImmediate);
  assert(!current.isConnected);assert.equal(f.timers.size,0);
});

test('rapid switching, native dismissal, reduced motion and page hide leave no orphan',()=>{
  const f=fixture(),a=f.entry(),b=f.entry('date');
  for(let i=0;i<12;i++)f.api.open(i%2?a:b);
  assert.equal(f.document.body.querySelectorAll('.field-picker').length,1);
  const current=f.api.state().panel;current.hidePopover();assert.equal(f.api.state().active,null);assert.equal(a.trigger.getAttribute('aria-expanded'),'false');
  f.media.matches=true;f.media.dispatchEvent(new f.Event('change'));assert(!current.isConnected);
  f.media.matches=false;f.api.open(a);f.window.dispatchEvent(new f.Event('pagehide'));
  assert.equal(f.document.body.querySelectorAll('.field-picker').length,0);assert.equal(f.frames.size,0);assert.equal(f.timers.size,0);
});

test('no popover API, missing exit animation and reduced-motion close immediately',()=>{
  for(const options of [{native:false},{exit:false},{reduced:true}]){
    const f=fixture(options),a=f.entry();f.api.open(a);const current=f.api.state().panel;f.api.close();assert(!current.isConnected);assert.equal(f.api.state().retiring,0);
  }
});

test('an unfinished exit has a bounded cleanup fallback',()=>{
  const f=fixture(),a=f.entry();f.api.open(a);const current=f.api.state().panel;f.api.close();assert(current.isConnected);f.flushTimers();assert(!current.isConnected);assert.equal(f.api.state().retiring,0);
});

test('month navigation retains controls and arrow navigation retains date focus',()=>{
  const f=fixture(),a=f.entry('date');f.api.open(a);const panel=f.api.state().panel;
  const next=panel.querySelector('[aria-label="下个月"]');next.click();assert.equal(f.document.activeElement,next);next.click();assert.equal(panel.querySelector('[aria-label="下个月"]'),next);
  const prev=panel.querySelector('[aria-label="上个月"]');prev.click();assert.equal(f.document.activeElement,prev);
  const first=panel.querySelector('[data-date="2026-12-01"]');first.dispatchEvent(new f.Event('keydown',{key:'ArrowLeft',bubbles:true}));assert.equal(f.document.activeElement.dataset.date,'2026-11-30');
  assert.deepEqual(f.motions.map(m=>m.options.direction),[1,1,-1,-1]);
});

test('hour back restores the source hour; choosing emits the original value events once',()=>{
  const f=fixture(),a=f.entry('time'),events=[];a.el.addEventListener('input',()=>events.push('input'));a.el.addEventListener('change',()=>events.push('change'));
  f.api.open(a);const panel=f.api.state().panel;const hours=panel.querySelectorAll('.picker-time-grid')[0],hour=hours.children[10];hour.click();
  panel.querySelector('.picker-time-back').click();assert.equal(f.document.activeElement,hour);assert(!hours.hidden);
  hour.click();const minutes=panel.querySelectorAll('.picker-time-grid')[1];minutes.children[3].click();
  assert.equal(a.el.value,'10:15');assert.deepEqual(events,['input','change']);assert.equal(f.document.activeElement,a.trigger);
});

test('viewport and scroll bursts share one positioning frame inside visual bounds',()=>{
  const f=fixture(),a=f.entry('date');f.api.open(a);f.flushFrames();f.resetReads();
  Object.assign(f.window.visualViewport,{offsetLeft:20,offsetTop:40,width:250,height:260});
  for(let i=0;i<20;i++){
    f.window.visualViewport.dispatchEvent(new f.Event('resize'));f.window.visualViewport.dispatchEvent(new f.Event('scroll'));
    f.window.dispatchEvent(new f.Event('resize'));f.document.dispatchEvent(new f.Event('scroll'));
  }
  assert.equal(f.frames.size,1);f.flushFrames();assert.equal(f.reads,1);
  const rect=f.api.state().panel.getBoundingClientRect();assert(rect.left>=28&&rect.right<=262);assert(rect.top>=48&&rect.bottom<=292);
});
