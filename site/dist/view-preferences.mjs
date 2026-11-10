// View choices belong to the device layout, not to a user's course data.
export const compactViewport = matchMedia('(max-width: 760px)');
export function readView(page, allowed, fallback) {
  try {
    const value = localStorage.getItem(`xushi:view:${page}:${compactViewport.matches ? 'mobile' : 'desktop'}`);
    if (allowed.includes(value)) return value;
  } catch {}
  return fallback;
}
export function saveView(page, value) {
  try { localStorage.setItem(`xushi:view:${page}:${compactViewport.matches ? 'mobile' : 'desktop'}`, value); } catch {}
}
