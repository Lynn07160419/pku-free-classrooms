const seenKey = 'quna:release:2026-11-16-course-entry';
let dismissed;

// Share one notice across the public query and personal timetable pages.
export function showReleaseNotice() {
  if (dismissed) return dismissed;
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      if (window[name].getItem(seenKey) === 'seen') return dismissed = Promise.resolve();
    } catch {}
  }
  dismissed = new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'release-notice';
    dialog.setAttribute('aria-labelledby', 'release-notice-title');
    dialog.setAttribute('aria-describedby', 'release-notice-message');
    dialog.innerHTML = `
      <button type="button" class="release-notice-close" aria-label="关闭更新提示">×</button>
      <h2 id="release-notice-title" tabindex="-1" autofocus>新版本已发布！</h2>
      <p id="release-notice-message">修复了课表录入界面操作反人类 的问题。欢迎记录你的第一节课～</p>
      <p class="release-notice-countdown"><span>5</span> 秒后自动关闭</p>`;
    document.body.append(dialog);
    let remaining = 5, timer;
    const show = () => {
      if (document.hidden || dialog.open) return;
      document.removeEventListener('visibilitychange', show);
      dialog.showModal();
      // Remember on display so a refresh or a second page does not repeat it.
      for (const name of ['localStorage', 'sessionStorage']) {
        try { window[name].setItem(seenKey, 'seen'); } catch {}
      }
      timer = setInterval(() => {
        if (document.hidden) return;
        remaining--;
        if (!remaining) dialog.close();
        else dialog.querySelector('.release-notice-countdown span').textContent = remaining;
      }, 1000);
    };
    dialog.querySelector('button').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      clearInterval(timer);
      dialog.remove();
      resolve();
    }, {once:true});
    document.addEventListener('visibilitychange', show);
    show();
  });
  return dismissed;
}
