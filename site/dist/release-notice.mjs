import {announce} from './motion.mjs';

let dismissed;

// Reading, selecting, or focusing a notice pauses its timer. Its lifecycle never
// moves focus away from the work underneath.
export function presentNotice(notice, {seconds = 20, announcement = ''} = {}) {
  let remaining = Math.max(0, Number(seconds) || 0) * 1000;
  let previousTick = 0, timer = 0, closeTimer = 0, closing = false, finished = false, shown = false;
  let hovering = false, keepVisible = false, wasPaused = false;
  let resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  const countdown = notice.querySelector('.release-notice-countdown');
  const pause = notice.querySelector('.release-notice-pause');
  const timing = notice.querySelector('.release-notice-timing');

  function selectionInside() {
    const selection = document.getSelection();
    return selection && !selection.isCollapsed
      && (notice.contains(selection.anchorNode) || notice.contains(selection.focusNode));
  }
  function paused() {
    return document.hidden || hovering || keepVisible
      || document.querySelector('dialog[open]:not(.guide-dialog)')
      || notice.contains(document.activeElement) || selectionInside();
  }
  function renderTiming() {
    const isPaused = paused();
    notice.dataset.paused = String(Boolean(isPaused));
    if (countdown) countdown.textContent = isPaused
      ? `${Math.ceil(remaining / 1000)} 秒 · 已暂停自动关闭`
      : `${Math.ceil(remaining / 1000)} 秒后自动关闭`;
    if (pause) {
      pause.textContent = keepVisible ? '继续计时' : '保留提示';
      pause.setAttribute('aria-pressed', String(keepVisible));
    }
  }
  function tick() {
    const now = Date.now(), isPaused = paused();
    if (previousTick && !wasPaused && !isPaused) remaining = Math.max(0, remaining - (now - previousTick));
    previousTick = now;
    wasPaused = isPaused;
    if (shown && !closing && remaining <= 0 && !isPaused && seconds > 0) close();
    else renderTiming();
  }
  function readingChanged() { if (!closing) tick(); }
  const enter = () => { hovering = true; readingChanged(); };
  const leave = () => { hovering = false; readingChanged(); };
  const togglePause = () => { keepVisible = !keepVisible; readingChanged(); };
  function escape(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || !shown || closing
      || document.querySelector('dialog[open]')
      || [...document.querySelectorAll('.field-picker')].some(picker => picker.getClientRects().length)) return;
    event.preventDefault();
    close();
  }
  function finish() {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    clearTimeout(closeTimer);
    document.removeEventListener('visibilitychange', visibilityChanged);
    document.removeEventListener('selectionchange', readingChanged);
    document.removeEventListener('keydown', escape);
    window.removeEventListener('pagehide', pageHide);
    notice.hidden = true;
    // Preserve the document-level close notification used by account links.
    notice.dispatchEvent(new Event('close'));
    notice.remove();
    document.dispatchEvent(new CustomEvent('noticechange'));
    resolveClosed();
  }
  function close({immediate = false} = {}) {
    if (closing) { if (immediate) finish(); return; }
    closing = true;
    clearInterval(timer);
    notice.dataset.noticeState = 'closing';
    if (immediate || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
    else {
      const value = getComputedStyle(notice).getPropertyValue('--motion-duration-exit').trim();
      const duration = value.endsWith('ms') ? parseFloat(value) : value.endsWith('s') ? parseFloat(value) * 1000 : 120;
      closeTimer = setTimeout(finish, Number.isFinite(duration) ? duration : 120);
    }
  }
  const pageHide = () => close({immediate:true});
  function show() {
    if (shown || closing || document.hidden) return;
    shown = true;
    notice.hidden = false;
    notice.dataset.noticeState = 'open';
    previousTick = Date.now();
    wasPaused = paused();
    renderTiming();
    if (announcement) announce(announcement, {visual:false});
    timer = setInterval(tick, 250);
    document.dispatchEvent(new CustomEvent('noticechange'));
  }
  function visibilityChanged() { shown ? readingChanged() : show(); }

  notice.hidden = true;
  notice.addEventListener('pointerenter', enter);
  notice.addEventListener('pointerleave', leave);
  notice.addEventListener('focusin', readingChanged);
  notice.addEventListener('focusout', () => queueMicrotask(readingChanged));
  pause?.addEventListener('click', togglePause);
  notice.querySelectorAll('.release-notice-close, .release-notice-dismiss')
    .forEach(button => button.addEventListener('click', () => close()));
  document.addEventListener('visibilitychange', visibilityChanged);
  document.addEventListener('selectionchange', readingChanged);
  document.addEventListener('keydown', escape);
  window.addEventListener('pagehide', pageHide);
  if (timing) timing.hidden = !seconds;
  document.body.append(notice);
  show();
  return {closed, close};
}

// Share one notice across the public query and personal timetable pages.
export function showReleaseNotice({message, auto_close_seconds: seconds} = {}) {
  if (dismissed) return dismissed;
  if (!message) return Promise.resolve();
  const notice = document.createElement('aside');
  notice.className = 'release-notice';
  notice.setAttribute('role', 'region');
  notice.setAttribute('aria-labelledby', 'release-notice-title');
  notice.setAttribute('aria-describedby', 'release-notice-message');
  notice.innerHTML = `
    <button type="button" class="release-notice-close" aria-label="关闭更新提示">×</button>
    <h2 id="release-notice-title">版本更新</h2>
    <button type="button" class="notice-summary" aria-controls="release-notice-message" aria-expanded="false" hidden></button>
    <p id="release-notice-message"></p>
    <div class="release-notice-timing"><p class="release-notice-countdown" aria-hidden="true"></p>
      <button type="button" class="release-notice-pause" aria-pressed="false">保留提示</button>
      <button type="button" class="release-notice-dismiss">知道了</button></div>`;
  const content = notice.querySelector('#release-notice-message');
  content.textContent = message;
  const summary = notice.querySelector('.notice-summary');
  // Only the long reservation announcement has a condensed version.
  // Future or operational messages must be shown in full.
  if (summary && message.startsWith('北大空间的预约信息接入啦') && message.includes('意见反馈')) {
    const brief = '北大空间预约每 3 小时更新，欢迎留言反馈。';
    function toggle(open) {
      summary.hidden = false;
      summary.setAttribute('aria-expanded', String(open));
      summary.textContent = open ? '收起详情' : brief + ' 查看详情';
      content.hidden = !open;
    }
    summary.addEventListener('click', () => toggle(content.hidden));
    toggle(false);
  }
  dismissed = presentNotice(notice, {seconds, announcement:'版本更新。' + message}).closed;
  return dismissed;
}
