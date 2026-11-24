"""Install the optional verifier on the existing ECS; preserve public access."""
import hashlib
import json
import os
import pwd
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path('/opt/pku-classrooms')
DATABASE = Path('/var/lib/pku-classrooms/personal.sqlite3')
CONFIG = DATABASE.parent / 'campus-attestation.json'
DROPIN = Path('/etc/systemd/system/pku-classrooms.service.d/91-campus-attestation.conf')
PYTHON = ROOT / 'venv/bin/python'
FILES = ('scripts/campus_attestation.py', 'scripts/campus_access.py',
         'site/dist/campus-verification.mjs', 'site/dist/campus-access.mjs')


def run(*args):
    return subprocess.run(list(map(str, args)), check=True, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT).stdout


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None


def copy(source, destination, mode=0o644):
    temporary = destination.with_name(destination.name + '.attestation-pending')
    shutil.copyfile(source, temporary)
    temporary.chmod(mode)
    temporary.replace(destination)


def get(path):
    request = Request('http://127.0.0.1:8792' + path,
                      headers={'Host':'39.96.206.228', 'X-Real-IP':'203.0.113.25'})
    with urlopen(request, timeout=12) as response:
        return json.load(response)


def main(source):
    assert os.geteuid() == 0
    os.umask(0o077)
    source = Path(source).resolve()
    manifest = json.loads((source / 'release-manifest.json').read_text())
    assert set(manifest['files']) == set(manifest['expected_existing']) == set(FILES)
    for name in FILES:
        assert sha(source / name) == manifest['files'][name], 'Invalid release: ' + name
        assert sha(ROOT / name) == manifest['expected_existing'][name], 'Live file changed: ' + name
    assert not CONFIG.exists() and not DROPIN.exists(), 'Verifier already configured; review the existing deployment'
    assert run('systemctl', 'is-active', 'pku-classrooms').strip() == 'active'
    before = get('/api/access/status')
    assert before['mode'] == 'public' and before['allowed']
    collector = get('/api/collector/status')
    # Validate the actual service runtime against an isolated database first.
    with tempfile.TemporaryDirectory(prefix='attestation-preflight-') as temporary:
        code = '''import json,sys
sys.path[:0]=[sys.argv[1]+'/scripts',sys.argv[2]+'/scripts']
from personal_api import PersonalAPI
from campus_access import CampusAccess
p=PersonalAPI(sys.argv[3]+'/test.sqlite3','https://39.96.206.228')
a=CampusAccess(None,p,attestation_config=json.load(open(sys.argv[1]+'/verifier.json')))
assert a.attestation.enabled
'''
        run(PYTHON, '-B', '-c', code, source, ROOT, temporary)
    backup = Path('/var/backups/pku-classrooms-releases') / time.strftime('campus-attestation-%Y%m%d-%H%M%S')
    backup.mkdir(mode=0o700)
    existing = [name for name in FILES if (ROOT / name).exists()]
    with tarfile.open(backup / 'files-before.tar.gz', 'w:gz') as archive:
        for name in existing:
            archive.add(ROOT / name, arcname=name)
    with sqlite3.connect('file:' + str(DATABASE) + '?mode=ro', uri=True) as original:
        with sqlite3.connect(backup / 'personal.sqlite3') as saved:
            original.backup(saved)
            assert saved.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    run('tar', 'czf', backup / 'service-config-before.tar.gz', '-C', '/',
        'etc/systemd/system/pku-classrooms.service', 'etc/systemd/system/pku-classrooms.service.d')
    shutil.copyfile(source / 'release-manifest.json', backup / 'release-manifest.json')
    # Guard against another deployment finishing while the backup was made.
    for name in FILES:
        assert sha(ROOT / name) == manifest['expected_existing'][name], 'Live file changed during backup: ' + name
    try:
        for name in FILES:
            copy(source / name, ROOT / name)
        copy(source / 'verifier.json', CONFIG, 0o600)
        service = pwd.getpwnam('pku-classrooms')
        os.chown(CONFIG, service.pw_uid, service.pw_gid)
        # Run schema changes as the app user; retain accounts and all current settings.
        migration = '''import json,sys,time
sys.path.insert(0,'/opt/pku-classrooms/scripts')
from personal_api import PersonalAPI
from campus_access import CampusAccess,validate_settings
p=PersonalAPI('/var/lib/pku-classrooms/personal.sqlite3','https://39.96.206.228')
config=json.load(open('/var/lib/pku-classrooms/campus-attestation.json'))
a=CampusAccess(None,p,attestation_config=config)
with p.db() as db:
 db.execute('BEGIN IMMEDIATE')
 revision,settings=a.settings(db)
 assert settings['mode']=='public','Access mode changed; stop deployment'
 added=[]
 if not any(n['cidr']=='240c:c001::/32' for n in settings['networks']):
  settings['networks'].append({'cidr':'240c:c001::/32','label':'北京大学本部 IPv6'})
  added=['240c:c001::/32']
  settings=validate_settings(settings)
  db.execute('UPDATE campus_settings SET revision=?,payload=? WHERE id=1',(revision+1,json.dumps(settings,ensure_ascii=False)))
 db.execute('INSERT INTO campus_audit(actor,action,stamp,details) VALUES (?,?,?,?)',
  ('deployment','enable-ipv6-attestation',time.time(),json.dumps({'endpoint':config['url'],'added_networks':added,'mode':settings['mode']},ensure_ascii=False)))
 assert db.execute('PRAGMA quick_check').fetchone()[0]=='ok'
'''
        run('runuser', '-u', 'pku-classrooms', '--', PYTHON, '-B', '-c', migration)
        DROPIN.write_text('[Service]\nEnvironment=CLASSROOM_CAMPUS_ATTESTATION_FILE=' + str(CONFIG) + '\n')
        DROPIN.chmod(0o644)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'restart', 'pku-classrooms')
        for attempt in range(20):
            try:
                state = get('/api/access/status')
                break
            except OSError:
                if attempt == 19:
                    raise
                time.sleep(.5)
        assert state['mode'] == 'public' and state['allowed'] and not state['browser_verified']
        assert state['transition'] == before['transition']
        assert state['verification']['required']
        assert get('/api/auth/session')['user'] is None
        assert get('/api/data')['snapshot']['queries']
        assert get('/api/collector/status')['fetched_at'] >= collector['fetched_at']
        print(json.dumps({'ok':True,'backup':str(backup),'mode':state['mode'],
                          'endpoint':state['verification']['endpoint']}, ensure_ascii=False))
    except Exception:
        with tarfile.open(backup / 'files-before.tar.gz') as archive:
            for name in FILES:
                if name in existing:
                    temporary = ROOT / (name + '.attestation-rollback')
                    temporary.write_bytes(archive.extractfile(name).read())
                    temporary.chmod(0o644)
                    temporary.replace(ROOT / name)
                else:
                    (ROOT / name).unlink(missing_ok=True)
        DROPIN.unlink(missing_ok=True)
        CONFIG.unlink(missing_ok=True)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'restart', 'pku-classrooms')
        # Do not restore the old SQLite over accounts/courses created after backup.
        raise


if __name__ == '__main__':
    main(sys.argv[1])
