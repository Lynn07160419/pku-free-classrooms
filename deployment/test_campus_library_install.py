import importlib.util
import json
import sqlite3
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('library_installer', Path(__file__).with_name('install-campus-library.py'))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class LibraryInstallTests(unittest.TestCase):
    def test_failed_health_check_restores_files_without_losing_new_courses(self):
        with tempfile.TemporaryDirectory() as temporary, ExitStack() as stack:
            base = Path(temporary)
            root, source, database = base/'live', base/'source', base/'personal.sqlite3'
            old, hashes, expected = {}, {}, {}
            for name in installer.FILES:
                previous, new = root/name, source/name
                previous.parent.mkdir(parents=True, exist_ok=True)
                new.parent.mkdir(parents=True, exist_ok=True)
                previous.write_text('old code\n')
                new.write_text('new code\n')
                old[name] = previous.read_bytes()
                hashes[name], expected[name] = installer.sha(new), installer.sha(previous)
            (source/'release-manifest.json').write_text(json.dumps({
                'files': hashes, 'expected_existing': expected, 'guard_files': {}, 'expected_revision': 6}))
            with sqlite3.connect(database) as db:
                db.executescript('CREATE TABLE users(id TEXT); CREATE TABLE courses(id TEXT); '
                                 'CREATE TABLE campus_settings(id INTEGER,revision INTEGER,payload TEXT);')
                db.execute('INSERT INTO campus_settings VALUES (1,6,?)', (json.dumps({'mode': 'public'}),))
                db.execute("INSERT INTO courses VALUES ('before-deploy')")
            calls, probes = [], []

            def run(*args):
                calls.append(tuple(map(str, args)))
                return 'active\n' if args[:2] == ('systemctl', 'is-active') else ''

            def request(path, body=None):
                probes.append(path)
                if len(probes) == 1:
                    return 200, {'mode': 'public', 'allowed': True}
                with sqlite3.connect(database) as db:
                    db.execute("INSERT INTO courses VALUES ('saved-during-deploy')")
                return 200, {'mode': 'strict', 'allowed': False}

            for name, value in [('ROOT',root), ('DATABASE',database), ('BACKUPS',base/'backups'),
                                ('run',run), ('request',request)]:
                stack.enter_context(patch.object(installer, name, value))
            stack.enter_context(patch.object(installer.os, 'geteuid', return_value=0))
            stack.enter_context(patch.object(installer.os, 'chown'))
            with self.assertRaises(AssertionError):
                installer.main(source)
            for name in installer.FILES:
                self.assertEqual((root/name).read_bytes(), old[name])
            with sqlite3.connect(database) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM courses').fetchone()[0], 2)
            self.assertEqual(calls.count(('systemctl','restart','pku-classrooms')), 2)
            self.assertTrue(list((base/'backups').glob('*/personal.sqlite3')))


if __name__ == '__main__':
    unittest.main()
