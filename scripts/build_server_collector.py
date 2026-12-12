"""Package only the isolated server collector, never local sessions or credentials."""
import hashlib
import io
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = {
    'server_collector.py': 'scripts/server_collector.py',
    'reservation_collector.py': 'scripts/reservation_collector.py',
    'reservation_store.py': 'scripts/reservation_store.py',
    'reservation_rooms.json': 'config/reservation_rooms.json',
    'snapshot_store.py': 'scripts/snapshot_store.py',
    'collector-core.js': 'extension/collector-core.js',
    **{name: 'deployment/server-collector/'+name for name in (
        'README.md', 'install.sh', 'pku-browser', 'pku-browser-display.service',
        'pku-browser-collector.service', 'pku-browser-vnc.service', 'pku-browser-view.service')},
}


def build(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(path, 'w:gz') as archive:
        for name, source in FILES.items():
            body = (ROOT/source).read_bytes()
            if name.endswith('.py'):
                compile(body, name, 'exec')
            info = tarfile.TarInfo('pku-server-collector/'+name)
            info.size = len(body)
            info.mode = 0o755 if name in ('install.sh', 'pku-browser') else 0o644
            archive.addfile(info, io.BytesIO(body))
    return hashlib.sha256(path.read_bytes()).hexdigest()


if __name__ == '__main__':
    path = ROOT/'.runtime/releases/pku-server-collector.tar.gz'
    digest = build(path)
    print(path)
    print('SHA256:', digest)
