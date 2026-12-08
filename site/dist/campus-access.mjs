import {verifyCampusNetwork} from './campus-verification.mjs';
import {presentNotice} from './release-notice.mjs';
import {announce,transitionContent} from './motion.mjs';
import {shouldShowStartupNotice} from './notice-navigation.mjs';

let current = null, pending = null, startup = null, polling = false, activeNotice = null;
let verifying = null, lastVerification = -Infinity;
const events = new EventTarget();

export function acceptCampusStatus(state) {
  if (!state?.enabled) return;
  current = state;
  if (activeNotice) updateNotice(activeNotice, state);
  events.dispatchEvent(new CustomEvent('change', {detail:state}));
  if ((state.verification?.required || state.library_verification?.required)
      && !verifying && Date.now() - lastVerification >= 30000) {
    lastVerification = Date.now();
    verifying = verifyCampusNetwork(state).then(result => {
      if (!result) return;
      const justVerified = !current?.browser_verified && !current?.account_verified
        && (result.browser_verified || result.account_verified);
      acceptCampusStatus(result);
      // A delayed verification result must not reopen a notice the user dismissed.
      if (justVerified && startup && !activeNotice) announce('校园网验证成功。' + recognizedMessage, {visual:false});
    }).catch(() => {}).finally(() => {verifying = null;});
  }
  if (!polling) {
    polling = true;
    setInterval(() => {if (!document.hidden) void campusStatus(true);}, 30000);
    document.addEventListener('visibilitychange', () => {if (!document.hidden) void campusStatus(true);});
    window.addEventListener('online', () => {lastVerification=-Infinity;void campusStatus(true);});
  }
}

export function watchCampusStatus(callback) {
  events.addEventListener('change', event => callback(event.detail));
  if (current) callback(current);
}

export function campusStatus(refresh = false) {
  if (pending) return pending;
  if (!refresh && current) return Promise.resolve(current);
  pending = fetch('/api/access/status', {credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(8000)})
    .then(async response => {
      if (response.status === 404) return null;
      if (!response.ok) throw Error('暂时无法读取校园网识别状态');
      const state = await response.json();
      acceptCampusStatus(state);
      return state;
    }).catch(() => null).finally(() => {pending = null;});
  return pending;
}

const recognizedMessage = '该来源已通过校园网验证，可以放心使用。如果你有别的设备、别的浏览器也需要验证哦';
const noticeSeconds = state => state.transition?.auto_close_seconds
  ?? (state.browser_verified || state.account_verified ? 10 : 30);

function updateNotice(active, state) {
  const {element, handle} = active;
  const recognized = String(Boolean(state.browser_verified || state.account_verified));
  const title = recognized === 'true' ? '校园网验证成功' : '访问方式调整';
  const message = (recognized === 'true' ? recognizedMessage : state.transition?.message || '')
    + '\n\n批量优化了操作问题，欢迎使用&反馈～';
  const changed = element.dataset.recognized !== recognized;
  if (element.querySelector('#campus-notice-title').textContent !== title
      || element.querySelector('#campus-notice-message').textContent !== message) {
    const update = () => {
      element.querySelector('#campus-notice-title').textContent = title;
      element.querySelector('#campus-notice-message').textContent = message;
    };
    if (handle) {
      transitionContent(element.querySelector('.campus-notice-content'), update);
      announce(title + '。' + message, {visual:false});
    } else update();
  }
  element.dataset.recognized = recognized;
  if (changed) handle?.reset(noticeSeconds(state));
}

function showNotice(state) {
  if (activeNotice) return activeNotice.handle.closed;
  const element = document.createElement('aside');
  element.className = 'release-notice campus-notice';
  element.setAttribute('role','region');
  element.setAttribute('aria-labelledby','campus-notice-title');
  element.setAttribute('aria-describedby','campus-notice-message');
  element.innerHTML = `<button type="button" class="release-notice-close" aria-label="关闭访问提示">×</button>
    <div class="campus-notice-content"><h2 id="campus-notice-title"></h2><p id="campus-notice-message"></p></div>
    <div class="campus-actions"><button type="button" class="campus-dismiss">知道了</button></div>
    <div class="release-notice-timing"><p class="release-notice-countdown" aria-hidden="true"></p>
      <button type="button" class="release-notice-pause" aria-pressed="false">保留提示</button></div>`;
  const active = {element, handle:null};
  activeNotice = active;
  updateNotice(active, state);
  active.handle = presentNotice(element, {
    seconds:noticeSeconds(state),
    announcement:element.querySelector('#campus-notice-title').textContent + '。'
      + element.querySelector('#campus-notice-message').textContent,
  });
  return active.handle.closed.then(() => { if (activeNotice === active) activeNotice = null; });
}

export function showStartupNotices(showReleaseNotice) {
  if (startup) return startup;
  startup = campusStatus().then(async state => {
    if (!shouldShowStartupNotice()) return;
    if (state?.transition?.active) {
      await showNotice(state);
    } else await showReleaseNotice();
  });
  return startup;
}

window.addEventListener('pageshow', async event => {
  if (!event.persisted) return;
  // Returning to a cached page refreshes access status without another notice.
  await campusStatus(true);
});

export function renderCampusGate(container, state, retry) {
  container.replaceChildren();
  if (state?.allowed !== false) return;
  const panel = document.createElement('div');panel.className = 'campus-gate';
  const heading = document.createElement('h2');
  heading.textContent = state.mode === 'strict' ? '请连接校园网后使用' : '请先完成校园网识别';
  const description = document.createElement('p');
  description.textContent = state.mode === 'strict'
    ? '当前采用严格校园网限制。请连接校园网或北大全业务 VPN 后重试。'
    : '在校园网打开一次即可识别当前浏览器；已经验证过账号的用户，登录后也可以使用。';
  const actions = document.createElement('div');actions.className = 'campus-actions';
  const button = document.createElement('button');button.type='button';button.className='primary';button.textContent='重新检测';
  button.onclick = async () => {
    button.disabled = true;button.setAttribute('aria-busy','true');button.textContent = '正在检测…';
    try { await campusStatus(true);await retry?.(); }
    finally { button.disabled = false;button.removeAttribute('aria-busy');button.textContent = '重新检测'; }
  };
  actions.append(button);
  if (state.mode !== 'strict') {
    const link = document.createElement('a');link.href='/my/?account=1';link.textContent='登录已验证账号';actions.append(link);
  }
  panel.append(heading,description,actions);container.append(panel);
}
