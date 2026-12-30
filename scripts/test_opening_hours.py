import copy
import json
import unittest

from opening_hours import CONFIG, resolve_hours, timeline


class OpeningHoursTests(unittest.TestCase):
    def setUp(self):
        self.config = json.loads(CONFIG.read_text())
        self.periods = [{'period': 1, 'start': '08:00', 'end': '08:50'}]

    def state(self, segments, time):
        return next(x for x in segments if x['start'] <= time < x['end'])

    def test_boundaries_and_unknown_gaps(self):
        segments = timeline({'c1': ''}, self.periods, resolve_hours(self.config, '二教', '2026-09-28'))
        self.assertEqual(self.state(segments, '07:29')['availability'], 'closed')
        self.assertEqual(self.state(segments, '07:30')['building_status'], 'open')
        self.assertEqual(self.state(segments, '07:30')['availability'], 'unknown')
        self.assertEqual(self.state(segments, '08:00')['availability'], 'free_by_schedule')
        self.assertEqual(self.state(segments, '08:50')['availability'], 'unknown')
        self.assertEqual(self.state(segments, '22:00')['availability'], 'closed')

    def test_unknown_building_not_recommended(self):
        opening = resolve_hours(self.config, '未知教学楼', '2026-09-28')
        self.assertEqual(opening['kind'], 'unknown')
        self.assertEqual(self.state(timeline({'c1': ''}, self.periods, opening), '08:00')['availability'], 'unknown')

    def test_occupied_and_missing_period(self):
        opening = resolve_hours(self.config, '一教', '2026-09-28')
        self.assertEqual(self.state(timeline({'c1': '占用'}, self.periods, opening), '08:00')['availability'], 'occupied')
        self.assertEqual(self.state(timeline({}, self.periods, opening), '08:00')['availability'], 'unknown')

    def test_winter_finals_hours_are_inclusive_and_limited_to_the_seven_announced_buildings(self):
        extended = {'一教', '二教', '三教', '四教', '理教', '地学', '文史'}
        for building, usual in self.config['buildings'].items():
            for day in ('2026-12-27', '2026-12-28', '2027-01-01', '2027-01-10', '2027-01-11'):
                with self.subTest(building=building, day=day):
                    access = resolve_hours(self.config, building, day)
                    applies = building in extended and '2026-12-28' <= day <= '2027-01-10'
                    self.assertEqual(access['kind'], 'override' if applies else 'baseline')
                    self.assertEqual(access['hours'], {'open': '07:00', 'close': '23:00'} if applies else usual)
        segments = timeline({'c1': ''}, self.periods, resolve_hours(self.config, '三教', '2026-12-31'))
        self.assertEqual(self.state(segments, '06:59')['availability'], 'closed')
        self.assertEqual(self.state(segments, '07:00')['building_status'], 'open')
        self.assertEqual(self.state(segments, '22:59')['classroom_status'], 'unknown')
        self.assertEqual(self.state(segments, '23:00')['availability'], 'closed')

    def test_dated_closure_and_expiry(self):
        self.config['overrides'] = [{'buildings': ['一教'], 'start_date': '2026-06-08',
            'end_date': '2026-06-28', 'hours': None, 'source': {'title': '测试封楼'}}]
        opening = resolve_hours(self.config, '一教', '2026-06-28')
        self.assertEqual(self.state(timeline({'c1': ''}, self.periods, opening), '08:00')['availability'], 'closed')
        self.assertEqual(resolve_hours(self.config, '一教', '2026-06-29')['kind'], 'baseline')
        self.assertEqual(resolve_hours(self.config, '一教', '2026-09-28')['hours']['close'], '22:30')

    def test_override_and_conflict(self):
        rule = {'buildings': ['二教'], 'start_date': '2026-09-28', 'end_date': '2026-09-28',
                'hours': {'open': '07:00', 'close': '23:00'}, 'source': {'title': '测试延长'}}
        self.config['overrides'] = [rule]
        self.assertEqual(resolve_hours(self.config, '二教', '2026-09-28')['hours']['close'], '23:00')
        self.config['overrides'].append(copy.deepcopy(rule))
        with self.assertRaises(ValueError):
            resolve_hours(self.config, '二教', '2026-09-28')


if __name__ == '__main__':
    unittest.main()
