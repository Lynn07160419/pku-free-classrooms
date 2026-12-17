import '../text-input.mjs';
import {loadAccessAdmin,clearAccessAdmin} from './access.mjs?v=20261201-feedback';
import {announce} from '../motion.mjs';
import {loadFeedbackAdmin,clearFeedbackAdmin} from './feedback.mjs?v=20261212';
const byId = id => document.getElementById(id);
const stats = byId('admin-stats');
const status = byId('admin-status');
const refresh = byId('refresh-stats');
const login = byId('admin-login');
const loginError = byId('admin-login-error');
const numberFormat = new Intl.NumberFormat('zh-CN');
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const dateSelect = byId('stats-date');
const percentFormat = new Intl.NumberFormat('zh-CN', {style: 'percent', maximumFractionDigits: 0});
const averageFormat = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 1});
let currentData,loadVersion=0;

function shortDate(date) {
  const [, month, day] = date.split('-').map(Number);
  return `${month} 月 ${day} 日`;
}

function count(value) {
  return Number.isFinite(value) ? numberFormat.format(value) : '—';
}

function openings(day) {
  if (!day) return null;
  return day.openings ?? day.home + day.timetable;
}

function element(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text != null) item.textContent = text;
  return item;
}

function sourceShare(value, total) {
  if (!Number.isFinite(value)) return '—';
  return total > 0 ? `${count(value)}（${percentFormat.format(value / total)}）` : count(value);
}

function renderPages(day) {
  const distribution = document.createDocumentFragment();
  for (const [key, label] of [['now', '空闲教室'], ['range', '安排一段时间'], ['timetable', '我的课表']]) {
    const value = day?.pages?.[key];
    const total = openings(day);
    const row = element('div', 'distribution-row');
    const heading = element('div', 'distribution-label');
    const amount = element('span', 'value', count(value));
    if (Number.isFinite(value) && total > 0) amount.append(element('small', '', ` ${percentFormat.format(value / total)}`));
    heading.append(element('span', '', label), amount);
    const track = element('div', 'distribution-track');
    track.setAttribute('aria-hidden', 'true');
    const fill = element('span', 'distribution-fill');
    fill.style.width = `${total > 0 && value != null ? value / total * 100 : 0}%`;
    track.append(fill);
    row.append(heading, track);
    distribution.append(row);
  }
  byId('page-distribution').replaceChildren(distribution);
  byId('repeat-sources').textContent = sourceShare(day?.repeat_sources, day?.sources);
  byId('both-pages-sources').textContent = sourceShare(day?.both_pages_sources, day?.sources);
  byId('opens-per-source').textContent = day?.sources > 0
    ? `${averageFormat.format(openings(day) / day.sources)} 次` : '—';
}

function renderActions(day) {
  const actions = document.createDocumentFragment();
  for (const [key, label] of [
    ['course_add', '添加课程'], ['course_edit', '修改课程'], ['course_delete', '删除课程'],
    ['preference_save', '更换推荐或调整偏好'], ['login', '成功登录'],
  ]) {
    const row = element('div');
    row.append(element('dt', '', label), element('dd', '', count(day?.actions?.[key])));
    actions.append(row);
  }
  byId('action-counts').replaceChildren(actions);
}

function renderHours(day) {
  const hours = day?.hours;
  const chart = byId('hour-chart');
  const summary = byId('hour-summary');
  const detail = byId('hour-detail');
  chart.replaceChildren();
  if (!Array.isArray(hours) || hours.length !== 24) {
    summary.textContent = '该日时段统计暂不可用';
    detail.textContent = '';
    return;
  }
  const max = Math.max(...hours);
  const peak = hours.indexOf(max);
  const interval = hour => `${String(hour).padStart(2, '0')}:00–${String(hour + 1).padStart(2, '0')}:00`;
  const describe = hour => `${interval(hour)} 打开 ${count(hours[hour])} 次`;
  summary.textContent = max > 0 ? `最多打开：${interval(peak)}` : '该日暂无打开记录';
  detail.textContent = max > 0 ? describe(peak) : '点选柱形可查看具体时段。';
  const bars = document.createDocumentFragment();
  hours.forEach((value, hour) => {
    const button = element('button', 'hour');
    button.type = 'button';
    button.setAttribute('aria-label', describe(hour));
    button.setAttribute('aria-pressed', String(max > 0 && hour === peak));
    button.title = describe(hour);
    const column = element('span', 'hour-column');
    const fill = element('span', 'hour-fill');
    fill.style.height = `${max > 0 ? value / max * 100 : 0}%`;
    column.append(fill);
    button.append(column, element('span', '', String(hour).padStart(2, '0')));
    button.addEventListener('click', () => {
      for (const other of chart.children) other.setAttribute('aria-pressed', String(other === button));
      detail.textContent = describe(hour);
    });
    bars.append(button);
  });
  chart.append(bars);
}

function renderUsage(data) {
  const usage = data.usage;
  if (!usage) {
    byId('usage-summary').textContent = '课表录入统计暂不可用';
    byId('usage-detail').textContent = '';
    byId('usage-fill').style.width = '0%';
    return;
  }
  const share = data.accounts > 0 ? usage.course_accounts / data.accounts : 0;
  byId('usage-summary').replaceChildren(
    element('strong', '', count(usage.course_accounts)),
    document.createTextNode(` / ${count(data.accounts)} 个账号已录入课程${data.accounts > 0 ? `，占 ${percentFormat.format(share)}` : ''}`),
  );
  byId('usage-fill').style.width = `${share * 100}%`;
  byId('usage-detail').textContent = `共 ${count(usage.courses)} 门课程，其中 ${count(usage.recurring_courses)} 门重复安排。`
    + (usage.course_accounts > 0 ? `已录入账号平均 ${averageFormat.format(usage.courses / usage.course_accounts)} 门。` : '');
}

function renderSelectedDate() {
  const data = currentData;
  if (!data) return;
  const date = dateSelect.value;
  const day = data.traffic?.days?.[date];
  byId('day-openings').textContent = count(openings(day));
  byId('day-sources').textContent = count(day?.sources);
  byId('day-new-sources').textContent = count(day?.new_sources);
  byId('day-registrations').textContent = count(data.registrations[date]);
  renderPages(day);
  renderActions(day);
  renderHours(day);
  for (const row of byId('stats-rows').children) row.classList.toggle('selected', row.dataset.date === date);
}

function render(data) {
  currentData = data;
  const dates = Object.keys(data.registrations).sort().reverse();
  const selected = dates.includes(dateSelect.value) ? dateSelect.value : data.date;
  dateSelect.replaceChildren(...dates.map(date => {
    const option = element('option', '', `${shortDate(date)}${date === data.date ? '（今天）' : ''}`);
    option.value = date;
    return option;
  }));
  dateSelect.value = selected;
  const traffic = data.traffic;
  const totals = data.totals ?? traffic?.totals;
  byId('total-openings').textContent = totals
    ? `${totals.openings_lower_bound ? '≥ ' : ''}${count(totals.openings)}` : '—';
  byId('total-sources').textContent = count(totals?.sources);
  byId('total-openings-note').textContent = totals?.openings_lower_bound
    ? '含已恢复的历史记录；早期日志缺失，实际次数更多。'
    : totals ? '不去重，重复打开也计入。' : '累计统计正在准备。';
  byId('total-sources-note').textContent = totals?.source_history_since
    ? `自 ${totals.source_history_since} 起，按 IP 和浏览器标识去重。` : '';
  byId('stats-period').textContent = traffic?.as_of
    ? `访问统计更新于 ${timeFormat.format(new Date(traffic.as_of))}`
    : '访问统计暂不可用，账号数据仍可查看';
  const rows = document.createDocumentFragment();
  for (const date of dates) {
    const day = traffic?.days?.[date];
    const row = element('tr');
    row.dataset.date = date;
    const heading = element('th');
    heading.scope = 'row';
    heading.textContent = date === data.date ? '今天' : date.slice(5).replace('-', '/');
    row.append(heading);
    for (const value of [openings(day), day?.sources, day?.new_sources, data.registrations[date]]) {
      row.insertCell().textContent = count(value);
    }
    rows.append(row);
  }
  byId('stats-rows').replaceChildren(rows);
  const since = traffic?.source_history_since;
  byId('source-method').textContent = since
    ? `新增来源是从 ${since} 起的现有记录中，首次出现的来源；更早的历史无法确认。首次出现日期会保留，日志轮转不重算。`
    : '新增来源按现有记录中的首次出现日期统计；更早的历史无法确认。';
  renderUsage(data);
  renderSelectedDate();
}

function request(path, options = {}) {
  return fetch(path, {
    cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(10000),
    ...options,
  });
}

function clearStats() {
  currentData = null;
  stats.hidden = true;
  stats.setAttribute('aria-busy', 'false');
  dateSelect.replaceChildren();
  for (const id of ['total-openings', 'total-sources', 'day-openings', 'day-sources', 'day-new-sources', 'day-registrations', 'repeat-sources', 'both-pages-sources', 'opens-per-source']) byId(id).textContent = '—';
  for (const id of ['total-openings-note', 'total-sources-note', 'stats-period', 'source-method', 'usage-summary', 'usage-detail', 'hour-summary', 'hour-detail', 'page-distribution', 'action-counts', 'hour-chart', 'stats-rows']) byId(id).replaceChildren();
  byId('usage-fill').style.width = '0%';
}

function requireLogin(code) {
  loadVersion++;
  clearStats();
  clearAccessAdmin();
  clearFeedbackAdmin();
  refresh.hidden = true;
  refresh.disabled = false;
  refresh.textContent = '刷新';
  status.hidden = false;
  status.textContent = code === 401
    ? '请使用站内管理员账号登录。'
    : '当前账号没有查看统计的权限，请使用管理员账号登录。';
  login.hidden = false;
}

window.addEventListener('admin-auth-required', event => requireLogin(event.detail.status));

async function load() {
  const version = ++loadVersion;
  const hadData = !!currentData;
  void loadAccessAdmin();
  refresh.disabled = true;
  refresh.textContent = '刷新中…';
  stats.setAttribute('aria-busy', 'true');
  login.hidden = true;
  status.hidden = false;
  status.textContent = hadData ? '正在刷新统计，当前显示上次结果…' : '正在读取统计…';
  try {
    const response = await request('/api/me/admin-stats');
    if (version !== loadVersion) return;
    if (response.status === 401 || response.status === 403) {
      requireLogin(response.status);
      return;
    }
    if (!response.ok) throw new Error('统计接口暂不可用');
    const data = await response.json();
    if (version !== loadVersion) return;
    const previous = currentData;
    try { render(data); }
    catch (error) { if (previous) render(previous); else clearStats(); throw error; }
    status.hidden = true;
    stats.hidden = false;
    refresh.hidden = false;
    void loadFeedbackAdmin();
    if (hadData) announce('统计已更新');
  } catch {
    if (version !== loadVersion) return;
    status.textContent = currentData ? '刷新失败，已保留上次统计结果。请重试。' : '暂时无法读取统计，请刷新重试。';
    refresh.hidden = false;
  } finally {
    if (version === loadVersion) {
      refresh.disabled = false;
      refresh.textContent = '刷新';
      stats.setAttribute('aria-busy', 'false');
    }
  }
}

login.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = login.querySelector('button');
  if (submit.disabled) return;
  submit.disabled = true;
  loginError.textContent = '';
  try {
    const session = await request('/api/auth/session');
    if (!session.ok) throw new Error('暂时无法读取登录状态，请重试。');
    const {csrf} = await session.json();
    const response = await request('/api/auth/login', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrf},
      body: JSON.stringify(Object.fromEntries(new FormData(login))),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      throw new Error(result?.error || '登录失败，请重试。');
    }
    login.reset();
    await load();
  } catch (error) {
    loginError.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

refresh.addEventListener('click', load);
dateSelect.addEventListener('change', renderSelectedDate);
window.addEventListener('pagehide', () => { loadVersion++; clearStats(); clearAccessAdmin(); clearFeedbackAdmin(); });
window.addEventListener('pageshow', event => {
  if (event.persisted) void load();
});
await load();
