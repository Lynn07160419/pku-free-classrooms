// Only same-tab navigation within this app suppresses the next startup notice.
// Reloads and newly opened tabs still get the current announcement.
const navigationKey = 'quna:notice-navigation';
const maxAge = 60000;

function appAddress(value) {
  if (!value) return null;
  try {
    const url = new URL(value, location.href);
    if (url.origin !== location.origin
        || !['/', '/index.html', '/my/', '/my/index.html', '/admin/', '/admin/index.html'].includes(url.pathname)) return null;
    return url.origin + url.pathname.replace(/index\.html$/, '') + url.search;
  } catch { return null; }
}

function arrivingFromApp() {
  let marker;
  try {
    marker = JSON.parse(sessionStorage.getItem(navigationKey));
    sessionStorage.removeItem(navigationKey);
  } catch {}
  const type = performance.getEntriesByType('navigation')[0]?.type;
  if (type === 'reload') return false;
  if (type === 'back_forward') return true;
  return Boolean(marker && marker.to === appAddress(location.href)
    && marker.from === appAddress(document.referrer)
    && Date.now() >= marker.at && Date.now() - marker.at < maxAge);
}

const showOnArrival = !arrivingFromApp();
export function shouldShowStartupNotice() { return showOnArrival; }

document.addEventListener('click', event => {
  const link = event.target.closest?.('a[href]');
  if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
      || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
  const from = appAddress(location.href), to = appAddress(link.href);
  if (!from || !to || from === to) return;
  // Wait until all click handlers have had a chance to cancel this navigation.
  queueMicrotask(() => {
    if (event.defaultPrevented) return;
    try { sessionStorage.setItem(navigationKey, JSON.stringify({from, to, at:Date.now()})); } catch {}
  });
});

window.addEventListener('pageshow', event => {
  if (event.persisted) {
    try { sessionStorage.removeItem(navigationKey); } catch {}
  }
});
