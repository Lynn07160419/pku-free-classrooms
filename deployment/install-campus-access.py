"""Install a checked campus-access release on the existing ECS, in public mode only."""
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
from urllib.request import Request, urlopen

ROOT = Path('/opt/pku-classrooms')
DATABASE = Path('/var/lib/pku-classrooms/personal.sqlite3')
BACKUPS = Path('/var/backups/pku-classrooms-releases')
PYTHON = ROOT / 'venv/bin/python'
DROPIN = Path('/etc/systemd/system/pku-classrooms.service.d/90-campus-access.conf')
FILES = {
    'scripts/campus_access.py', 'scripts/campus_attestation.py', 'scripts/admin_stats.py', 'scripts/personal_api.py', 'scripts/mobile_server.py',
    'site/dist/campus-access.mjs', 'site/dist/campus-verification.mjs', 'site/dist/campus-access.css', 'site/dist/app.mjs', 'site/dist/guide.mjs',
    'site/dist/index.html', 'site/dist/my/index.html', 'site/dist/my/my.mjs',
    'site/dist/admin/index.html', 'site/dist/admin/admin.mjs', 'site/dist/admin/admin.css', 'site/dist/admin/access.mjs',
}

def run(*args):
    return subprocess.run(list(map(str, args)), check=True, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT).stdout

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None

def atomic_copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
    temporary = target.with_name(target.name+'.campus-pending')
    shutil.copyfile(source, temporary)
    temporary.chmod(0o644)
    temporary.replace(target)

def get(path):
    request = Request('http://127.0.0.1:8792'+path, headers={'Host':'39.96.206.228','X-Real-IP':'203.0.113.25'})
    with urlopen(request, timeout=12) as response:
        return json.load(response)

def main(source):
    assert os.geteuid() == 0, 'Run as root'
    os.umask(0o077)
    source = Path(source).resolve()
    manifest = json.loads((source/'release-manifest.json').read_text())
    assert set(manifest['files']) == FILES == set(manifest['expected_existing'])
    for name in sorted(FILES):
        assert sha(source/name) == manifest['files'][name], f'Invalid release: {name}'
        assert sha(ROOT/name) == manifest['expected_existing'][name], f'Deployed file changed: {name}'
    assert run('systemctl','is-active','pku-classrooms').strip() == 'active'
    assert not DROPIN.exists(), 'Access feature already configured; review rather than overwrite'
    before = get('/api/collector/status')
    # Compile and initialize only an isolated database before touching live files.
    with tempfile.TemporaryDirectory(prefix='campus-preflight-') as temporary:
        code = "import sys;sys.path[:0]=[sys.argv[1]+'/scripts',sys.argv[2]+'/scripts'];from personal_api import PersonalAPI;from campus_access import CampusAccess;CampusAccess(None,PersonalAPI(sys.argv[3]+'/test.sqlite3'));print('Isolated schema OK')"
        run(PYTHON,'-c',code,source,ROOT,temporary)
        for name in FILES:
            if name.endswith('.py'):
                compile((source/name).read_text(),name,'exec')
    backup = BACKUPS / time.strftime('campus-public-%Y%m%d-%H%M%S')
    backup.mkdir(parents=True, mode=0o700)
    existing = [name for name in FILES if (ROOT/name).exists()]
    with tarfile.open(backup/'files-before.tar.gz','w:gz') as archive:
        for name in existing:
            archive.add(ROOT/name, arcname=name)
    with sqlite3.connect(DATABASE) as original, sqlite3.connect(backup/'personal.sqlite3') as saved:
        original.backup(saved)
        assert saved.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    run('tar','czf',backup/'service-config-before.tar.gz','-C','/','etc/systemd/system/pku-classrooms.service','etc/systemd/system/pku-classrooms.service.d')
    (backup/'release-manifest.json').write_text(json.dumps(manifest,indent=2))
    try:
        for name in FILES:
            atomic_copy(source/name, ROOT/name)
        # Run migrations as the service user so WAL/SHM ownership stays correct.
        code = '''import json,sys,time
sys.path.insert(0,'/opt/pku-classrooms/scripts')
from personal_api import PersonalAPI
from campus_access import CampusAccess
p=PersonalAPI('/var/lib/pku-classrooms/personal.sqlite3')
a=CampusAccess(None,p)
with p.db() as db:
 db.execute('BEGIN IMMEDIATE')
 revision,settings=a.settings(db)
 assert settings['mode']=='public', 'Refusing to overwrite a restrictive mode'
 settings.update(transition_enabled=True,transition_start='2026-11-24T00:00',transition_end='2026-12-08T00:00')
 db.execute('UPDATE campus_settings SET revision=?,payload=? WHERE id=1',(revision+1,json.dumps(settings,ensure_ascii=False)))
 db.execute('INSERT INTO campus_audit(actor,action,stamp,details) VALUES (?,?,?,?)',('deployment','prepare-public-transition',time.time(),json.dumps(settings,ensure_ascii=False)))
 assert db.execute('PRAGMA quick_check').fetchone()[0]=='ok'
print('Public mode and transition prepared')
'''
        run('runuser','-u','pku-classrooms','--',PYTHON,'-c',code)
        DROPIN.parent.mkdir(exist_ok=True)
        DROPIN.write_text('[Service]\nEnvironment=CLASSROOM_CAMPUS_ACCESS=1\n')
        DROPIN.chmod(0o644)
        run('systemctl','daemon-reload')
        run('systemctl','restart','pku-classrooms')
        for attempt in range(20):
            try:
                state = get('/api/access/status')
                break
            except OSError:
                if attempt == 19:
                    raise
                time.sleep(.5)
        assert state['mode']=='public' and state['allowed'] and not state['on_campus']
        assert state['transition']['active'] and state['transition']['auto_close_seconds']==30
        assert state['transition']['after_end']=='manual'
        assert get('/api/data')['snapshot']['queries']
        assert get('/api/auth/session')['user'] is None
        assert get('/api/collector/status')['fetched_at'] >= before['fetched_at']
        print(json.dumps({'ok':True,'backup':str(backup),'mode':state['mode'],'transition':state['transition']},ensure_ascii=False))
    except Exception:
        with tempfile.TemporaryDirectory(prefix='campus-rollback-') as temporary:
            with tarfile.open(backup/'files-before.tar.gz') as archive:
                for name in existing:
                    target=Path(temporary)/name
                    target.parent.mkdir(parents=True,exist_ok=True)
                    target.write_bytes(archive.extractfile(name).read())
            for name in FILES:
                old = Path(temporary)/name
                if old.exists():
                    atomic_copy(old,ROOT/name)
                else:
                    (ROOT/name).unlink(missing_ok=True)
        DROPIN.unlink(missing_ok=True)
        run('systemctl','daemon-reload')
        run('systemctl','restart','pku-classrooms')
        raise

if __name__=='__main__':
    main(sys.argv[1])
