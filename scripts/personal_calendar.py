"""Structured, bounded Beijing calendar recurrence. No portal or account access."""
import re
from datetime import date, datetime, time, timedelta
from dateutil.rrule import rrule, DAILY, WEEKLY, MONTHLY, YEARLY, MO

BUILDINGS = ('一教', '二教', '三教', '四教', '理教', '文史', '哲学', '地学', '国关', '政管')
SPORTS_VENUES = ('邱德拔', '五四体育场', '第一体育馆', '第二体育馆')
COURSE_LOCATIONS = (*BUILDINGS, *SPORTS_VENUES)


class Invalid(ValueError):
    pass


def day(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise Invalid('请输入有效日期')
    try:
        result = date.fromisoformat(value)
    except ValueError:
        raise Invalid('请输入有效日期')
    if not 2000 <= result.year <= 2100:
        raise Invalid('日期须在 2000 至 2100 年之间')
    return result


def integer(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise Invalid(f'{label}须为 {low} 至 {high} 的整数')
    return value


def text(value, limit, label):
    if not isinstance(value, str) or len(value) > limit or any(ord(c) < 32 for c in value):
        raise Invalid(f'{label}格式无效或过长')
    return value.strip()


def validate_course(raw):
    if not isinstance(raw, dict):
        raise Invalid('课程格式无效')
    first = day(raw.get('start_date'))
    started, align_start = raw.get('started'), raw.get('align_start', False)
    if ('started' in raw and type(started) is not bool) or type(align_start) is not bool:
        raise Invalid('请选择课程是否已开始')
    if align_start and not started:
        raise Invalid('未开始的课程请填写第一次上课日期')
    times = [raw.get(k) for k in ('start_time', 'end_time')]
    if any(not isinstance(t, str) or not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', t) for t in times):
        raise Invalid('请输入有效的上课和下课时间')
    if times[1] <= times[0]:
        raise Invalid('结束时间须晚于开始时间，课程不能跨天')
    place = text(raw.get('place', ''), 100, '地点')
    building = raw.get('building', '')
    reference = raw.get('reference_building', '')
    if building not in ('', *COURSE_LOCATIONS):
        raise Invalid('请选择已有上课地点')
    if reference not in ('', *BUILDINGS):
        raise Invalid('请选择已有教学楼作为参照')
    if building:
        place, reference = building, ''
    if not place:
        raise Invalid('请填写上课地点')
    room = text(raw.get('room', ''), 30, '教室号')
    if not room and building not in SPORTS_VENUES:
        raise Invalid('请填写教室号')
    repeat = raw.get('recurrence', {'freq': 'weekly'})
    if not isinstance(repeat, dict):
        raise Invalid('循环规则无效')
    freq = repeat.get('freq', 'weekly')
    if freq not in ('none', 'daily', 'weekly', 'monthly', 'yearly'):
        raise Invalid('不支持的循环方式')
    rule = {'freq': freq}
    if freq != 'none':
        rule['interval'] = integer(repeat.get('interval', 1), 1, 99, '重复间隔')
        end = repeat.get('end', 'forever')
        if end not in ('forever', 'until', 'count'):
            raise Invalid('重复结束方式无效')
        rule['end'] = end
        if end == 'until':
            until = day(repeat.get('until'))
            if until < first:
                raise Invalid('截止日期不能早于首次上课日期')
            rule['until'] = until.isoformat()
        if end == 'count':
            rule['count'] = integer(repeat.get('count'), 1, 10000, '计划次数')
        if freq == 'weekly':
            weekdays = repeat.get('weekdays', [first.weekday()])
            if not isinstance(weekdays, list) or not 1 <= len(weekdays) <= 7:
                raise Invalid('请至少选择一个星期')
            rule['weekdays'] = sorted(set(integer(n, 0, 6, '星期') for n in weekdays))
        if freq == 'monthly':
            mode = repeat.get('mode', 'date')
            if mode not in ('date', 'last_day', 'nth_weekday', 'last_weekday'):
                raise Invalid('每月重复方式无效')
            rule['mode'] = mode
            if mode == 'date':
                rule['month_day'] = integer(repeat.get('month_day', first.day), 1, 31, '日期')
            if mode in ('nth_weekday', 'last_weekday'):
                rule['weekday'] = integer(repeat.get('weekday', first.weekday()), 0, 6, '星期')
                if mode == 'nth_weekday':
                    rule['nth'] = integer(repeat.get('nth', (first.day - 1) // 7 + 1), 1, 5, '第几个星期')
        if freq == 'yearly' and ('month' in repeat or 'month_day' in repeat):
            rule['month'] = integer(repeat.get('month', first.month), 1, 12, '月份')
            rule['month_day'] = integer(repeat.get('month_day', first.day), 1, 31, '日期')
            try:
                date(2000, rule['month'], rule['month_day'])  # February 29 is a valid yearly rule.
            except ValueError:
                raise Invalid('这个月份没有所选日期')
    result = {'title': text(raw.get('title', ''), 100, '课程名称'),
              'start_date': first.isoformat(), 'start_time': times[0], 'end_time': times[1],
              'building': building, 'place': place, 'reference_building': reference,
              'room': room, 'recurrence': rule}
    if started is not None:
        result['started'] = started
    # Ongoing courses are entered by active week/month; store the actual first
    # occurrence, not the temporary period boundary sent by the editor.
    actual_first = next(iter(iter_rule(result)), None)
    if align_start:
        if actual_first is None or actual_first.year > 2100:
            raise Invalid('所选范围没有上课日期，请检查重复规则和截止日期')
        result['start_date'] = actual_first.date().isoformat()
    elif actual_first != datetime.combine(first, time()):
        raise Invalid('首次上课日期与循环规则不一致，请调整日期或星期')
    return result


def iter_rule(course):
    first = datetime.combine(day(course['start_date']), time())
    r = course['recurrence']
    if r['freq'] == 'none':
        return iter([first])
    kw = dict(dtstart=first, interval=r['interval'], wkst=MO, cache=False)
    if r['end'] == 'count':
        kw['count'] = r['count']
    elif r['end'] == 'until':
        kw['until'] = datetime.combine(day(r['until']), time())
    if r['freq'] == 'weekly':
        kw['byweekday'] = r['weekdays']
    if r['freq'] == 'monthly':
        mode = r['mode']
        if mode == 'date':
            kw['bymonthday'] = r['month_day']
        elif mode == 'last_day':
            kw['bymonthday'] = -1
        else:
            kw['byweekday'] = r['weekday']
            kw['bysetpos'] = r['nth'] if mode == 'nth_weekday' else -1
    if r['freq'] == 'yearly' and 'month' in r:
        kw['bymonth'], kw['bymonthday'] = r['month'], r['month_day']
    return rrule({'daily': DAILY, 'weekly': WEEKLY, 'monthly': MONTHLY, 'yearly': YEARLY}[r['freq']], **kw)


def dates_between(course, start, end, before=None):
    start, end = day(start), day(end)
    if end < start or (end - start).days >= 90:
        raise Invalid('每次最多查询连续 90 天')
    rule = iter_rule(course)
    if hasattr(rule, 'between'):
        values = rule.between(datetime.combine(start, time()), datetime.combine(end, time()), inc=True)
    else:
        values = [d for d in rule if start <= d.date() <= end]
    return [d.date().isoformat() for d in values if not before or d.date().isoformat() < before]


def is_occurrence(course, value, before=None):
    return value in dates_between(course, value, value, before)


def preview(course, before=None, exceptions=()):
    overrides = {e['original_date']: e['payload'] for e in exceptions}
    result = [payload['start_date'] for original, payload in overrides.items()
              if payload and is_occurrence(course, original, before)]
    ordinary = 0
    for d in iter_rule(course):
        value = d.date().isoformat()
        if d.year > 2100 or (before and value >= before):
            break
        if value in overrides:
            continue
        result.append(value)
        ordinary += 1
        if ordinary == 3:
            break
    return sorted(result)[:3]


def remaining_count(course, value):
    if course['recurrence'].get('end') != 'count':
        return None
    used = 0
    for d in iter_rule(course):
        if d.date().isoformat() >= value:
            break
        used += 1
    return max(0, course['recurrence']['count'] - used)


def expand(course, start, end, exceptions=(), before=None):
    overrides = {e['original_date']: e['payload'] for e in exceptions}
    values = []
    for original in dates_between(course, start, end, before):
        if original not in overrides:
            values.append({**course, 'date': original, 'original_date': original})
    # Include moved-in instances whose original slot is outside this request.
    for original, payload in overrides.items():
        if payload and start <= payload['start_date'] <= end and (not before or original < before):
            values.append({**course, **payload, 'date': payload['start_date'], 'original_date': original,
                           'recurrence': course['recurrence'], 'exception': True})
    remaining = {}
    if values and course['recurrence'].get('end') == 'count':
        wanted = {v['original_date'] for v in values}
        for i, d in enumerate(iter_rule(course)):
            key = d.date().isoformat()
            if key in wanted:
                remaining[key] = course['recurrence']['count'] - i
            if key >= max(wanted):
                break
    for value in values:
        value['remaining_count'] = remaining.get(value['original_date'])
    return values


def mark_conflicts(events):
    events.sort(key=lambda e: (e['date'], e['start_time'], e['end_time'], e['id']))
    for event in events:
        event['conflict'] = False
    for i, current in enumerate(events):
        for other in events[i + 1:]:
            if other['date'] != current['date'] or other['start_time'] >= current['end_time']:
                break
            current['conflict'] = other['conflict'] = True
    return events
