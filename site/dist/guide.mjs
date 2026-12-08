import {showReleaseNotice} from './release-notice.mjs';
import {installMobileShell} from './mobile-shell.mjs';
import {showStartupNotices,watchCampusStatus} from './campus-access.mjs';
import {announce,scrollBehavior,transitionContent} from './motion.mjs';

const rangeLink = '.site-nav a[href="/?mode=range"]';
const timetableLink = '.site-nav a[href="/my/"]';
const rangeNavigationStep = {
  target: rangeLink, title: '安排一段自习时间',
  description: '点「安排一段时间」，选好开始时间和结束时间，即可查看全程可用的教室。',
  action: rangeLink, finishOnClick: true,
};

function classroomSteps() {
  const range = document.getElementById('range-mode').hasAttribute('aria-current');
  const steps = [
    {
      target: '.query-controls', title: '选好自习时间',
      description: range ? '选好日期、开始时间和结束时间，查询结果会自动更新。'
        : '打开「空闲教室」就能查看此刻的结果。改选日期或时间，结果会自动更新。',
    },
    {
      target: '.building-picker', title: '选择地点和座位数',
      description: '点开地点可选教学楼、楼层，也能填写最少或最多座位数。留空就是不限。点「离我最近」并允许定位后，教学楼会按距离排序。',
    },
    {
      target: '#only-free-control', title: '查看可用教室',
      description: '试着勾选或取消勾选。列表和时间表都会随之更新。',
      action: '#only-free',
      feedback: input => input.checked ? '筛选已生效，结果只显示符合当前时间条件的教室。' : '已恢复显示全部教室。',
    },
  ];
  if (!range) steps.push({
    ...rangeNavigationStep, description: '试着点高亮的入口，切到按时段查询。',
    finishOnClick: false,
    feedback: () => '已切到时段查询。选好开始时间和结束时间，即可查看全程可用的教室。',
  });
  steps.push({
    target: timetableLink, title: '打开我的课表',
    description: '登录后可以记录课程，查看课间推荐的空闲教室。',
    action: timetableLink, finishOnClick: true,
  });
  return steps;
}

const timetableSteps = [
  {
    target: '#add-course', title: '添加课程',
    description: '试着点「添加课程」，关闭弹窗后可以接着看教程。',
    action: '#add-course',
    feedback: button => button.dataset.importChoices === 'true'
      ? '可以选择截图、Excel / CSV 或手动输入。导入后先核对，再保存到课表。'
      : '刚才打开的是课程编辑器。填好时间和地点后，就可以保存课程。',
  },
  {
    target: '.view-controls', title: '切换课表视图',
    description: '试着点「日程」或「周表」看看。用日期栏可以跳到其他日子。',
    action: '.view-controls button',
    feedback: button => button.id === 'week-view' ? '正在看周表，可以一起查看一周的安排。'
      : '正在看日程，课程和推荐自习按时间排列。',
  },
  {
    target: '.agenda-study:not(.unavailable), .study-item:not(.unavailable), .view-controls', title: '在课间安排自习',
    description: '点「推荐自习」或周表里的绿色时段，可以查看和更换教室。',
  },
  rangeNavigationStep,
];
const signInSteps = [
  {
    target: '#auth-form [data-auth="register"], #auth-title', title: '登录后打开个人课表',
    description: '第一次用课表，可以试着点「创建账号」查看注册表单。已有账号可直接登录。',
    action: '#auth-form [data-auth="register"]',
    feedback: () => '注册表单已打开。创建账号后，就能添加课程和查看课间推荐。',
  },
  rangeNavigationStep,
];

const completionKey = 'xushi-guide:done';
const idleDelay = 1800;

function hasSeenGuide() {
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      if (window[name].getItem(completionKey) === 'seen'
        || ['classrooms', 'sign-in', 'timetable'].some(stage =>
          window[name].getItem('xushi-guide:' + stage) === 'seen')) return true;
    } catch {}
  }
  return false;
}

export function installGuide(page) {
  const main = document.querySelector('main');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const entry = document.createElement('div');
  entry.className = 'guide-entry';
  entry.innerHTML = '<button type="button" aria-haspopup="dialog">新手教程</button>';
  const header=document.querySelector('body > header');
  header.insertBefore(entry,header.querySelector('.theme-picker, .header-right, #account-button'));
  installMobileShell(header);
  const start = entry.querySelector('button');
  function syncHeaderHeight() {
    document.documentElement.style.setProperty('--site-header-height', header.getBoundingClientRect().height + 'px');
    requestPosition();
  }

  const dialog = document.createElement('dialog');
  dialog.className = 'guide-dialog';
  dialog.setAttribute('aria-labelledby', 'guide-title');
  dialog.setAttribute('aria-describedby', 'guide-description');
  dialog.innerHTML = `
    <div class="guide-spotlight" aria-hidden="true" hidden></div>
    <div class="guide-card">
      <span class="guide-arrow" aria-hidden="true"></span>
      <div class="guide-content">
        <p class="guide-progress" id="guide-progress"></p>
        <h2 id="guide-title" tabindex="-1" aria-describedby="guide-progress guide-description"></h2>
        <p id="guide-description" aria-live="polite"></p>
      </div>
      <div class="guide-actions">
        <button type="button" class="text-button guide-skip">跳过</button>
        <button type="button" class="guide-back">上一步</button>
        <button type="button" class="guide-next">下一步</button>
      </div>
    </div>`;
  document.body.append(dialog);
  const spotlight = dialog.querySelector('.guide-spotlight');
  const card = dialog.querySelector('.guide-card');
  const title = dialog.querySelector('#guide-title');
  const progress = dialog.querySelector('.guide-progress');
  const description = dialog.querySelector('#guide-description');
  const skip = dialog.querySelector('.guide-skip');
  const back = dialog.querySelector('.guide-back');
  const next = dialog.querySelector('.guide-next');
  let completed = hasSeenGuide(), releaseReady = false, campusAllowed = true;
  let steps, index, frame, autoTimer, stepMotion;
  let lastActivity = Date.now(), pointerHeld = false, composing = false, restoreOnClose = false;
  let pageReady = document.documentElement.dataset.pageReady === 'true';
  watchCampusStatus(state => {
    campusAllowed = state.allowed !== false;
    if (!campusAllowed && dialog.open) { restoreOnClose = false; dialog.close(); }
    updateEntry();
  });

  function currentStage() {
    if (page === 'classrooms') return 'classrooms';
    return document.getElementById('timetable').hidden ? 'sign-in' : 'timetable';
  }

  function updateEntry() {
    entry.hidden = !campusAllowed || (page !== 'classrooms' && document.getElementById('auth').hidden
      && document.getElementById('timetable').hidden);
    scheduleAutoStart();
  }

  function interactionInProgress() {
    if (pointerHeld || composing || document.hidden || !document.hasFocus()) return true;
    if (document.activeElement?.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return true;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed) return true;
    return [...document.querySelectorAll('dialog[open]:not(.guide-dialog), .release-notice, .field-picker, details[open]')]
      .some(element => element.getClientRects().length > 0);
  }

  function scheduleAutoStart() {
    clearTimeout(autoTimer);
    if (completed || !releaseReady || !pageReady || entry.hidden || dialog.open) return;
    autoTimer = setTimeout(() => {
      autoTimer = null;
      if (completed || !releaseReady || !pageReady || entry.hidden || dialog.open || interactionInProgress()) return;
      if (Date.now() - lastActivity < idleDelay) { scheduleAutoStart(); return; }
      openGuide({automatic:true});
    }, Math.max(50, idleDelay - (Date.now() - lastActivity)));
  }

  function recordActivity() {
    lastActivity = Date.now();
    scheduleAutoStart();
  }

  function findTarget() {
    for (const selector of steps[index].target.split(',')) {
      for (const target of document.querySelectorAll(selector.trim())) {
        if (target.getClientRects().length) return target;
      }
    }
  }

  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  function position(animate = false) {
    const previous = animate ? card.getBoundingClientRect() : null;
    stepMotion?.cancel();
    stepMotion = null;
    const margin = 12, gap = 13;
    const width = dialog.clientWidth, height = dialog.clientHeight;
    const target = findTarget();
    const rect = target?.getBoundingClientRect();
    const contentTop = target && !header.contains(target) && getComputedStyle(header).position === 'sticky'
      ? Math.min(height, header.getBoundingClientRect().bottom) : 0;
    const x1 = clamp((rect?.left ?? 0) - 4, 0, width);
    const y1 = clamp((rect?.top ?? 0) - 4, contentTop, height);
    const x2 = clamp((rect?.right ?? 0) + 4, 0, width);
    const y2 = clamp((rect?.bottom ?? 0) + 4, contentTop, height);
    const lit = !!rect && x2 - x1 > 8 && y2 - y1 > 8;
    spotlight.hidden = !lit;
    dialog.classList.toggle('guide-no-spotlight', !lit);
    if (lit) {
      Object.assign(spotlight.style, {
        left: x1 + 'px', top: y1 + 'px', width: x2 - x1 + 'px', height: y2 - y1 + 'px',
      });
    }

    card.style.maxHeight = '';
    const cardWidth = card.offsetWidth;
    let cardHeight = card.offsetHeight;
    const centerX = (x1 + x2) / 2, centerY = (y1 + y2) / 2;
    let x = clamp(centerX - cardWidth / 2, margin, width - cardWidth - margin);
    let y, side;
    if (lit && y2 + gap + cardHeight <= height - margin) {
      side = 'below'; y = y2 + gap;
    } else if (lit && y1 - gap - cardHeight >= margin) {
      side = 'above'; y = y1 - gap - cardHeight;
    } else if (lit && (x2 + gap + cardWidth <= width - margin || x1 - gap - cardWidth >= margin)) {
      side = x2 + gap + cardWidth <= width - margin ? 'right' : 'left';
      x = side === 'right' ? x2 + gap : x1 - gap - cardWidth;
      y = clamp(centerY - cardHeight / 2, margin, height - cardHeight - margin);
    } else if (lit && Math.max(y1, height - y2) >= dialog.querySelector('.guide-actions').offsetHeight + margin + gap + 50) {
      side = y1 > height - y2 ? 'above' : 'below';
      card.style.maxHeight = (Math.max(y1, height - y2) - margin - gap) + 'px';
      cardHeight = card.offsetHeight;
      y = side === 'above' ? y1 - gap - cardHeight : y2 + gap;
    } else {
      x = (width - cardWidth) / 2;
      y = !lit || centerY <= height / 2 ? height - cardHeight - margin : margin;
      if (lit && y >= y2) side = 'below';
      else if (lit && y + cardHeight <= y1) side = 'above';
    }
    card.dataset.side = side || '';
    card.style.left = x + 'px';
    card.style.top = y + 'px';
    card.style.setProperty('--arrow-x', clamp(centerX - x, 18, cardWidth - 18) + 'px');
    card.style.setProperty('--arrow-y', clamp(centerY - y, 18, cardHeight - 18) + 'px');
    if (previous && !reducedMotion.matches && card.animate) {
      const dx = clamp(previous.left - x, -24, 24), dy = clamp(previous.top - y, -24, 24);
      const style = getComputedStyle(card);
      const duration = parseFloat(style.getPropertyValue('--motion-duration-content')) || 160;
      if (Math.abs(dx) + Math.abs(dy) > 1) stepMotion = card.animate([
        {transform:`translate(${dx}px, ${dy}px)`, opacity:.92},
        {transform:'none', opacity:1},
      ], {duration, easing:style.getPropertyValue('--motion-ease-out').trim() || 'cubic-bezier(.2, .8, .2, 1)'});
    }
  }

  function requestPosition() {
    if (!dialog.open || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (dialog.open) position();
    });
  }

  function showStep({automatic = false, animate = true} = {}) {
    const {title: heading, description: detail} = steps[index];
    transitionContent(dialog.querySelector('.guide-content'), () => {
      title.textContent = heading;
      description.textContent = detail;
      description.classList.remove('guide-feedback');
      progress.textContent = '第 ' + (index + 1) + ' 步，共 ' + steps.length + ' 步';
    });
    back.hidden = index === 0;
    next.textContent = index === steps.length - 1 ? '完成' : '下一步';
    dialog.querySelector('.guide-content').scrollTop = 0;
    const target = findTarget();
    let revealing = false;
    if (!automatic && target && !header.contains(target)) {
      const rect = target.getBoundingClientRect();
      const top = getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().bottom : 0;
      revealing = rect.top < top + 12 || rect.bottom > innerHeight - 12;
      if (revealing) target.scrollIntoView({block:'nearest', inline:'nearest', behavior:scrollBehavior()});
    }
    position(animate && !revealing);
    if (!automatic) title.focus({preventScroll:true});
  }

  function openGuide({automatic = false} = {}) {
    if (dialog.open || entry.hidden) return;
    clearTimeout(autoTimer);
    const stage = currentStage();
    steps = stage === 'classrooms' ? classroomSteps() : stage === 'timetable' ? timetableSteps : signInSteps;
    index = 0;
    rememberCompletion();
    // Native show() moves focus. An automatic introduction must keep the user's
    // position and focus, including when the page became ready after a request.
    if (automatic) dialog.setAttribute('open','');
    else dialog.show();
    showStep({automatic, animate:false});
    if (automatic) announce('新手教程已开始，可随时跳过。' + steps[0].title, {visual:false});
  }
  function rememberCompletion() {
    completed = true;
    for (const name of ['localStorage', 'sessionStorage']) {
      try { window[name].setItem(completionKey, 'seen'); } catch {}
    }
  }
  function dismissGuide({restoreFocus = true} = {}) {
    rememberCompletion();
    restoreOnClose = restoreFocus && dialog.contains(document.activeElement);
    dialog.close();
  }
  start.addEventListener('click', () => openGuide());
  back.addEventListener('click', () => { index--; showStep(); });
  next.addEventListener('click', () => {
    if (index === steps.length - 1) dismissGuide();
    else { index++; showStep(); }
  });
  skip.addEventListener('click', () => dismissGuide());
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !dialog.open
      || document.querySelector('dialog[open]:not(.guide-dialog)')) return;
    event.preventDefault();
    dismissGuide();
  });
  document.addEventListener('click', event => {
    if (!dialog.open) return;
    const step = steps[index];
    const control = step.action && event.target.closest(step.action);
    if (!control) return;
    if (step.finishOnClick) {
      if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) dismissGuide({restoreFocus:false});
      return;
    }
    transitionContent(description, () => {
      description.textContent = step.feedback(control);
      description.classList.add('guide-feedback');
    });
    requestPosition();
  });
  dialog.addEventListener('close', () => {
    if (!completed && campusAllowed) rememberCompletion();
    stepMotion?.cancel();
    updateEntry();
    if (restoreOnClose && !entry.hidden) start.focus({preventScroll:true});
    restoreOnClose = false;
  });
  reducedMotion.addEventListener?.('change', () => { if (reducedMotion.matches) stepMotion?.cancel(); });
  document.addEventListener('page-ready', () => { pageReady = true; recordActivity(); });
  document.addEventListener('noticechange', recordActivity);
  document.addEventListener('pointerdown', () => { pointerHeld = true; recordActivity(); }, {passive:true});
  document.addEventListener('pointerup', () => { pointerHeld = false; recordActivity(); }, {passive:true});
  document.addEventListener('pointercancel', () => { pointerHeld = false; recordActivity(); }, {passive:true});
  document.addEventListener('compositionstart', () => { composing = true; recordActivity(); });
  document.addEventListener('compositionend', () => { composing = false; recordActivity(); });
  for (const type of ['keydown', 'input', 'change', 'focusin', 'selectionchange', 'wheel']) {
    document.addEventListener(type, recordActivity, {passive:true});
  }
  document.addEventListener('focusout', () => queueMicrotask(recordActivity));
  document.addEventListener('close', () => { recordActivity(); requestPosition(); }, true);
  document.addEventListener('toggle', recordActivity, true);
  document.addEventListener('visibilitychange', recordActivity);
  window.addEventListener('focus', recordActivity);
  window.addEventListener('blur', () => { pointerHeld = false; recordActivity(); });
  window.addEventListener('storage', () => { completed = hasSeenGuide(); scheduleAutoStart(); });
  window.addEventListener('scroll', recordActivity, {passive:true});
  window.addEventListener('scroll', requestPosition, {passive:true});
  window.addEventListener('resize', requestPosition, {passive:true});
  new ResizeObserver(requestPosition).observe(card);
  new ResizeObserver(syncHeaderHeight).observe(header, {box:'border-box'});
  new MutationObserver(requestPosition).observe(main, {childList:true, subtree:true});
  if (page !== 'classrooms') {
    const observer = new MutationObserver(updateEntry);
    for (const id of ['auth', 'timetable']) {
      observer.observe(document.getElementById(id), {attributes:true, attributeFilter:['hidden']});
    }
  }
  syncHeaderHeight();
  updateEntry();
  void showStartupNotices(showReleaseNotice).then(() => { releaseReady = true; recordActivity(); updateEntry(); });
}
