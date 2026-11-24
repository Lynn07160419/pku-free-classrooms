import {verifyCampusNetwork} from './campus-verification.mjs';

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
      // A delayed network response may arrive after the transition notice closed.
      if (justVerified && startup && !activeNotice) void showNotice(result);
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

function updateNotice(dialog, state) {
  const recognized = state.browser_verified || state.account_verified;
  dialog.dataset.recognized = String(Boolean(recognized));
  dialog.querySelector('#campus-notice-title').textContent = recognized ? '校园网验证成功' : '访问方式调整';
  dialog.querySelector('#campus-notice-message').textContent = recognized
    ? '该来源已通过校园网验证，可以放心使用。如果你有别的设备、别的浏览器也需要验证哦'
    : state.transition.message;
}

function showNotice(state) {
  if (activeNotice) return Promise.resolve();
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    activeNotice = dialog;
    dialog.className = 'release-notice campus-notice';
    dialog.setAttribute('aria-labelledby','campus-notice-title');
    dialog.setAttribute('aria-describedby','campus-notice-message');
    dialog.innerHTML = `<button type="button" class="release-notice-close" aria-label="关闭访问提示">×</button>
      <h2 id="campus-notice-title" tabindex="-1" autofocus></h2><p id="campus-notice-message"></p>
      <div class="campus-actions"><button type="button" class="primary campus-dismiss">知道了</button></div>
      <p class="release-notice-countdown" hidden></p>`;
    updateNotice(dialog, state);
    const countdown = dialog.querySelector('.release-notice-countdown');
    let recognized = dialog.dataset.recognized;
    let remaining = state.transition.auto_close_seconds ?? (recognized === 'true' ? 10 : 30), timer;
    const show = () => {
      if (document.hidden || dialog.open) return;
      document.removeEventListener('visibilitychange',show);
      dialog.showModal();
      if (remaining) {
        countdown.hidden = false;
        countdown.textContent = `${remaining} 秒后自动关闭`;
        timer = setInterval(() => {
          if (document.hidden) return;
          if (dialog.dataset.recognized !== recognized) {
            recognized = dialog.dataset.recognized;
            remaining = recognized === 'true' ? 10 : 30;
          } else remaining--;
          if (remaining <= 0) dialog.close();
          else countdown.textContent = `${remaining} 秒后自动关闭`;
        },1000);
      }
    };
    const close = () => dialog.close();
    dialog.querySelector('.release-notice-close').onclick = close;
    dialog.querySelector('.campus-dismiss').onclick = close;
    const pageHide = () => {if (dialog.open) dialog.close();};
    window.addEventListener('pagehide',pageHide);
    dialog.addEventListener('close', () => {
      clearInterval(timer);document.removeEventListener('visibilitychange',show);
      window.removeEventListener('pagehide',pageHide);dialog.remove();activeNotice=null;resolve();
    },{once:true});
    document.body.append(dialog);
    document.addEventListener('visibilitychange',show);
    show();
  });
}

export function showStartupNotices(showReleaseNotice) {
  if (startup) return startup;
  startup = campusStatus().then(async state => {
    if (state?.transition?.active) {
      // Deliberately no localStorage/sessionStorage/date-based suppression.
      await showNotice(state);
    } else await showReleaseNotice();
  });
  return startup;
}

window.addEventListener('pageshow', async event => {
  if (!event.persisted) return;
  const state = await campusStatus(true);
  if (state?.transition?.active) await showNotice(state);
});

export function renderCampusGate(container, state, retry) {
  container.replaceChildren();
  const panel = document.createElement('div');panel.className = 'campus-gate';
  const heading = document.createElement('h2');
  heading.textContent = state.mode === 'strict' ? '请连接校园网后使用' : '请先完成校园网识别';
  const description = document.createElement('p');
  description.textContent = state.mode === 'strict'
    ? '当前采用严格校园网限制。请连接校园网或北大全业务 VPN 后重试。'
    : '在校园网打开一次即可识别当前浏览器；已经验证过账号的用户，登录后也可以使用。';
  const actions = document.createElement('div');actions.className = 'campus-actions';
  const button = document.createElement('button');button.type='button';button.className='primary';button.textContent='重新检测';
  button.onclick = async () => {button.disabled=true;await campusStatus(true);await retry?.();button.disabled=false;};
  actions.append(button);
  if (state.mode !== 'strict') {
    const link = document.createElement('a');link.href='/my/?account=1';link.textContent='登录已验证账号';actions.append(link);
  }
  panel.append(heading,description,actions);container.append(panel);
}
