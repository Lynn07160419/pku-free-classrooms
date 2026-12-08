import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../site/dist/notice-navigation.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
const origin = 'https://example.test';
const key = 'quna:notice-navigation';
function visit({path='/', referrer='', type='navigate', store=new Map(), at=1000, blocked=false}={}) {
  const document = new EventTarget(), window = new EventTarget();
  document.referrer = referrer;
  const context = vm.createContext({document, window, URL, location:new URL(origin + path),
    performance:{getEntriesByType:() => [{type}]}, queueMicrotask,
    Date:class extends Date { static now() { return at; } },
    sessionStorage:{
      getItem(k) { if (blocked) throw Error('disabled'); return store.get(k) ?? null; },
      setItem(k,v) { if (blocked) throw Error('disabled'); store.set(k,v); },
      removeItem(k) { if (blocked) throw Error('disabled'); store.delete(k); },
    },
  });
  vm.runInContext(source, context);
  return {show:context.shouldShowStartupNotice, store, window,
    async click(path, options={}) {
      const {cancel=false, target='', download=false, ...modifiers} = options;
      const link = {href:new URL(path, origin).href, target, hasAttribute:name => name==='download' && download};
      const event = new Event('click', {cancelable:true});
      Object.defineProperty(event, 'target', {value:{closest:() => link}});
      Object.assign(event, {button:0, ...modifiers});
      document.dispatchEvent(event);
      if (cancel) event.preventDefault();
      await Promise.resolve();
    },
  };
}

test('fresh opens show a notice; same-tab navigation suppresses it once; refresh shows it again', async () => {
  const first = visit(); assert.equal(first.show(), true);
  await first.click('/my/');
  const next = visit({path:'/my/',referrer:origin+'/',store:first.store});
  assert.equal(next.show(), false); assert.equal(next.show(), false);
  assert.equal(first.store.has(key), false);
  assert.equal(visit({path:'/my/',referrer:origin+'/',type:'reload',store:first.store}).show(), true);
  assert.equal(visit({path:'/my/',store:first.store}).show(), true);
});

test('multiple routes and account links keep the same visit without suppressing new tabs', async () => {
  const first = visit({path:'/my/'});
  await first.click('/?mode=range');
  const range = visit({path:'/?mode=range',referrer:origin+'/my/',store:first.store});
  assert.equal(range.show(), false);
  await range.click('/my/?account=1');
  assert.equal(visit({path:'/my/?account=1',referrer:origin+'/?mode=range',store:first.store}).show(), false);
  assert.equal(visit({path:'/my/',referrer:origin+'/?mode=range',store:new Map(first.store)}).show(), true);
});

test('reloads and history traversal override an unconsumed click marker', async () => {
  const first = visit(); await first.click('/my/');
  const copied = new Map(first.store);
  assert.equal(visit({path:'/my/',referrer:origin+'/',type:'reload',store:first.store}).show(), true);
  assert.equal(visit({path:'/my/',referrer:origin+'/',type:'back_forward',store:copied}).show(), false);
  assert.equal(visit({type:'back_forward'}).show(), false);
});

test('modified, cancelled, same-document, download and external clicks do not suppress the next opening', async () => {
  for (const [path, options] of [
    ['/my/',{ctrlKey:true}], ['/my/',{metaKey:true}], ['/my/',{shiftKey:true}], ['/my/',{button:1}],
    ['/my/',{target:'_blank'}], ['/my/',{download:true}], ['/my/',{cancel:true}],
    ['/#results',{}], ['/other-project/',{}], ['https://external.test/',{}],
  ]) {
    const first = visit(); await first.click(path,options);
    assert.equal(first.store.has(key), false, JSON.stringify({path,options}));
  }
});

test('stale, mismatched, malformed or unavailable storage never prevents startup', async () => {
  const first = visit(); await first.click('/my/');
  assert.equal(visit({path:'/my/',referrer:origin+'/',store:new Map(first.store),at:62000}).show(), true);
  assert.equal(visit({path:'/my/',referrer:'https://external.test/',store:new Map(first.store)}).show(), true);
  assert.equal(visit({path:'/?mode=range',referrer:origin+'/',store:new Map(first.store)}).show(), true);
  assert.equal(visit({store:new Map([[key,'bad json']])}).show(), true);
  const disabled = visit({blocked:true}); assert.equal(disabled.show(),true); await disabled.click('/my/');
});
