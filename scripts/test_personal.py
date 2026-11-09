import copy
import io
import json
import tempfile
import unittest
from pathlib import Path
from personal_api import PersonalAPI
from personal_calendar import validate_course, dates_between, preview, expand, mark_conflicts, Invalid, BUILDINGS, SPORTS_VENUES
from backup_personal import backup


def course(**kw):
    return {**dict(title='',start_date='2026-11-05',start_time='10:10',end_time='12:00',building='一教',room='203',
                   recurrence={'freq':'weekly','interval':1,'weekdays':[3],'end':'forever'}),**kw}


class CalendarTests(unittest.TestCase):
    def test_ongoing_courses_resolve_active_period_without_historical_first_date(self):
        c=validate_course(course(started=True,align_start=True,start_date='2026-11-09',
            recurrence={'freq':'weekly','interval':2,'weekdays':[2,4],'end':'count','count':3}))
        self.assertEqual(c['start_date'],'2026-11-11')
        self.assertEqual(preview(c),['2026-11-11','2026-11-13','2026-11-25'])
        self.assertTrue(c['started']);self.assertNotIn('align_start',c)
        self.assertEqual(validate_course(c),c)
        monthly=validate_course(course(started=True,align_start=True,start_date='2026-11-01',
            recurrence={'freq':'monthly','mode':'date','month_day':31}))
        self.assertEqual(preview(monthly),['2026-12-31','2027-01-31','2027-03-31'])
        yearly=validate_course(course(started=True,align_start=True,start_date='2026-01-01',
            recurrence={'freq':'yearly','month':2,'month_day':29}))
        self.assertEqual(preview(yearly),['2028-02-29','2032-02-29','2036-02-29'])
        self.assertEqual(validate_course(yearly),yearly)
        with self.assertRaises(Invalid):validate_course(course(started=False,align_start=True))
        with self.assertRaises(Invalid):validate_course(course(started='yes'))
        with self.assertRaises(Invalid):validate_course(course(started=True,align_start=True,
            recurrence={'freq':'yearly','month':2,'month_day':30}))
        with self.assertRaises(Invalid):validate_course(course(start_date='2026-11-02',
            started=False,recurrence={'freq':'weekly','weekdays':[3]}))

    def test_biweekly_and_triweekly_anchor_multiple_weekdays(self):
        for n,expected in [(2,['2026-11-05','2026-11-16','2026-11-19']),(3,['2026-11-05','2026-11-23','2026-11-26'])]:
            c=validate_course(course(recurrence={'freq':'weekly','interval':n,'weekdays':[0,3]}))
            self.assertEqual(preview(c),expected)

    def test_monthly_skips_and_last_day(self):
        c=validate_course(course(start_date='2026-01-31',recurrence={'freq':'monthly','mode':'date','month_day':31}))
        self.assertEqual(preview(c),['2026-01-31','2026-03-31','2026-05-31'])
        c=validate_course(course(start_date='2028-01-31',recurrence={'freq':'monthly','mode':'last_day'}))
        self.assertEqual(preview(c),['2028-01-31','2028-02-29','2028-03-31'])
        c=validate_course(course(start_date='2026-11-05',recurrence={'freq':'monthly','mode':'nth_weekday','nth':1,'weekday':3}))
        self.assertEqual(preview(c),['2026-11-05','2026-12-03','2027-01-07'])
        c=validate_course(course(start_date='2026-11-26',recurrence={'freq':'monthly','mode':'last_weekday','weekday':3}))
        self.assertEqual(preview(c),['2026-11-26','2026-12-31','2027-01-28'])

    def test_leap_year_end_and_count(self):
        c=validate_course(course(start_date='2028-02-29',recurrence={'freq':'yearly'}))
        self.assertEqual(preview(c),['2028-02-29','2032-02-29','2036-02-29'])
        c=validate_course(course(recurrence={'freq':'daily','end':'until','until':'2026-11-06'}))
        self.assertEqual(preview(c),['2026-11-05','2026-11-06'])
        c=validate_course(course(recurrence={'freq':'daily','end':'count','count':2}))
        self.assertEqual(len(expand(c,'2026-11-05','2026-11-10',[{'original_date':'2026-11-05','payload':None}])),1)
        with self.assertRaises(Invalid):dates_between(c,'2026-01-01','2026-12-31')
        with self.assertRaises(Invalid):validate_course(course(end_time='09:00'))

    def test_moved_in_and_conflicts(self):
        c={**validate_course(course()),'id':'one','version':1}
        moved=validate_course(course(start_date='2026-12-01',recurrence={'freq':'none'}))
        events=expand(c,'2026-12-01','2026-12-01',[{'original_date':'2026-11-05','payload':moved}])
        self.assertEqual(events[0]['original_date'],'2026-11-05')
        events.append({**events[0],'id':'two','start_time':'11:00','end_time':'13:00'})
        self.assertTrue(all(e['conflict'] for e in mark_conflicts(events)))
        self.assertEqual(preview(c,'2026-11-12'),['2026-11-05'])
        self.assertEqual(preview(c,exceptions=[{'original_date':'2026-11-05','payload':None}]),['2026-11-12','2026-11-19','2026-11-26'])


class Client:
    def __init__(self,api):self.api,self.cookie,self.csrf=api,'','';self.call('/api/auth/session')
    def call(self,path,body=None,method=None,**extra):
        data=json.dumps(body).encode() if body is not None else b''
        path,_,query=path.partition('?')
        env={'PATH_INFO':path,'QUERY_STRING':query,'HTTP_HOST':'test.local','HTTP_ORIGIN':'https://test.local',
             'REQUEST_METHOD':method or ('POST' if body is not None else 'GET'),'HTTP_COOKIE':self.cookie,
             'HTTP_X_CSRF_TOKEN':self.csrf,'CONTENT_LENGTH':str(len(data)),'wsgi.input':io.BytesIO(data),'REMOTE_ADDR':'127.0.0.1',**extra}
        info=[]
        result=json.loads(b''.join(self.api(env,lambda s,h:info.append((int(s.split()[0]),dict(h))))))
        if 'Set-Cookie' in info[0][1]:self.cookie=info[0][1]['Set-Cookie'].split(';')[0]
        if 'csrf' in result:self.csrf=result['csrf']
        self.headers=info[0][1]
        return info[0][0],result
    def register(self,name):return self.call('/api/auth/register',{'username':name,'password':'test-password-123'})


class PersonalTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.clock=1800000000
        self.api=PersonalAPI(Path(self.tmp.name)/'personal.db','https://test.local',now=lambda:self.clock)
        self.a=Client(self.api);self.b=Client(self.api)
    def tearDown(self):self.tmp.cleanup()
    def test_sports_venues_save_sync_and_edit_without_reference_or_room(self):
        self.a.register('sports_student')
        self.b.call('/api/auth/login',{'username':'sports_student','password':'test-password-123'})
        self.assertEqual(len(BUILDINGS),10)
        for venue in SPORTS_VENUES:
            raw=course(building=venue,room='',reference_building='')
            self.assertEqual(self.a.call('/api/me/courses/preview',raw)[0],200)
            status,result=self.a.call('/api/me/courses',raw);self.assertEqual(status,200)
            saved=next(c for c in self.b.call('/api/me/courses')[1]['courses'] if c['id']==result['id'])
            self.assertEqual((saved['building'],saved['place'],saved['reference_building'],saved['room']),(venue,venue,'',''))
            changed={**raw,'room':' 篮球场 '}
            self.assertEqual(self.b.call('/api/me/courses/'+saved['id'],{'version':1,'scope':'all','course':changed},'PATCH')[0],200)
            event=next(e for e in self.a.call('/api/me/calendar?start=2026-11-05&end=2026-11-05')[1]['events'] if e['id']==saved['id'])
            self.assertEqual(event['room'],'篮球场');self.assertEqual(event['building'],venue)
            status,_=self.a.call('/api/me/preferences',{'study_choice':{'key':'2026-11-05|between|720|910','building':venue,'room':'101'}},'PATCH')
            self.assertEqual(status,400)
        with self.assertRaises(Invalid):validate_course(course(building='不存在的体育馆',room=''))
        with self.assertRaises(Invalid):validate_course(course(building='',place='图书馆',reference_building='邱德拔'))
    def test_other_location_room_optional_on_preview_save_sync_and_edit(self):
        self.a.register('other_location')
        self.b.call('/api/auth/login',{'username':'other_location','password':'test-password-123'})
        raw=course(building='',place='图书馆',room='',recurrence={'freq':'weekly','weekdays':[3]})
        self.assertEqual(self.a.call('/api/me/courses/preview',raw)[0],200)
        status,result=self.a.call('/api/me/courses',raw)
        self.assertEqual(status,200)
        saved=next(c for c in self.b.call('/api/me/courses')[1]['courses'] if c['id']==result['id'])
        self.assertEqual((saved['place'],saved['room'],saved['recurrence']['end']),('图书馆','','forever'))
        for version,room in [(1,' 报告厅 '),(2,'')]:
            changed={**raw,'room':room}
            self.assertEqual(self.b.call('/api/me/courses/'+saved['id'],{'version':version,'scope':'all','course':changed},'PATCH')[0],200)
            event=next(e for e in self.a.call('/api/me/calendar?start=2026-11-05&end=2026-11-05')[1]['events'] if e['id']==saved['id'])
            self.assertEqual(event['room'],room.strip())
        for room in ['', '   ', None]:
            missing_room={k:v for k,v in raw.items() if k!='room'} if room is None else {**raw,'room':room}
            self.assertEqual(validate_course(missing_room)['room'],'')
        for place in ['', '   ']:
            self.assertEqual(self.a.call('/api/me/courses',{**raw,'place':place})[0],400)
    def test_room_required_on_writes_but_legacy_courses_remain_readable(self):
        self.a.register('student1')
        for raw in (course(room=''),course(room='   '),{k:v for k,v in course().items() if k!='room'}):
            for path in ('/api/me/courses','/api/me/courses/preview'):
                status,result=self.a.call(path,raw)
                self.assertEqual(status,400);self.assertEqual(result['error'],'请填写教室号')
        key=self.a.call('/api/me/courses',course())[1]['id']
        self.assertEqual(self.a.call('/api/me/courses/'+key,{'scope':'all','version':1,'course':course(room=' ')},'PATCH')[0],400)
        with self.api.db() as db:
            legacy=validate_course(course());legacy['room']=''
            db.execute('UPDATE courses SET payload=? WHERE id=?',(json.dumps(legacy),key))
        rows=self.a.call('/api/me/calendar?start=2026-11-05&end=2026-11-05')[1]['events']
        self.assertEqual(rows[0]['room'],'')
        self.assertEqual(self.a.call('/api/me/courses/'+key,{'scope':'one','version':1,'original_date':'2026-11-05'},'DELETE')[0],200)
        self.assertEqual(self.a.call('/api/me/courses/'+key,{'scope':'all','version':2,'course':course(room=' 报告厅 ')},'PATCH')[0],200)
        self.assertEqual(self.a.call('/api/me/courses')[1]['courses'][0]['room'],'报告厅')
    def test_ongoing_future_first_saved_across_devices_and_renamed_without_shift(self):
        self.a.register('student1')
        self.b.call('/api/auth/login',{'username':'student1','password':'test-password-123'})
        raw=course(started=True,align_start=True,start_date='2026-11-09',
            recurrence={'freq':'weekly','interval':3,'weekdays':[2],'end':'forever'})
        status,result=self.a.call('/api/me/courses',raw);self.assertEqual(status,200)
        saved=self.b.call('/api/me/courses')[1]['courses'][0]
        self.assertTrue(saved['started']);self.assertEqual(saved['start_date'],'2026-11-11')
        self.assertNotIn('align_start',saved)
        saved['title']='Renamed'
        self.assertEqual(self.b.call('/api/me/courses/'+result['id'],
            {'version':1,'scope':'all','course':saved},'PATCH')[0],200)
        events=self.a.call('/api/me/calendar?start=2026-11-01&end=2026-12-10')[1]['events']
        self.assertEqual([e['date'] for e in events],['2026-11-11','2026-12-02'])

    def test_auth_recovery_revocation_password_delete(self):
        status,result=self.a.register('student1');self.assertEqual(status,200)
        recovery=result['recovery_code']
        self.assertIn('Secure',self.a.headers['Set-Cookie']);self.assertIn('HttpOnly',self.a.headers['Set-Cookie'])
        self.assertEqual(self.b.call('/api/auth/login',{'username':'student1','password':'test-password-123'})[0],200)
        self.a.call('/api/me/courses',course())
        code,reset=self.a.call('/api/auth/recover',{'username':'student1','password':'new-password-123','recovery_code':recovery})
        self.assertEqual(code,200);self.assertNotEqual(reset['recovery_code'],recovery)
        self.assertEqual(self.b.call('/api/me/courses')[0],401)
        self.assertEqual(self.a.call('/api/auth/recover',{'username':'student1','password':'new-password-123','recovery_code':recovery})[0],401)
        self.assertEqual(self.a.call('/api/auth/password',{'password':'new-password-123','new_password':'third-password-123'})[0],200)
        self.assertEqual(self.a.call('/api/auth/logout',{})[0],200)
        self.assertEqual(self.a.call('/api/me/courses')[0],401)
        self.a.call('/api/auth/login',{'username':'student1','password':'third-password-123'})
        self.assertEqual(self.a.call('/api/auth/delete',{'password':'third-password-123'})[0],200)
        with self.api.db() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM courses').fetchone()[0],0)
            self.assertEqual(db.execute('SELECT count(*) FROM users').fetchone()[0],0)

    def test_isolation_csrf_origin_versions_and_sync(self):
        self.a.register('student1');self.b.register('student2')
        code,data=self.a.call('/api/me/courses',course());self.assertEqual(code,200);key=data['id']
        self.assertEqual(self.b.call('/api/me/courses')[1]['courses'],[])
        change={'scope':'all','version':1,'course':course(title='changed')}
        self.assertEqual(self.b.call('/api/me/courses/'+key,change,'PATCH')[0],404)
        self.assertEqual(self.a.call('/api/me/courses/'+key,change,'PATCH',HTTP_X_CSRF_TOKEN='wrong')[0],403)
        self.assertEqual(self.a.call('/api/me/courses/'+key,change,'PATCH',HTTP_ORIGIN='https://evil.local')[0],403)
        self.assertEqual(self.a.call('/api/me/courses/'+key,change,'PATCH')[0],200)
        self.assertEqual(self.a.call('/api/me/courses/'+key,change,'PATCH')[0],409)
        self.b.call('/api/auth/login',{'username':'student1','password':'test-password-123'})
        self.assertEqual(self.b.call('/api/me/courses')[1]['courses'][0]['title'],'changed')
        self.a.call('/api/me/preferences',{'proximity':'next'},'PATCH')
        self.assertEqual(self.b.call('/api/me')[1]['preferences']['proximity'],'next')

    def test_cancel_move_split_and_counts(self):
        self.a.register('student1')
        base=course(recurrence={'freq':'daily','end':'count','count':5})
        key=self.a.call('/api/me/courses',base)[1]['id']
        self.assertEqual(self.a.call('/api/me/courses/'+key,{'version':1,'scope':'one','original_date':'2026-11-06'},'DELETE')[0],200)
        moved=course(start_date='2026-12-01',recurrence={'freq':'none'},building='',place='图书馆',reference_building='一教')
        self.assertEqual(self.a.call('/api/me/courses/'+key,{'version':2,'scope':'one','original_date':'2026-11-05','course':moved},'PATCH')[0],200)
        events=self.a.call('/api/me/calendar?start=2026-12-01&end=2026-12-01')[1]['events']
        self.assertEqual(len(events),1);self.assertEqual(events[0]['place'],'图书馆')
        future=course(start_date='2026-11-07',title='future',recurrence={'freq':'daily','end':'count','count':5})
        self.assertEqual(self.a.call('/api/me/courses/'+key,{'version':3,'scope':'future','original_date':'2026-11-07','course':future},'PATCH')[0],200)
        data=self.a.call('/api/me/calendar?start=2026-11-01&end=2026-12-05')[1]
        self.assertEqual([e['date'] for e in data['events']],['2026-11-07','2026-11-08','2026-11-09','2026-12-01'])
        self.assertEqual(data['events'][0]['title'],'future')
        self.assertEqual(self.a.call('/api/me/calendar?start=2026-01-01&end=2026-12-31')[0],400)

    def test_study_choices_sync_merge_and_remain_private(self):
        self.a.register('student1');self.b.register('student2')
        first={'key':'2026-11-05|before|420|610','building':'一教','room':'102'}
        second={'key':'2026-11-05|after|1020|1350','building':'二教','room':'203'}
        status,result=self.a.call('/api/me/preferences',{'study_choice':first},'PATCH')
        self.assertEqual(status,200)
        self.assertEqual(result['preferences']['proximity'],'balanced')
        self.assertEqual(result['preferences']['study_choices'][first['key']],{'building':'一教','room':'102'})
        self.assertNotIn('study_choices',self.b.call('/api/me/preferences')[1]['preferences'])
        self.b.call('/api/auth/login',{'username':'student1','password':'test-password-123'})
        self.assertEqual(self.b.call('/api/me/preferences')[1]['preferences'],result['preferences'])
        self.b.call('/api/me/preferences',{'study_choice':second},'PATCH')
        self.a.call('/api/me/preferences',{'proximity':'next'},'PATCH')
        prefs=self.b.call('/api/me/calendar?start=2026-11-05&end=2026-11-05')[1]['preferences']
        self.assertEqual(prefs['proximity'],'next');self.assertEqual(set(prefs['study_choices']),{first['key'],second['key']})
        self.assertEqual(self.a.call('/api/me/preferences',{'study_choice':first},'PATCH',HTTP_X_CSRF_TOKEN='wrong')[0],403)
        self.assertEqual(self.a.call('/api/me/preferences',{'study_choice':first},'PATCH',HTTP_ORIGIN='https://evil.local')[0],403)
        for bad in [None,{},dict(first,key='2026-11-99|before|420|610'),dict(first,key='2026-11-05|before|610|420'),dict(first,building='不存在'),dict(first,room=''),dict(first,room='x'*31),dict(first,room='10\n2')]:
            self.assertEqual(self.a.call('/api/me/preferences',{'study_choice':bad},'PATCH')[0],400)
        self.assertEqual(self.b.call('/api/me/preferences')[1]['preferences'],prefs)

    def test_rate_limit_expiry_and_no_plaintext_storage(self):
        self.a.register('student1')
        for i in range(8):self.b.call('/api/auth/login',{'username':'student1','password':'wrong-password'})
        self.assertEqual(self.b.call('/api/auth/login',{'username':'student1','password':'test-password-123'})[0],429)
        with self.api.db() as db:
            user=db.execute('SELECT * FROM users').fetchone()
            self.assertTrue(user['password'].startswith('$argon2id$'))
            self.assertNotIn('test-password',user['password'])
            self.assertNotEqual(db.execute('SELECT token FROM sessions WHERE user_id IS NOT NULL').fetchone()[0],self.a.cookie.split('=')[1])
        self.clock+=31*86400
        self.assertEqual(self.a.call('/api/me')[0],401)

    def test_online_backup_and_retention(self):
        self.a.register('student1');self.a.call('/api/me/courses',course(title='saved'))
        with self.api.db() as live:
            for _ in range(9): saved=backup(self.api.database,Path(self.tmp.name)/'backups')
            self.assertEqual(len(list(saved.parent.glob('*.sqlite3'))),7)
            import sqlite3
            with sqlite3.connect(saved) as restored:
                self.assertEqual(restored.execute('PRAGMA integrity_check').fetchone()[0],'ok')
                self.assertEqual(json.loads(restored.execute('SELECT payload FROM courses').fetchone()[0])['title'],'saved')
        self.assertEqual(saved.stat().st_mode & 0o777,0o600)

    def test_until_boundary_one_off_cancellation_and_future_stop(self):
        self.a.register('student1')
        base=course(recurrence={'freq':'weekly','interval':2,'weekdays':[0,3],'end':'until','until':'2026-12-03'})
        key=self.a.call('/api/me/courses',base)[1]['id']
        self.assertEqual(self.a.call('/api/me/courses/'+key,{'scope':'future','version':1,'original_date':'2026-11-19'},'DELETE')[0],200)
        rows=self.a.call('/api/me/calendar?start=2026-11-01&end=2026-12-05')[1]['events']
        self.assertEqual([e['date'] for e in rows],['2026-11-05','2026-11-16'])
        single=self.a.call('/api/me/courses',course(recurrence={'freq':'none'}))[1]['id']
        self.assertEqual(self.a.call('/api/me/courses/'+single,{'scope':'all','version':1},'DELETE')[0],200)


if __name__ == '__main__':unittest.main()
