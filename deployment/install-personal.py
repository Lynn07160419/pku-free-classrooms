"""Deploy a verified personal-timetable release; preserve the independent collector.

Run as root on the existing ECS: python3 install-personal.py /path/to/release
The release includes release-manifest.json with file hashes and optional current hashes.
"""
import hashlib
import json
import os
import pwd
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path('/opt/pku-classrooms')
DATABASE = Path('/var/lib/pku-classrooms/personal.sqlite3')
UNITS = ('pku-personal-backup.service', 'pku-personal-backup.timer')
ALLOWED = {
    'scripts/mobile_server.py', 'scripts/personal_api.py', 'scripts/personal_calendar.py',
    'scripts/backup_personal.py', 'scripts/serve.py', 'scripts/start_preview.py',
    'site/dist/index.html', 'site/dist/style.css', 'site/dist/personal-engine.mjs', 'site/dist/course-locations.mjs',
    'site/dist/my/index.html', 'site/dist/my/my.mjs', 'site/dist/my/my.css',
    'deployment/requirements.txt', 'deployment/pku-personal-backup.service',
    'deployment/pku-personal-backup.timer', 'deployment/personal-timetable.md',
    'deployment/install-personal.py', 'README.md',
}


def run(*args):
    return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT).stdout


def atomic_copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
    # mkdtemp parent mode can differ; installed static directories must be traversable by nginx.
    if str(target).startswith(str(ROOT / 'site')):
        target.parent.chmod(0o755)
    pending = target.with_name(target.name + '.personal-pending')
    shutil.copyfile(source, pending)
    pending.chmod(0o644)
    pending.replace(target)


def get(path):
    request = Request('http://127.0.0.1:8792' + path, headers={'Host': '39.96.206.228'})
    with urlopen(request, timeout=10) as response:
        return json.load(response), response.headers


def collector_state():
    state = json.loads(run('/usr/local/bin/pku-browser', 'status'))
    return {k: state.get(k) for k in ('enabled', 'status', 'last_success', 'fetched_at', 'next_attempt', 'attempts')}


def main(source):
    assert os.geteuid() == 0, 'Run as root'
    os.umask(0o077)
    source = Path(source).resolve()
    manifest = json.loads((source / 'release-manifest.json').read_text())
    assert set(manifest['files']) == ALLOWED, 'Unexpected release files'
    for name, expected in manifest['files'].items():
        assert hashlib.sha256((source / name).read_bytes()).hexdigest() == expected, f'Release checksum: {name}'
    for name, expected in manifest.get('expected_existing', {}).items():
        assert hashlib.sha256((ROOT / name).read_bytes()).hexdigest() == expected, f'Changed deployed file: {name}'
    assert run('systemctl', 'is-active', 'pku-classrooms.service').strip() == 'active'
    before = collector_state()
    collector_pid = run('systemctl', 'show', '--property=MainPID', 'pku-browser-collector', 'pku-browser-display')
    backup = Path(tempfile.mkdtemp(prefix='pku-personal-deploy-', dir='/var/backups'))
    existing = {}
    # Backup the complete app source trees (not credentials, venv or classroom data).
    for name in ('scripts', 'site', 'config', 'deployment'):
        if (ROOT / name).exists():
            shutil.copytree(ROOT / name, backup / 'code' / name, ignore=shutil.ignore_patterns('__pycache__'))
    for name in ALLOWED:
        target = ROOT / name
        existing[name] = target.is_file()
        if target.is_file() and not (backup / 'code' / name).exists():
            (backup / 'code' / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, backup / 'code' / name)
    for name in UNITS:
        unit = Path('/etc/systemd/system') / name
        if unit.exists():
            shutil.copy2(unit, backup / name)
    if DATABASE.exists():
        with sqlite3.connect(DATABASE.as_uri() + '?mode=ro', uri=True) as db:
            with sqlite3.connect(backup / 'personal-before.sqlite3') as destination:
                db.backup(destination)
                assert destination.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    (backup / 'requirements-before.txt').write_text(run(str(ROOT / 'venv/bin/pip'), 'freeze'))
    (backup / 'before.json').write_text(json.dumps({'collector': before, 'files': existing, 'manifest': manifest}, ensure_ascii=False, indent=2))
    print('Code/database backup:', backup, flush=True)
    restarted = False
    try:
        # Install known dependencies before replacing a running application's entry point.
        # Dependencies are program code, read by the unprivileged service account.
        # Keep backups private, but do not install libraries under the backup's 077 umask.
        previous_umask = os.umask(0o022)
        try:
            run(str(ROOT / 'venv/bin/pip'), 'install', '--disable-pip-version-check', '--timeout', '30', '--retries', '1',
                '--index-url', 'https://pypi.org/simple', '-r', str(source / 'deployment/requirements.txt'))
        finally:
            os.umask(previous_umask)
        # Also repair library permissions left by an interrupted older installer.
        # This path contains Python packages only, never databases or upload credentials.
        for library in (ROOT / 'venv/lib').glob('python*/site-packages'):
            for item in [library, *library.rglob('*')]:
                if not item.is_symlink():
                    item.chmod((item.stat().st_mode & 0o777) | (0o555 if item.is_dir() else 0o444))
        run('runuser', '-u', 'pku-classrooms', '--', str(ROOT / 'venv/bin/python'), '-c',
            'from argon2 import PasswordHasher; from dateutil.rrule import rrule; import gunicorn')
        for name in ALLOWED:
            if not name.startswith('site/'):
                atomic_copy(source / name, ROOT / name)
        run(str(ROOT / 'venv/bin/python'), '-m', 'py_compile', str(ROOT / 'scripts/personal_api.py'), str(ROOT / 'scripts/personal_calendar.py'))
        run('runuser', '-u', 'pku-classrooms', '--', str(ROOT / 'venv/bin/python'), '-c',
            "import sys; sys.path.insert(0, '/opt/pku-classrooms/scripts'); import mobile_server")
        run('systemctl', 'restart', 'pku-classrooms.service')
        restarted = True
        for attempt in range(30):
            try:
                data, _ = get('/api/data')
                profile, headers = get('/api/auth/session')
                assert data['snapshot']['queries'] and profile['user'] is None
                assert '__Host-pku_session=' in headers['Set-Cookie'] and '; Secure' in headers['Set-Cookie']
                break
            except Exception:
                if attempt == 29:
                    raise
                time.sleep(.3)
        for name in ALLOWED:
            if name.startswith('site/') and name != 'site/dist/index.html':
                atomic_copy(source / name, ROOT / name)
        atomic_copy(source / 'site/dist/index.html', ROOT / 'site/dist/index.html')
        user = pwd.getpwnam('pku-classrooms')
        directory = Path('/var/backups/pku-classrooms-personal')
        directory.mkdir(exist_ok=True, mode=0o700)
        os.chown(directory, user.pw_uid, user.pw_gid)
        directory.chmod(0o700)
        for name in UNITS:
            atomic_copy(source / 'deployment' / name, Path('/etc/systemd/system') / name)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'start', 'pku-personal-backup.service')
        run('systemctl', 'enable', '--now', 'pku-personal-backup.timer')
        assert run('systemctl', 'is-active', 'pku-personal-backup.timer').strip() == 'active'
        assert run('systemctl', 'show', '--property=MainPID', 'pku-browser-collector', 'pku-browser-display') == collector_pid
        after = collector_state()
        assert after == before, 'Collector changed during deployment; investigate without restarting it'
        result = {'status': 'deployed', 'backup': str(backup), 'database': str(DATABASE), 'hashes': manifest['files'],
                  'collector_unchanged': True, 'restarted': ['pku-classrooms.service'],
                  'backup_timer': run('systemctl', 'list-timers', 'pku-personal-backup.timer', '--no-pager').strip()}
        (backup / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2))
        print(json.dumps({k: v for k, v in result.items() if k != 'hashes'}, ensure_ascii=False), flush=True)
    except Exception as error:
        # Preserve personal DB even on rollback; never erase accounts created during deployment.
        run('systemctl', 'disable', '--now', 'pku-personal-backup.timer') if Path('/etc/systemd/system/pku-personal-backup.timer').exists() else None
        for name, was_present in existing.items():
            if was_present:
                atomic_copy(backup / 'code' / name, ROOT / name)
            elif (ROOT / name).exists():
                (ROOT / name).unlink()
        for name in UNITS:
            target = Path('/etc/systemd/system') / name
            if (backup / name).exists():
                atomic_copy(backup / name, target)
            elif target.exists():
                target.unlink()
        run('systemctl', 'daemon-reload')
        if restarted:
            run('systemctl', 'restart', 'pku-classrooms.service')
        print(json.dumps({'status': 'rolled_back', 'backup': str(backup), 'error': type(error).__name__}), flush=True)
        raise


if __name__ == '__main__':
    main(sys.argv[1])
