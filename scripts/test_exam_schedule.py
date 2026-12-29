import json
import unittest
from datetime import date

from check_exam_sources import check, signature, sources
from exam_schedule import BASE, RESERVED, ROOT, SCHEDULE, normalize, with_exams


class FinalsTests(unittest.TestCase):
    def test_published_data_consistency(self):
        self.assertEqual(len(BASE), sum(len(s['events']) for s in SCHEDULE['sources']))
        self.assertEqual(len(BASE), 177)
        self.assertEqual(len({row[3] for row in BASE}), 68)
        for day, start, end, key in BASE:
            date.fromisoformat(day)
            self.assertTrue(SCHEDULE['start'] <= day <= SCHEDULE['end'])
            self.assertTrue('07:00' <= start < end <= '23:00')
            self.assertNotIn(key, RESERVED)
            self.assertRegex(key, r'^(?:[一二三四理]教|地学|文史|哲学|国关|政管)C?\d{3}$')
        hashes = json.loads((ROOT / 'config/exam_source_hashes.json').read_text())
        self.assertEqual(set(hashes), {url for _, url, _ in sources()})

    def test_three_day_projection_and_new_supplement(self):
        snap = {'queries': [{'date': '2026-12-30'}, {'date': '2026-12-31'}]}
        overlay = with_exams(snap, (1, [['2026-12-30', '09:00', '10:00', '一教101']]))['exams']
        self.assertNotIn('exams', snap)
        self.assertEqual(len(overlay['events']), 23)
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
