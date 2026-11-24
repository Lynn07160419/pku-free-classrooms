import hashlib
import importlib.util
import json
import sqlite3
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('campus_installer',Path(__file__).with_name('install-campus-access.py'))
installer=importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)

class InstallTests(unittest.TestCase):
    def test_failure_restores_files_and_keeps_current_database(self):
        with tempfile.TemporaryDirectory() as temporary, ExitStack() as stack:
            base=Path(temporary);root=base/'live';source=base/'source';database=base/'personal.sqlite3';dropin=base/'service/90-campus-access.conf'
            old={};hashes={};expected={}
            for index,name in enumerate(sorted(installer.FILES)):
                path=source/name;path.parent.mkdir(parents=True,exist_ok=True)
                path.write_text('pass\n' if name.endswith('.py') else 'new contents\n')
                hashes[name]=installer.sha(path)
                if index%2:
                    previous=root/name;previous.parent.mkdir(parents=True,exist_ok=True)
                    previous.write_text('original\n');old[name]=previous.read_bytes()
                expected[name]=installer.sha(root/name)
            (source/'release-manifest.json').write_text(json.dumps({'files':hashes,'expected_existing':expected}))
            with sqlite3.connect(database) as db:
                db.execute('CREATE TABLE courses(value TEXT)');db.execute("INSERT INTO courses VALUES ('keep my course')")
            calls=[]
            def run(*args):
                calls.append(tuple(map(str,args)))
                return 'active\n' if args[:2]==('systemctl','is-active') else ''
            def get(path):
                if path=='/api/access/status':
                    # Simulate a failed post-restart guard after migration. A new
                    # user write must survive rollback; restoring old DB loses it.
                    with sqlite3.connect(database) as db:
                        db.execute("INSERT INTO courses VALUES ('saved during deployment')")
                    return {'mode':'strict'}
                return {'fetched_at':'2026-11-24T12:00:00+08:00'}
            for name,value in [('ROOT',root),('DATABASE',database),('DROPIN',dropin),('BACKUPS',base/'backups'),('run',run),('get',get)]:
                stack.enter_context(patch.object(installer,name,value))
            stack.enter_context(patch.object(installer.os,'geteuid',return_value=0))
            with self.assertRaises(AssertionError):installer.main(source)
            for name in installer.FILES:
                self.assertEqual((root/name).read_bytes() if (root/name).exists() else None,old.get(name))
            self.assertFalse(dropin.exists())
            with sqlite3.connect(database) as db:self.assertEqual(db.execute('SELECT count(*) FROM courses').fetchone()[0],2)
            self.assertEqual(calls.count(('systemctl','restart','pku-classrooms')),2)
            self.assertTrue(list((base/'backups').glob('*/personal.sqlite3')))

if __name__=='__main__':unittest.main()
