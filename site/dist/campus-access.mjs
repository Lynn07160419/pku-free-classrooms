let current = null, pending = null, startup = null, entry, polling = false, activeNotice = null;
const events = new EventTarget();

export function acceptCampusStatus(state) {
  if (!state?.enabled) return;
  current = state;
  if (!entry) {
    entry = document.createElement('button');
    entry.type = 'button';
    entry.className = 'text-button campus-entry';
    entry.addEventListener('click', async () => {
      const latest = await campusStatus(true);
      if (latest) await showNotice('校园网识别', detail(latest), latest);
    });
    const parent = document.querySelector('footer') || document.querySelector('main');
    parent?.append(entry);
  }
  entry.textContent = state.account_verified ? '账号已通过校园网验证'
    : state.browser_verified ? '本浏览器已完成校园网识别' : '校园网识别';
  events.dispatchEvent(new CustomEvent('change', {detail:state}));
  if (!polling) {
    polling = true;
    setInterval(() => {if (!document.hidden) void campusStatus(true);}, 30000);
    document.addEventListener('visibilitychange', () => {if (!document.hidden) void campusStatus(true);});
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

function detail(state) {
  if (state.account_verified) return '账号已通过校园网验证，切换设备后登录这个账号即可恢复资格。严格校园网模式仍需连接校园网。';
  if (state.browser_verified) return '本浏览器已完成校园网识别。登录或注册本站账号，可以把资格绑定到账号；清理浏览数据或换设备后，登录账号即可恢复。';
  return '请连接 PKU、My BJMU 校园网，完成上网认证后重新打开本网页。北大全业务 VPN 也可使用。识别过程不需要填写北大账号密码。';
}

function showNotice(title, message, state, seconds = 0) {
  if (activeNotice) return Promise.resolve();
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    activeNotice = dialog;
    dialog.className = 'release-notice campus-notice';
    dialog.setAttribute('aria-labelledby','campus-notice-title');
    dialog.setAttribute('aria-describedby','campus-notice-message');
    dialog.innerHTML = `<button type="button" class="release-notice-close" aria-label="关闭访问提示">×</button>
      <h2 id="campus-notice-title" tabindex="-1" autofocus></h2><p id="campus-notice-message"></p>
      <p class="campus-feedback" role="status"></p><div class="campus-actions"><button type="button" class="primary campus-dismiss">知道了</button><a href="/my/?account=1" class="campus-bind" hidden>绑定账号</a></div>
      <p class="release-notice-countdown" hidden></p>`;
    dialog.querySelector('h2').textContent = title;
    dialog.querySelector('#campus-notice-message').textContent = message;
    const recognized = state.account_verified || state.browser_verified;
    dialog.querySelector('.campus-feedback').textContent = recognized
      ? state.account_verified ? '账号已通过校园网验证' : '本浏览器已完成校园网识别' : '';
    dialog.querySelector('.campus-bind').hidden = !state.browser_verified || state.account_verified;
    const countdown = dialog.querySelector('.release-notice-countdown');
    let remaining = seconds, timer;
    const show = () => {
      if (document.hidden || dialog.open) return;
      document.removeEventListener('visibilitychange',show);
      dialog.showModal();
      if (remaining) {
        countdown.hidden = false;
        countdown.textContent = `${remaining} 秒后自动关闭`;
        timer = setInterval(() => {
          if (document.hidden) return;
          if (--remaining <= 0) dialog.close();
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
      await showNotice('访问方式调整',state.transition.message,state,10);
    } else await showReleaseNotice();
  });
  return startup;
}

window.addEventListener('pageshow', async event => {
  if (!event.persisted) return;
  const state = await campusStatus(true);
  if (state?.transition?.active) await showNotice('访问方式调整',state.transition.message,state,10);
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
