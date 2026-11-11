const rangeNavigationStep = ['.site-nav a[href="/?mode=range"]', '安排一段自习时间', '在主导航点「安排一段时间」，选好日期、开始时间和结束时间，即可查看全程可用的教室。'];

const classroomSteps = [
  ['.query-controls', '选好自习时间', '打开「空闲教室」会查询此刻的空闲教室。修改日期和时间后，结果会自动更新。'],
  rangeNavigationStep,
  ['.building-picker', '选择教学楼和楼层', '点开「地点」选择教学楼和楼层。点「离我最近」并允许定位后，教学楼会按距离从近到远排列。'],
  ['.results-toolbar', '查看可用教室', '列表优先显示可用教室。「筛选」里可以只看可用教室，也可以切到时间表查看全天，绿色可用、红色不可用。'],
  ['.site-nav a[href="/my/"]', '打开我的课表', '登录后可以记录课程，查看课间推荐的空闲教室。'],
];
const timetableSteps = [
  ['#add-course', '添加课程', '填写上课时间和地点，可添加单次课程，也可设置按周等规则重复。点击课表里的课程可查看或修改。'],
  ['.calendar-navigation', '切换日期和视图', '用日期和两侧按钮查看其他日子。点「现在」可以跳到当前时间或接下来的安排。用「日程」「周表」切换视图。'],
  ['.agenda-study, .study-item, .view-controls', '在课间安排自习', '日程中的「推荐自习」和时间表中的绿色时段都可以点开，查看或更换教室，也可以调整偏好和筛选条件。'],
  rangeNavigationStep,
];
const signInSteps = [
  ['#auth-form', '登录后打开个人课表', '第一次使用可以创建账号。登录后可以添加课程、切换日程和周表，并在课间选择推荐教室。'],
  rangeNavigationStep,
];

const completionKey = 'xushi-guide:done';

export function installGuide(page) {
  const main = document.querySelector('main');
  const entry = document.createElement('div');
  entry.className = 'guide-entry';
  entry.innerHTML = '<button type="button" aria-haspopup="dialog">新手教程</button>';
  const header=document.querySelector('body > header');
  header.insertBefore(entry,header.querySelector('.header-right, #account-button'));
  const start = entry.querySelector('button');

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
        <p id="guide-description"></p>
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
  let completed = false;
  let steps, index, frame;

  function currentStage() {
    if (page === 'classrooms') return 'classrooms';
    return document.getElementById('timetable').hidden ? 'sign-in' : 'timetable';
  }

  function updateEntry() {
    entry.hidden = page !== 'classrooms' && document.getElementById('auth').hidden
      && document.getElementById('timetable').hidden;
    if (entry.hidden || dialog.open || completed) return;
    try {
      completed = localStorage.getItem(completionKey) === 'seen'
        || ['classrooms', 'sign-in', 'timetable'].some(stage =>
          localStorage.getItem('xushi-guide:' + stage) === 'seen');
    } catch {}
    if (!completed) openGuide();
  }

  function findTarget() {
    for (const selector of steps[index][0].split(',')) {
      const target = document.querySelector(selector.trim());
      if (target?.getClientRects().length) return target;
    }
  }

  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  function position() {
    const margin = 12, gap = 13;
    const width = dialog.clientWidth, height = dialog.clientHeight;
    const rect = findTarget()?.getBoundingClientRect();
    const x1 = clamp((rect?.left ?? 0) - 4, 0, width);
    const y1 = clamp((rect?.top ?? 0) - 4, 0, height);
    const x2 = clamp((rect?.right ?? 0) + 4, 0, width);
    const y2 = clamp((rect?.bottom ?? 0) + 4, 0, height);
    const lit = !!rect && x2 - x1 > 8 && y2 - y1 > 8;
    spotlight.hidden = !lit;
    dialog.classList.toggle('guide-no-spotlight', !lit);
    if (lit) {
      Object.assign(spotlight.style, {
        left: x1 + 'px', top: y1 + 'px', width: x2 - x1 + 'px', height: y2 - y1 + 'px',
      });
    }

    const cardWidth = card.offsetWidth, cardHeight = card.offsetHeight;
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
  }

  function requestPosition() {
    if (!dialog.open || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (dialog.open) position();
    });
  }

  function showStep() {
    const [, heading, detail] = steps[index];
    title.textContent = heading;
    description.textContent = detail;
    progress.textContent = '第 ' + (index + 1) + ' 步，共 ' + steps.length + ' 步';
    back.hidden = index === 0;
    next.textContent = index === steps.length - 1 ? '完成' : '下一步';
    dialog.querySelector('.guide-content').scrollTop = 0;
    findTarget()?.scrollIntoView({block:'center', inline:'nearest', behavior:'instant'});
    position();
    title.focus({preventScroll:true});
  }

  function openGuide() {
    const stage = currentStage();
    steps = stage === 'classrooms' ? classroomSteps : stage === 'timetable' ? timetableSteps : signInSteps;
    index = 0;
    dialog.showModal();
    showStep();
  }
  function rememberCompletion() {
    completed = true;
    try { localStorage.setItem(completionKey, 'seen'); } catch {}
  }
  function dismissGuide() {
    rememberCompletion();
    dialog.close();
  }
  start.addEventListener('click', openGuide);
  back.addEventListener('click', () => { index--; showStep(); });
  next.addEventListener('click', () => {
    if (index === steps.length - 1) dismissGuide();
    else { index++; showStep(); }
  });
  skip.addEventListener('click', dismissGuide);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismissGuide();
  });
  dialog.addEventListener('close', () => {
    if (!completed) rememberCompletion();
    updateEntry();
    start.focus();
  });
  window.addEventListener('scroll', requestPosition, {passive:true});
  window.addEventListener('resize', requestPosition, {passive:true});
  new ResizeObserver(requestPosition).observe(card);
  new MutationObserver(requestPosition).observe(main, {childList:true, subtree:true});
  if (page !== 'classrooms') {
    const observer = new MutationObserver(updateEntry);
    for (const id of ['auth', 'timetable']) {
      observer.observe(document.getElementById(id), {attributes:true, attributeFilter:['hidden']});
    }
  }
  updateEntry();
}
