import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../site/dist/theme.js', import.meta.url), 'utf8');
function fixture({saved, dark=false, blocked=false}={}) {
  const store = new Map(saved ? [['quna:theme',saved]] : []);
  const root = {dataset:{}};
  const window = new EventTarget(), document = new EventTarget(), system = new EventTarget(), compact = new EventTarget();
  system.matches = dark; compact.matches = false;
  const inputs = ['light','dark','system'].map(value => ({value,checked:false,nextElementSibling:{textContent:''},matches:() => true}));
  const options = new EventTarget(); options.querySelectorAll = () => inputs;
  const trigger = new EventTarget(); trigger.setAttribute = () => {}; trigger.focus = () => {};
  const picker = new EventTarget(); picker.querySelector = selector => selector==='.theme-trigger' ? trigger : options;
  picker.classList = {toggle() {}}; picker.closest = () => null; picker.contains = () => false;
  document.documentElement = root; document.querySelector = () => picker;
  const context = vm.createContext({document,window,queueMicrotask,
    matchMedia:query => query.includes('prefers-color') ? system : compact,
    localStorage:{getItem:key => { if(blocked)throw Error('disabled');return store.get(key); },setItem:(key,value) => {if(blocked)throw Error('disabled');store.set(key,value);}},
  });
  vm.runInContext(source,context);
  const beforePaint = {...root.dataset};
  document.dispatchEvent(new Event('DOMContentLoaded'));
  return {root,store,inputs,beforePaint,labels:()=>inputs.map(input=>input.nextElementSibling.textContent),
    open() { trigger.dispatchEvent(new Event('click')); },
    isOpen() { return !options.hidden; },
    blur(target=null) { const event=new Event('focusout');Object.defineProperty(event,'relatedTarget',{value:target});picker.dispatchEvent(event); },
    choose(value) {const event=new Event('change');Object.defineProperty(event,'target',{value:inputs.find(input=>input.value===value)});options.dispatchEvent(event);},
    systemDark(value) {system.matches=value;system.dispatchEvent(new Event('change'));},
    otherTab(value) {store.set('quna:theme',value);const event=new Event('storage');Object.defineProperty(event,'key',{value:'quna:theme'});window.dispatchEvent(event);},
    restore(value) {store.set('quna:theme',value);window.dispatchEvent(new Event('pageshow'));},
  };
}

test('saved choice is applied before the body paints, with system as the default', () => {
  assert.deepEqual(fixture({dark:true}).beforePaint,{themePreference:'system',theme:'dark'});
  assert.deepEqual(fixture({saved:'light',dark:true}).beforePaint,{themePreference:'light',theme:'light'});
  assert.equal(fixture({saved:'dark'}).beforePaint.theme,'dark');
  assert.equal(fixture({saved:'invalid',dark:true}).beforePaint.themePreference,'system');
});
test('all three choices update immediately, persist, and only system responds to OS changes', () => {
  const f=fixture();assert.deepEqual(f.labels(),['光明地爬行','阴暗地爬行','跟随地自习']);
  f.choose('dark');assert.equal(f.root.dataset.theme,'dark');assert.equal(f.store.get('quna:theme'),'dark');
  assert.deepEqual(f.labels(),['光明地爬行','阴暗地自习','跟随地爬行']);
  f.systemDark(false);assert.equal(f.root.dataset.theme,'dark');
  f.choose('light');f.systemDark(true);assert.equal(f.root.dataset.theme,'light');
  assert.deepEqual(f.labels(),['光明地自习','阴暗地爬行','跟随地爬行']);
  f.choose('system');assert.equal(f.root.dataset.theme,'dark');f.systemDark(false);assert.equal(f.root.dataset.theme,'light');
  assert.deepEqual(f.inputs.filter(input=>input.checked).map(input=>input.value),['system']);
  assert.deepEqual(f.labels(),['光明地爬行','阴暗地爬行','跟随地自习']);
});
test('other tabs and restored pages synchronize their preference without reloading', () => {
  const f=fixture();f.otherTab('dark');assert.equal(f.root.dataset.theme,'dark');
  assert.deepEqual(f.labels(),['光明地爬行','阴暗地自习','跟随地爬行']);
  f.restore('light');assert.equal(f.root.dataset.theme,'light');
  assert.deepEqual(f.labels(),['光明地自习','阴暗地爬行','跟随地爬行']);
});
test('blocked storage still allows theme selection for the current page', () => {
  const f=fixture({blocked:true});f.choose('dark');assert.equal(f.root.dataset.theme,'dark');
});
test('losing browser focus keeps the menu open, while tabbing outside closes it', () => {
  const f=fixture();f.open();assert(f.isOpen());f.blur();assert(f.isOpen());f.blur({});assert(!f.isOpen());
});
