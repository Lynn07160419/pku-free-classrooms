import {verifyCampusNetwork} from './campus-verification.mjs';
import {shouldShowStartupNotice} from './notice-navigation.mjs';

let current = null, pending = null, startup = null, polling = false;
let verifying = null, lastVerification = -Infinity;
const events = new EventTarget();

export function acceptCampusStatus(state) {
  if (!state?.enabled) return;
  current = state;
  events.dispatchEvent(new CustomEvent('change', {detail:state}));
  if ((state.verification?.required || state.library_verification?.required)
      && !verifying && Date.now() - lastVerification >= 30000) {
    lastVerification = Date.now();
    verifying = verifyCampusNetwork(state).then(result => {
      if (result) acceptCampusStatus(result);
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

// Choose the announcement once. Later access checks must not reset its timer.
export function showStartupNotices(showReleaseNotice) {
  if (!startup) startup = campusStatus().then(state => {
    if (shouldShowStartupNotice() && state?.transition?.active) {
      return showReleaseNotice(state.transition);
    }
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
