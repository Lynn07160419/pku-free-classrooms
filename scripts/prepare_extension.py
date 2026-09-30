"""Generate the local-only collector bridge configuration, without school credentials."""
import json
from pathlib import Path
import secrets

root = Path(__file__).resolve().parents[1]
runtime = root / '.runtime'
runtime.mkdir(exist_ok=True)
token_path = runtime / 'collector-token'
if not token_path.exists():
    token_path.write_text(secrets.token_urlsafe(32))
    token_path.chmod(0o600)
token = token_path.read_text().strip()
path = root / 'extension/local-config.mjs'
path.write_text('export const config = ' + json.dumps({'token': token}) + ';\n')
path.chmod(0o600)
print('采集扩展已准备：' + str(path.parent))
