const seenKey = 'quna:release:2026-11-17-capacity-mobile';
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
      <h2 id="release-notice-title" tabindex="-1" autofocus>版本更新</h2>
      <p id="release-notice-message">新版本已发布，现在可以按照座位数挑教室啦<br>手机端界面优化，欢迎体验～<br>截图/Excel/csv 识别课表火热测试中，蹲蹲反馈！</p>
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
