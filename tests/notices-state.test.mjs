import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Execute the real modules against a small DOM and deterministic clock.
// These tests cover state, events and focus intent; browser layout stays in
// the corresponding *-browser.cjs suites.
class TestEvent {
  constructor(type, options = {}) { this.type = type; Object.assign(this, options); }
  preventDefault() { this.defaultPrevented = true; }
}
class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, callback, options = {}) {
    const listeners = this.listeners.get(type) || [];
    listeners.push({callback, capture:options === true || !!options.capture, once:!!options.once});
    this.listeners.set(type, listeners);
  }
  removeEventListener(type, callback) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item.callback !== callback));
  }
  dispatchEvent(event) {
    event.target ||= this;
    const path = [];
    for (let parent = this.parentElement; parent; parent = parent.parentElement) path.push(parent);
    const invoke = (target, capture) => {
      for (const item of [...(target.listeners.get(event.type) || [])]) {
        if (capture !== null && item.capture !== capture) continue;
        item.callback(event);
        if (item.once) target.removeEventListener(event.type, item.callback);
      }
    };
    for (const parent of [...path].reverse()) invoke(parent, true);
    invoke(this, null);
    if (event.bubbles) for (const parent of path) invoke(parent, false);
    return !event.defaultPrevented;
  }
}
const flush = () => new Promise(setImmediate);
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
};

function fixture({seed = {}, reduced = true} = {}) {
  let now = 1000, serial = 0, focused = true;
  const jobs = new Map(), focusCalls = [], scrollCalls = [], animations = [], announcements = [];
  const document = new Events(), window = new Events(), media = new Events();
  media.matches = reduced;
  document.isConnected = true;
  const tokens = {'--motion-duration-content':'160ms', '--motion-duration-exit':'120ms', '--motion-ease-out':'ease-out'};
  class Element extends Events {
    constructor(tag = 'div') {
      super(); this.tagName = tag.toUpperCase(); this.children = []; this.attributes = new Map();
      this.dataset = {}; this.style = {setProperty(name, value) { this[name] = value; }};
      this.hidden = false; this.className = ''; this._text = ''; this.value = '';
      this.clientWidth = 1000; this.clientHeight = 800; this.offsetWidth = 350; this.offsetHeight = 220;
      this.classList = {
        add:name => { this.className = [...new Set([...this.className.split(' '), name])].filter(Boolean).join(' '); },
        remove:name => { this.className = this.className.split(' ').filter(item => item !== name).join(' '); },
        toggle:(name, force) => { const add = force ?? !this.className.split(' ').includes(name); this.classList[add ? 'add' : 'remove'](name); return add; },
      };
    }
    get isConnected() { return !!this.parentElement?.isConnected; }
    get open() { return this.attributes.has('open'); }
    set open(value) { value ? this.attributes.set('open', '') : this.attributes.delete('open'); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    set textContent(value) { this._text = String(value); this.replaceChildren(); }
    set innerHTML(html) {
      this._text = ''; this.replaceChildren();
      const stack = [this];
      for (const token of html.match(/<\/?[^>]+>|[^<]+/g) || []) {
        if (token.startsWith('</')) { stack.pop(); continue; }
        if (!token.startsWith('<')) { stack.at(-1)._text += token; continue; }
        const [, tag, attributes] = token.match(/^<([\w-]+)([^>]*)>/) || [];
        if (!tag) continue;
        const element = new Element(tag);
        for (const [, name, value] of attributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) element.setAttribute(name, value || '');
        stack.at(-1).append(element);
        if (!['br', 'input', 'img', 'hr'].includes(tag)) stack.push(element);
      }
    }
    append(...children) {
      for (const child of children) { child.remove(); child.parentElement = this; this.children.push(child); }
    }
    insertBefore(child, anchor) {
      this.append(child);
      if (anchor) { this.children.pop(); this.children.splice(this.children.indexOf(anchor), 0, child); }
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parentElement = null;
      this.children = []; this.append(...children);
    }
    remove() {
      if (this.parentElement?.children) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
      this.parentElement = null;
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
      if (name === 'class') this.className = value;
      if (name === 'id') this.id = value;
      if (name === 'hidden') this.hidden = true;
      if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = value;
    }
    getAttribute(name) { return name === 'class' ? this.className : this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    hasAttribute(name) { return this.attributes.has(name); }
    matches(selector) {
      if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()));
      const parts = selector.trim().split(/\s+/);
      if (parts.length > 1) {
        if (!this.matches(parts.pop())) return false;
        const ancestor = parts.join(' ');
        for (let parent = this.parentElement; parent instanceof Element; parent = parent.parentElement) if (parent.matches(ancestor)) return true;
        return false;
      }
      for (const [, excluded] of selector.matchAll(/:not\(([^)]+)\)/g)) if (this.matches(excluded)) return false;
      selector = selector.replace(/:not\([^)]+\)/g, '');
      const tag = selector.match(/^[a-z][\w-]*/i)?.[0];
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      const id = selector.match(/#([\w-]+)/)?.[1];
      if (id && this.id !== id) return false;
      for (const [, name] of selector.matchAll(/\.([\w-]+)/g)) if (!this.className.split(' ').includes(name)) return false;
      for (const [, name, value] of selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        if (!this.hasAttribute(name) || (value !== undefined && this.getAttribute(name) !== value)) return false;
      }
      return true;
    }
    querySelectorAll(selector) {
      return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest?.(selector) || null; }
    contains(element) { return element === this || this.children.some(child => child.contains(element)); }
    focus(options) {
      const previous = document.activeElement;
      focusCalls.push({element:this, options}); document.activeElement = this;
      if (previous !== this) { previous?.dispatchEvent(new TestEvent('focusout', {bubbles:true})); this.dispatchEvent(new TestEvent('focusin', {bubbles:true})); }
    }
    click() { this.dispatchEvent(new TestEvent('click', {bubbles:true, button:0})); }
    show() { this.open = true; (this.querySelector('button') || this).focus(); }
    close() { this.open = false; this.dispatchEvent(new TestEvent('close')); }
    scrollIntoView(options) { scrollCalls.push({element:this, options}); }
    getBoundingClientRect() {
      if (this.rect) return this.rect;
      const left = parseFloat(this.style.left) || 0, top = parseFloat(this.style.top) || 0;
      return {left, top, right:left + this.offsetWidth, bottom:top + this.offsetHeight, width:this.offsetWidth, height:this.offsetHeight};
    }
    getClientRects() {
      for (let element = this; element instanceof Element; element = element.parentElement) {
        if (element.hidden || (element.tagName === 'DIALOG' && !element.open)) return [];
      }
      return this.isConnected ? [this.getBoundingClientRect()] : [];
    }
    animate() {
      const animation = {cancelled:false, cancel() { this.cancelled = true; }};
      animations.push(animation); return animation;
    }
  }
  document.body = new Element('body'); document.body.parentElement = document;
  document.documentElement = new Element('html'); document.activeElement = document.body;
  document.hidden = false; document.selection = {isCollapsed:true}; document.getSelection = () => document.selection;
  document.hasFocus = () => focused;
  document.createElement = tag => new Element(tag);
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  document.querySelector = selector => selector === 'body > header' ? document.body.querySelector('header') : document.body.querySelector(selector);
  document.getElementById = id => document.querySelector('#' + id);
  const store = new Map(Object.entries(seed));
  window.localStorage = {getItem:key => store.get(key) ?? null, setItem:(key, value) => store.set(key, value)};
  const sessionStore = new Map();
  window.sessionStorage = {getItem:key => sessionStore.get(key) ?? null, setItem:(key, value) => sessionStore.set(key, value)};
  const schedule = (callback, delay = 0, interval = false) => {
    jobs.set(++serial, {callback, at:now + delay, delay, interval}); return serial;
  };
  const context = vm.createContext({
    document, window, Event:TestEvent, CustomEvent:TestEvent, EventTarget:Events, AbortSignal,
    Date:class extends Date { static now() { return now; } },
    setTimeout:(callback, delay) => schedule(callback, delay),
    setInterval:(callback, delay) => schedule(callback, delay, true),
    clearTimeout:id => jobs.delete(id), clearInterval:id => jobs.delete(id),
    requestAnimationFrame:callback => schedule(callback, 16), queueMicrotask,
    matchMedia:() => media, innerHeight:800,
    getComputedStyle:element => ({position:element.tagName === 'HEADER' ? 'sticky' : 'static', getPropertyValue:name => tokens[name] || ''}),
    ResizeObserver:class { observe() {} }, MutationObserver:class { observe() {} },
    transitionContent:(_element, change) => change(), scrollBehavior:() => reduced ? 'instant' : 'smooth',
    announce:(message, options) => announcements.push({message, options}),
    shouldShowStartupNotice:() => true,
  });
  return {
    context, document, window, media, Element, store, focusCalls, scrollCalls, animations, announcements,
    load(name) {
      const source = fs.readFileSync(new URL('../site/dist/' + name + '.mjs', import.meta.url), 'utf8')
        .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
      vm.runInContext(source, context, {filename:name + '.mjs'});
      return context;
    },
    advance(milliseconds) {
      const end = now + milliseconds;
      while (true) {
        const next = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        const [key, job] = next; now = job.at;
        if (job.interval) job.at += job.delay; else jobs.delete(key);
        job.callback();
      }
      now = end;
    },
    emit(target, type, options) { target.dispatchEvent(new TestEvent(type, options)); },
    setWindowFocus(value) { focused = value; this.emit(window, value ? 'focus' : 'blur'); },
  };
}

const update = {active:true, message:'预约信息与意见反馈', auto_close_seconds:20};

test('release notice stays non-modal and expires after twenty seconds even for returning users', async () => {
  const f = fixture({seed:{'quna:release:2026-11-17-capacity-mobile':'seen'}}), api = f.load('release-notice'), closed = api.showReleaseNotice(update);
  const notice = f.document.querySelector('.release-notice');
  assert.equal(notice.tagName, 'ASIDE'); assert.equal(notice.getAttribute('role'), 'region');
  assert.equal(notice.querySelector('[autofocus]'), null);
  assert.equal(f.focusCalls.length, 0); assert.equal(f.announcements[0].options.visual, false);
  assert.equal(api.showReleaseNotice(update), closed);
  f.advance(19999); assert(notice.isConnected);
  f.advance(1); await closed; assert(!notice.isConnected);
  assert.equal(f.focusCalls.length, 0);
  await api.showReleaseNotice(update); assert.equal(f.document.querySelector('.release-notice'), null);
});

test('reading, focus, selection, manual retention, hidden tabs and editors pause notices', async t => {
  const cases = {
    hover(f, notice) { f.emit(notice, 'pointerenter'); return () => f.emit(notice, 'pointerleave'); },
    focus(f, notice) { notice.querySelector('.release-notice-pause').focus(); return () => f.document.body.focus(); },
    selection(f, notice) { f.document.selection = {isCollapsed:false, anchorNode:notice, focusNode:notice}; f.emit(f.document, 'selectionchange'); return () => { f.document.selection = {isCollapsed:true}; f.emit(f.document, 'selectionchange'); }; },
    retention(_f, notice) { notice.querySelector('.release-notice-pause').click(); return () => notice.querySelector('.release-notice-pause').click(); },
    hidden(f) { f.document.hidden = true; f.emit(f.document, 'visibilitychange'); return () => { f.document.hidden = false; f.emit(f.document, 'visibilitychange'); }; },
    editor(f) { const editor = new f.Element('dialog'); f.document.body.append(editor); editor.show(); return () => editor.close(); },
  };
  for (const [name, pause] of Object.entries(cases)) await t.test(name, async () => {
    const f = fixture(), api = f.load('release-notice'), closed = api.showReleaseNotice(update);
    const notice = f.document.querySelector('.release-notice');
    f.advance(2000); const resume = pause(f, notice); f.advance(25000);
    assert(notice.isConnected); assert.match(notice.querySelector('.release-notice-countdown').textContent, /暂停/);
    resume(); await flush(); f.advance(18500); await closed; assert(!notice.isConnected);
  });
});

test('page hide finishes an in-flight dismissal and preserves one close event', async () => {
  const f = fixture({reduced:false}), api = f.load('release-notice');
  let closes = 0; f.document.addEventListener('close', () => closes++, true);
  const closed = api.showReleaseNotice(update), notice = f.document.querySelector('.release-notice');
  notice.querySelector('.release-notice-close').click(); assert(notice.isConnected);
  f.emit(f.window, 'pagehide'); await closed; f.advance(1000);
  assert(!notice.isConnected); assert.equal(closes, 1); assert.equal(f.focusCalls.length, 0);
});

const pendingStatus = {
  enabled:true, allowed:true, mode:'public', browser_verified:false, account_verified:false,
  transition:update, verification:{required:true},
};
const verifiedStatus = {
  ...pendingStatus, browser_verified:true,
  verification:{required:false},
};
function campusFixture() {
  const f = fixture(), verification = deferred();
  f.context.verifyCampusNetwork = () => verification.promise;
  f.load('release-notice'); const api = f.load('campus-access');
  api.acceptCampusStatus(pendingStatus);
  return {...f, api, verification};
}

test('verification in the background never changes the update or restarts its timer', async () => {
  const f = campusFixture(), changes = [];
  f.api.watchCampusStatus(state => changes.push(state));
  const startup = f.api.showStartupNotices(f.api.showReleaseNotice); await flush();
  const notice = f.document.querySelector('.release-notice');
  assert.match(notice.querySelector('.release-notice-countdown').textContent, /20 秒/);
  f.advance(3000); f.verification.resolve(verifiedStatus); await flush();
  assert.equal(f.document.querySelector('.release-notice'), notice);
  assert.equal(notice.querySelector('#release-notice-title').textContent, '版本更新');
  assert.equal(notice.querySelector('#release-notice-message').textContent, update.message);
  assert.equal(f.announcements.length, 1);
  assert.match(notice.querySelector('.release-notice-countdown').textContent, /17 秒/);
  assert.equal(changes.at(-1), verifiedStatus);
  f.advance(16999); assert(notice.isConnected); f.advance(1); await startup; assert(!notice.isConnected);
});

test('late verification stays silent without reopening or disturbing an input', async () => {
  const f = campusFixture(), startup = f.api.showStartupNotices(f.api.showReleaseNotice); await flush();
  f.document.querySelector('.release-notice-dismiss').click(); await startup;
  const input = new f.Element('input'); input.value = '正在写的内容'; f.document.body.append(input); input.focus();
  const focusCount = f.focusCalls.length;
  f.verification.resolve(verifiedStatus); await flush();
  assert.equal(f.document.querySelector('.release-notice'), null);
  assert.equal(f.announcements.length, 1);
  assert.equal(f.announcements[0].message, '版本更新。' + update.message);
  assert.equal(f.announcements.at(-1).options.visual, false);
  assert.equal(f.document.activeElement, input); assert.equal(input.value, '正在写的内容'); assert.equal(f.focusCalls.length, focusCount);
});

test('the same announcement covers both verified states, and expiry does not reveal an older notice', async () => {
  for (const field of ['browser_verified','account_verified']) {
    const f = campusFixture();
    f.api.acceptCampusStatus({...verifiedStatus, browser_verified:false, [field]:true});
    const startup = f.api.showStartupNotices(f.api.showReleaseNotice);
    await flush();
    assert.equal(f.document.querySelector('#release-notice-message').textContent, update.message);
    assert.match(f.document.querySelector('.release-notice-countdown').textContent, /20 秒/);
    f.advance(20000); await startup;
  }
  const f = campusFixture();
  f.api.acceptCampusStatus({...pendingStatus, transition:{...update, active:false}});
  await f.api.showStartupNotices(f.api.showReleaseNotice);
  assert.equal(f.document.querySelector('.release-notice'), null);
});

test('internal navigation keeps access checks but does not present another startup notice', async () => {
  const f = campusFixture();
  let releaseCalls = 0;
  f.context.shouldShowStartupNotice = () => false;
  await f.api.showStartupNotices(async () => { releaseCalls++; });
  assert.equal(f.document.querySelector('.release-notice'), null);
  assert.equal(releaseCalls, 0);
  f.verification.resolve(verifiedStatus); await flush();
  assert.equal((await f.api.campusStatus()).browser_verified, true);
  assert.equal(f.document.querySelector('.release-notice'), null);
});

test('restoring a cached page checks current access without reopening its dismissed notice', async () => {
  const f = campusFixture(), startup = f.api.showStartupNotices(f.api.showReleaseNotice); await flush();
  f.document.querySelector('.release-notice-dismiss').click(); await startup;
  f.context.fetch = async () => ({ok:true, json:async () => verifiedStatus});
  f.emit(f.window, 'pageshow', {persisted:true}); await flush();
  assert.equal((await f.api.campusStatus()).browser_verified, true);
  assert.equal(f.document.querySelector('.release-notice'), null);
});

test('only an explicit access refusal creates the campus gate', () => {
  const f = campusFixture(), container = new f.Element();
  for (const state of [{}, {allowed:true}]) { f.api.renderCampusGate(container, state); assert.equal(container.children.length, 0); }
  f.api.renderCampusGate(container, {allowed:false, mode:'verified'}); assert.equal(container.children.length, 1);
});

function guideFixture(options = {}) {
  const f = fixture(options), startup = deferred();
  const header = new f.Element('header'); header.rect = {left:0, top:0, right:1000, bottom:100, width:1000, height:100};
  const main = new f.Element('main'), navigation = new f.Element('nav'); navigation.className = 'site-nav';
  header.append(navigation); f.document.body.append(header, main);
  for (const [id, href] of [['range-mode', '/?mode=range'], ['timetable-link', '/my/']]) {
    const link = new f.Element('a'); link.setAttribute('id', id); link.setAttribute('href', href); navigation.append(link);
  }
  const controls = new f.Element(); controls.className = 'query-controls'; controls.rect = {left:80, top:160, right:500, bottom:220};
  const buildings = new f.Element(); buildings.className = 'building-picker'; buildings.rect = {left:650, top:400, right:900, bottom:460};
  const onlyFree = new f.Element('label'); onlyFree.setAttribute('id', 'only-free-control');
  const checkbox = new f.Element('input'); checkbox.setAttribute('id', 'only-free'); onlyFree.append(checkbox);
  main.append(controls, buildings, onlyFree);
  Object.assign(f.context, {
    installMobileShell() {}, showReleaseNotice() {},
    showStartupNotices:() => startup.promise,
    watchCampusStatus:callback => callback({allowed:true}),
  });
  const api = f.load('guide'); api.installGuide('classrooms');
  const ready = () => { f.document.documentElement.dataset.pageReady = 'true'; f.emit(f.document, 'page-ready'); };
  return {...f, api, startup, ready, checkbox, guide:f.document.querySelector('.guide-dialog')};
}

test('automatic guide waits for data, notices and idle time without focus or scroll changes', async () => {
  const f = guideFixture();
  f.advance(5000); assert(!f.guide.open);
  f.ready(); f.advance(5000); assert(!f.guide.open);
  f.startup.resolve(); await flush();
  f.advance(1799); assert(!f.guide.open); f.advance(1); assert(f.guide.open);
  assert.equal(f.focusCalls.length, 0); assert.equal(f.scrollCalls.length, 0);
  assert.equal(f.store.get('xushi-guide:done'), 'seen');
  f.guide.querySelector('.guide-skip').click(); f.advance(5000); assert(!f.guide.open);
});

test('unfinished input and active gestures defer the first guide until the user is idle', async t => {
  const cases = {
    input(f) { const input = new f.Element('input'); f.document.body.append(input); input.focus(); return () => f.document.body.focus(); },
    pointer(f) { f.emit(f.document, 'pointerdown'); return () => f.emit(f.document, 'pointerup'); },
    composition(f) { f.emit(f.document, 'compositionstart'); return () => f.emit(f.document, 'compositionend'); },
    background(f) { f.setWindowFocus(false); return () => f.setWindowFocus(true); },
    selection(f) { f.document.selection = {isCollapsed:false}; f.emit(f.document, 'selectionchange'); return () => { f.document.selection = {isCollapsed:true}; f.emit(f.document, 'selectionchange'); }; },
    disclosure(f) { const details = new f.Element('details'); details.open = true; f.document.body.append(details); return () => { details.open = false; f.emit(details, 'toggle'); }; },
  };
  for (const [name, begin] of Object.entries(cases)) await t.test(name, async () => {
    const f = guideFixture(); f.startup.resolve(); await flush(); const end = begin(f); f.ready();
    f.advance(5000); assert(!f.guide.open); end(); await flush();
    f.advance(1799); assert(!f.guide.open); f.advance(1); assert(f.guide.open);
  });
});

test('legacy records suppress the automatic guide while manual replay and live practice still work', async () => {
  const f = guideFixture({seed:{'xushi-guide:timetable':'seen'}});
  f.ready(); f.startup.resolve(); await flush(); f.advance(5000); assert(!f.guide.open);
  f.document.querySelector('.guide-entry button').click(); assert(f.guide.open);
  const next = f.guide.querySelector('.guide-next'); next.click(); next.click();
  f.checkbox.checked = true; f.checkbox.click();
  assert.match(f.guide.querySelector('#guide-description').textContent, /筛选已生效/);
  assert.equal(f.checkbox.checked, true); assert.equal(f.store.get('xushi-guide:done'), 'seen');
  f.guide.querySelector('.guide-skip').click(); assert(!f.guide.open);
});

test('manual guide starts before background readiness and scrolling cancels step motion', () => {
  const f = guideFixture({reduced:false});
  f.document.querySelector('.guide-entry button').click(); assert(f.guide.open); assert(f.focusCalls.length > 0);
  f.guide.querySelector('.guide-next').click();
  const movement = f.animations.at(-1); assert(movement);
  f.emit(f.window, 'scroll'); f.advance(16);
  assert(movement.cancelled); assert.equal(f.animations.length, 1);
});
