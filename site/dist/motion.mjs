// Change application state synchronously; motion only bridges the new presentation.
const preference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const transitions = new WeakMap();
const activeTransitions = new Set();
let announcement, announcementTimer, announcementFrame, announcementVersion = 0;

function release(state) {
  activeTransitions.delete(state);
  if (transitions.get(state.element) === state) transitions.delete(state.element);
}

function stop(state) {
  if (!state) return;
  release(state);
  state.animation?.cancel();
}

function stopTransitions() {
  for (const state of activeTransitions) stop(state);
}

function milliseconds(value, fallback) {
  const match = value.trim().match(/^([\d.]+)(ms|s)$/);
  return match ? Number(match[1]) * (match[2] === 's' ? 1000 : 1) : fallback;
}

function directionSign(direction) {
  if (direction === 'forward') return 1;
  if (direction === 'backward') return -1;
  return Math.sign(Number(direction) || 0);
}

/**
 * Run change exactly once now, then reveal the updated element. Returns change's
 * result, not an animation promise. Use direction -1/1 only on a surface whose
 * geometry is not used by sticky children or a positioned picker.
 */
export function transitionContent(element, change, {direction = 0} = {}) {
  if (typeof change !== 'function') throw new TypeError('transitionContent needs a change function');
  if (!element || typeof element !== 'object') return change();

  const previous = transitions.get(element);
  const canAnimate = !preference?.matches && !globalThis.document?.hidden
    && typeof element.animate === 'function' && typeof globalThis.getComputedStyle === 'function';
  const visible = canAnimate && previous?.animation ? getComputedStyle(element) : null;
  // CSSStyleDeclaration is live in browsers: copy values before canceling.
  const interrupted = visible ? {opacity: visible.opacity, transform: visible.transform} : null;
  stop(previous);
  const state = {element, animation: null, moves: false};
  transitions.set(element, state);

  let result;
  try {
    result = change();
  } catch (error) {
    release(state);
    throw error;
  }
  // A nested transition for the same element owns its presentation.
  if (transitions.get(element) !== state) return result;
  if (!canAnimate || !element.isConnected || element.dataset?.motion === 'off'
      || !element.getClientRects().length || result?.then) {
    release(state);
    return result;
  }

  const style = getComputedStyle(element);
  const duration = milliseconds(style.getPropertyValue('--motion-duration-content'), 160);
  const endOpacity = Number(style.opacity);
  if (!duration || !endOpacity || style.visibility !== 'visible') {
    release(state);
    return result;
  }
  const start = {opacity: interrupted ? interrupted.opacity : String(endOpacity * .6)};
  const end = {opacity: style.opacity};
  const sign = directionSign(direction);
  const hasOwnTransform = [style.transform, style.translate, style.rotate, style.scale]
    .some(value => value && value !== 'none');
  if ((sign || previous?.moves) && !hasOwnTransform) {
    const distance = parseFloat(style.getPropertyValue('--motion-distance-content')) || 8;
    start.transform = interrupted && previous.moves
      ? interrupted.transform : `translateX(${sign * distance}px)`;
    end.transform = 'none';
    state.moves = true;
  }

  try {
    state.animation = element.animate([start, end], {
      duration,
      easing: style.getPropertyValue('--motion-ease-out').trim() || 'cubic-bezier(.2,.8,.2,1)',
      fill: 'both',
    });
    activeTransitions.add(state);
    // Cancellation is normal during rapid input and reduced-motion changes.
    state.animation.finished.then(() => stop(state), () => release(state));
  } catch {
    // An unsupported animation option must not undo a successful state change.
    release(state);
  }
  return result;
}

/** Use this for deliberate user navigation, not live updates or pointer tracking. */
export function scrollBehavior() {
  return preference?.matches ? 'instant' : 'smooth';
}

function announcementHost() {
  const dialogs = [...document.querySelectorAll('dialog[open]:not(.guide-dialog)')];
  // Keep the live region inside a modal's non-inert subtree when one is open.
  return dialogs.at(-1) || document.body;
}

function ensureAnnouncement(visual) {
  if (!announcement) {
    const live = document.createElement('div');
    live.className = 'motion-live';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    announcement = {live, toast: null, native: false};
  }
  if (visual && !announcement.toast) {
    const toast = document.createElement('div');
    toast.className = 'motion-announcement';
    toast.setAttribute('aria-hidden', 'true');
    const native = typeof toast.showPopover === 'function';
    if (native) toast.setAttribute('popover', 'manual');
    else toast.hidden = true;
    document.body.append(toast);
    Object.assign(announcement, {toast, native});
  }
  return announcement;
}

function dismissAnnouncement() {
  clearTimeout(announcementTimer);
  if (announcementFrame !== undefined) cancelAnimationFrame(announcementFrame);
  announcementFrame = undefined;
  if (!announcement) return;
  announcement.live.textContent = '';
  if (!announcement.toast) return;
  if (announcement.native) {
    if (announcement.toast.matches(':popover-open')) announcement.toast.hidePopover();
  } else announcement.toast.hidden = true;
}

/**
 * Brief, plain-text feedback with no focus or scroll change. A newer message
 * replaces the previous one. Returns a dismiss function; announce('') clears it.
 * Pass {visual:false} when an existing message only needs polite announcement.
 */
export function announce(message, {visual = true} = {}) {
  const text = String(message ?? '').trim();
  if (!globalThis.document?.body) return () => {};
  const version = ++announcementVersion;
  dismissAnnouncement();
  if (!text) return () => {};
  const {live, toast, native} = ensureAnnouncement(visual);
  announcementHost().append(live);
  if (visual) {
    toast.textContent = text;
    if (native) toast.showPopover();
    else {
      announcementHost().append(toast);
      toast.hidden = false;
    }
  }
  // A separate frame lets an already-mounted live region announce repeated text.
  announcementFrame = requestAnimationFrame(() => {
    announcementFrame = undefined;
    if (version === announcementVersion) live.textContent = text;
  });
  const dismiss = () => { if (version === announcementVersion) dismissAnnouncement(); };
  announcementTimer = setTimeout(dismiss, 4500);
  return dismiss;
}

const preferenceChanged = () => {
  if (preference.matches) stopTransitions();
};
if (typeof preference?.addEventListener === 'function') preference.addEventListener('change', preferenceChanged);
else preference?.addListener?.(preferenceChanged);
globalThis.document?.addEventListener('visibilitychange', () => {
  if (document.hidden) stopTransitions();
});
globalThis.addEventListener?.('pagehide', () => {
  stopTransitions();
  announcementVersion++;
  dismissAnnouncement();
});
