"""Publish only the library fallback files, keeping the existing public mode.

No production build or database migration. Rollback restores code, never an old
database over accounts or courses saved during the release.
"""
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path('/opt/pku-classrooms')
DATABASE = Path('/var/lib/pku-classrooms/personal.sqlite3')
BACKUPS = Path('/var/backups/pku-classrooms-releases')
PYTHON = ROOT / 'venv/bin/python'
FILES = ('scripts/campus_access.py', 'site/dist/campus-access.mjs',
         'site/dist/campus-verification.mjs', 'site/dist/admin/access.mjs',
         'site/dist/admin/index.html')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(*args):
    return subprocess.run(list(map(str, args)), check=True, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT).stdout


def snapshot():
    with sqlite3.connect('file:' + str(DATABASE) + '?mode=ro', uri=True) as db:
        row = db.execute('SELECT revision,payload FROM campus_settings WHERE id=1').fetchone()
        return {'revision': row[0], 'settings': json.loads(row[1]),
                'users': db.execute('SELECT count(*) FROM users').fetchone()[0],
                'courses': db.execute('SELECT count(*) FROM courses').fetchone()[0],
                'quick_check': db.execute('PRAGMA quick_check').fetchone()[0]}


def request(path, body=None):
    headers = {'Host': '39.96.206.228', 'X-Real-IP': '203.0.113.25'}
    data = None if body is None else json.dumps(body).encode()
    if data is not None:
        headers.update({'Origin': 'https://39.96.206.228', 'Content-Type': 'application/json'})
    try:
        response = urlopen(Request('http://127.0.0.1:8792' + path, data=data, headers=headers), timeout=12)
    except HTTPError as error:
        response = error
    with response:
        return response.status, json.load(response)


def replace(source, destination):
    previous = destination.stat()
    temporary = destination.with_name(destination.name + '.library-pending')
    shutil.copyfile(source, temporary)
    temporary.chmod(previous.st_mode & 0o777)
    os.chown(temporary, previous.st_uid, previous.st_gid)
    temporary.replace(destination)


def main(source):
    assert os.geteuid() == 0
    os.umask(0o077)
    source = Path(source).resolve()
    manifest = json.loads((source / 'release-manifest.json').read_text())
    assert set(manifest['files']) == set(manifest['expected_existing']) == set(FILES)

    def guard():
        for name in FILES:
            assert sha(source / name) == manifest['files'][name], 'Invalid release: ' + name
            assert sha(ROOT / name) == manifest['expected_existing'][name], 'Live file changed: ' + name
        for name, digest in manifest['guard_files'].items():
            assert sha(ROOT / name) == digest, 'Dependency changed: ' + name

    guard()
    before = snapshot()
    assert before['quick_check'] == 'ok' and before['settings']['mode'] == 'public'
    assert before['revision'] == manifest['expected_revision']
    free = shutil.disk_usage(ROOT).free
    assert free > max(128 * 1024 * 1024, DATABASE.stat().st_size * 4), 'Insufficient backup space'
    assert run('systemctl', 'is-active', 'pku-classrooms').strip() == 'active'
    code, status_before = request('/api/access/status')
    assert code == 200 and status_before['allowed'] and status_before['mode'] == 'public'
    # Only an empty, temporary database is used during runtime compatibility checks.
    with tempfile.TemporaryDirectory(prefix='campus-library-preflight-') as temporary:
        code = '''import sys
sys.path[:0]=[sys.argv[1]+'/scripts',sys.argv[2]+'/scripts']
from personal_api import PersonalAPI
from campus_access import CampusAccess
p=PersonalAPI(sys.argv[3]+'/test.sqlite3','https://39.96.206.228')
a=CampusAccess(None,p,attestation_config={})
with p.db() as db:
 _,s=a.settings(db)
 assert s['mode']=='public' and s['library_verification_enabled']
'''
        run(PYTHON, '-B', '-c', code, source, ROOT, temporary)
    backup = BACKUPS / time.strftime('campus-library-%Y%m%d-%H%M%S')
    backup.mkdir(mode=0o700, parents=True)
    with tarfile.open(backup / 'files-before.tar.gz', 'w:gz') as archive:
        for name in FILES:
            archive.add(ROOT / name, arcname=name)
    with sqlite3.connect('file:' + str(DATABASE) + '?mode=ro', uri=True) as original:
        with sqlite3.connect(backup / 'personal.sqlite3') as saved:
            original.backup(saved)
            assert saved.execute('PRAGMA quick_check').fetchone()[0] == 'ok'
    (backup / 'before.json').write_text(json.dumps(before, ensure_ascii=False, indent=2))
    shutil.copyfile(source / 'release-manifest.json', backup / 'release-manifest.json')
    guard()
    latest = snapshot()
    assert (latest['revision'], latest['settings']) == (before['revision'], before['settings']), 'Settings changed during backup'
    try:
        for name in FILES:
            replace(source / name, ROOT / name)
        run('systemctl', 'restart', 'pku-classrooms')
        for attempt in range(20):
            try:
                code, state = request('/api/access/status')
                if code == 200:
                    break
            except OSError:
                if attempt == 19:
                    raise
            time.sleep(.5)
        assert code == 200 and state['mode'] == 'public' and state['allowed']
        assert not state['browser_verified'] and state['library_verification']['required']
        assert state['verification'] == status_before['verification']
        assert state['transition'] == status_before['transition']
        assert request('/api/access/library-verify')[0] == 405
        assert request('/api/access/library-verify', {'result': {'flag': False}})[0] == 403
        assert request('/api/me/courses')[0] == request('/api/me/access-settings')[0] == 401
        code, data = request('/api/data')
        assert code == 200 and data['snapshot']['queries']
        assert request('/api/collector/status')[0] == 200
        after = snapshot()
        assert after['quick_check'] == 'ok'
        assert (after['revision'], after['settings']) == (before['revision'], before['settings'])
        for name in FILES:
            assert sha(ROOT / name) == manifest['files'][name]
        result = {'ok': True, 'backup': str(backup), 'mode': state['mode'],
                  'library_enabled': True, 'before_users': before['users'], 'after_users': after['users'],
                  'before_courses': before['courses'], 'after_courses': after['courses'],
                  'database': after['quick_check'], 'free_bytes': shutil.disk_usage(ROOT).free}
        (backup / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2))
        print(json.dumps(result, ensure_ascii=False))
    except Exception:
        with tempfile.TemporaryDirectory(prefix='library-rollback-') as temporary:
            with tarfile.open(backup / 'files-before.tar.gz') as archive:
                for name in FILES:
                    old = Path(temporary) / Path(name).name
                    old.write_bytes(archive.extractfile(name).read())
                    replace(old, ROOT / name)
        run('systemctl', 'restart', 'pku-classrooms')
        # Keep all accounts, courses and browser qualifications in the current DB.
        raise


if __name__ == '__main__':
    main(sys.argv[1])
