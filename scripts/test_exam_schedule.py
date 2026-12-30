import json
import unittest
from datetime import date

from check_exam_sources import check, signature, sources
from exam_schedule import BASE, RESERVED, ROOT, SCHEDULE, normalize, with_exams


class FinalsTests(unittest.TestCase):
    def test_published_data_consistency(self):
        self.assertEqual(len(BASE), sum(len(s['events']) for s in SCHEDULE['sources']))
        self.assertEqual(len(BASE), 275)
        self.assertEqual(len({row[3] for row in BASE}), 85)
        for day, start, end, key in BASE:
            date.fromisoformat(day)
            self.assertTrue(SCHEDULE['start'] <= day <= SCHEDULE['end'])
            self.assertTrue('07:00' <= start < end <= '23:00')
            self.assertNotIn(key, RESERVED)
            self.assertRegex(key, r'^(?:[一二三四理]教|地学|文史|哲学|国关|政管)C?\d{3}$')
        hashes = json.loads((ROOT / 'config/exam_source_hashes.json').read_text())
        self.assertEqual(set(hashes), {url for _, url, _ in sources()})

    def test_course_notices_use_assigned_exam_rooms_across_both_calendars(self):
        snap = {'queries': [{'date': '2026-12-31'}],
                'reservations': {'rooms': [{'days': [{'date': '2027-01-06'}]}]}}
        overlay = with_exams(snap)['exams']
        expected = {
            '高等数学A（一）1班': [
                ['2026-12-31', '08:30', '10:30', '二教404'],
                ['2026-12-31', '08:30', '10:30', '二教405'],
            ],
            '高等数学C（一）': [['2026-12-31', '08:30', '10:30', '二教203']],
            '随机分析': [['2027-01-06', '14:00', '16:00', '二教501']],
        }
        by_name = {s['name']: s for s in SCHEDULE['sources']}
        for name, rooms in expected.items():
            self.assertEqual(by_name[name]['events'], rooms)
            for row in rooms:
                self.assertIn(tuple(row), overlay['events'])
        roster = by_name['高等数学A（一）1班']
        self.assertEqual(roster['files'], [])
        self.assertNotIn(roster['notice'], {url for _, url, _ in sources()})
        self.assertNotIn(roster['notice'], json.dumps(overlay))

    def test_manual_timetables_cover_split_rooms_and_keep_partial_warnings(self):
        department = next(s for s in SCHEDULE['sources'] if s['name'] == '中文系本科排考表')
        self.assertEqual(len(department['events']), 41)
        self.assertFalse(department['monitor'])
        self.assertEqual(department['files'], [])
        self.assertNotIn('notice', department)
        self.assertFalse(any('treehole' in url for _, url, _ in sources()))
        today, later = '2026-12-30', '2027-01-03'
        snap = {'queries': [{'date': today}],
                'reservations': {'rooms': [{'days': [{'date': later}]}]}}
        overlay = with_exams(snap)['exams']
        for key in ('二教102', '理教403', '理教406'):
            self.assertIn((today, '14:00', '16:00', key), overlay['events'])
        for key in ('二教101', '二教102'):
            self.assertIn((later, '18:30', '20:30', key), overlay['events'])
        self.assertIn([later, '18:30', '20:30', '思政课'], overlay['warnings'])
        self.assertNotIn(department['name'], json.dumps(overlay, ensure_ascii=False))

    def test_future_classes_use_exam_rooms_once_and_exclude_lecture_halls(self):
        morning, evening = '2026-12-31', '2027-01-04'
        snap = {'queries': [{'date': morning}],
                'reservations': {'rooms': [{'days': [{'date': evening}]}]}}
        events = with_exams(snap)['exams']['events']
        expected = {'二教102', '二教109', '二教203', '理教201', '理教203', '理教206',
                    '理教211', '理教303', '理教402', '理教407', '理教408', '理教409'}
        rooms = [r for s in SCHEDULE['sources'] if s['name'].startswith('高等数学C（一）')
                 for r in s['events']]
        self.assertCountEqual(rooms, [[morning, '08:30', '10:30', key] for key in expected])
        self.assertTrue(all(tuple(row) in events for row in rooms))
        later = {room for d, a, b, room in events if (d, a, b) == (evening, '18:30', '20:30')}
        self.assertTrue({'理教403', '理教408'} <= later)
        self.assertNotIn('理教202', later)

    def test_english_finals_replace_the_warning_on_the_exam_date_only(self):
        day = '2026-12-29'
        overlay = with_exams({'queries': [{'date': day}]})['exams']
        rooms = [room for d, a, b, room in overlay['events'] if (d, a, b) == (day, '18:30', '20:30')]
        self.assertEqual(len(set(rooms)), 33)
        self.assertEqual([sum(r.startswith(k) for r in rooms) for k in ('二教', '理教', '文史')], [20, 11, 2])
        self.assertIn('文史305', rooms)
        self.assertEqual(overlay['warnings'], [[day, '14:00', '16:00', '计算概论（C）']])
        self.assertNotIn('bbs.pku.edu.cn', json.dumps(overlay))
        self.assertFalse(any('bbs.pku.edu.cn' in url for _, url, _ in sources()))
        today = with_exams({'queries': [{'date': '2026-12-30'}]})['exams']
        self.assertFalse(any(e[0] == day for e in today['events']))

    def test_booking_calendar_includes_future_exams_without_filling_missing_dates(self):
        rooms = [{'days': [{'date': d} for d in days]} for days in
                 (['2027-01-03', '2027-01-05'], ['2027-01-03', '2027-01-11'])]
        snap = {'queries': [{'date': '2026-12-30'}], 'reservations': {'rooms': rooms}}
        supplement = (1, [['2027-01-03', '09:00', '10:00', '一教101'],
                          ['2027-01-04', '09:00', '10:00', '一教102']])
        result = with_exams(snap, supplement)
        self.assertIs(result['queries'], snap['queries'])
        self.assertIs(result['reservations'], snap['reservations'])
        overlay = result['exams']
        expected = {r for r in BASE if r[0] in ('2026-12-30', '2027-01-03', '2027-01-05')}
        self.assertEqual(overlay['events'], sorted(expected | {tuple(supplement[1][0])}))
        self.assertEqual([w[3] for w in overlay['warnings']], ['军事理论', '思政课', '思政课', '计算概论（B）'])
        self.assertNotIn('exams', with_exams({'queries': [], 'reservations': None}))
        self.assertNotIn('exams', with_exams({'queries': [], 'reservations': {'rooms': [{}]}}))
        self.assertEqual(len(with_exams({'queries': [], 'reservations': {'rooms': rooms}})['exams']['events']), 44)

    def test_three_day_projection_and_new_supplement(self):
        snap = {'queries': [{'date': '2026-12-30'}, {'date': '2026-12-31'}]}
        overlay = with_exams(snap, (1, [['2026-12-30', '09:00', '10:00', '一教101']]))['exams']
        self.assertNotIn('exams', snap)
        self.assertEqual(len(overlay['events']), 47)
        self.assertEqual(overlay['warnings'][-1][-1], '思政课')
        self.assertNotIn('exams', with_exams({'queries': [{'date': '2027-01-12'}]}))
        self.assertNotIn('exams', with_exams({'queries': []}))

    def test_normalization_and_bad_rows(self):
        inventory = {'二教316', '一教101', '二教514', '国关C108'}
        data = ('日期,开始时间,结束时间,教室\n2026-12-30\t9:00\t10:00\t一101\n'
                '2026-12-30 09：00–10：00 一教 １０１\n2026-12-30 08:30 10:30 二教316\n'
                '2027-01-03 14:00 16:00 国关 c108')
        self.assertEqual(normalize(data, inventory), [('2026-12-30', '09:00', '10:00', '一教101'),
                                                      ('2027-01-03', '14:00', '16:00', '国关C108')])
        for invalid in ['2026-12-30 9:00 10:00 二教514', '2026-12-30 09:00 10:00 101',
                        '2026-12-31 14:00 14:00 一教101', '2026-12-32 09:00 10:00 一教101',
                        '2027-01-11 10:00 11:00 一教101', '2027-01-03 09:00 10:00 一教101 其他',
                        '2026-12-30 09:00 10:00 一教404']:
            with self.assertRaises(ValueError):
                normalize(data + '\n' + invalid, inventory)

    def test_monitor_only_reports_changes_and_errors(self):
        original = set(BASE)
        def reader(url):
            if url.endswith('.xlsx'):
                return b'PKnew'
            if url.endswith('.pdf'):
                raise OSError()
            return (b'<a href="a.pdf">public schedule</a>' + b'x' * 100)
        expected = {u: signature(reader(u), k) for _, u, k in sources() if k != 'pdf'}
        for name, url, kind in sources():
            if name == '法学院' and kind == 'xlsx':
                expected[url] = signature(b'PKold', kind)
        result = check(expected, reader)
        self.assertEqual(result['changed'], ['法学院'])
        self.assertCountEqual(result['failed'], ['工学院', '国际关系学院'])
        self.assertEqual(BASE, original)
        unrelated = '<html>' + '学院新闻' * 50 + '</html>'
        self.assertNotEqual(signature(unrelated.encode(), 'index'),
                            signature((unrelated + '<a href="news.htm">考场安排</a>').encode(), 'index'))
