"""Build a self-contained update for execution in the user's server terminal."""
import base64
import gzip
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = ['scripts/snapshot_store.py', 'scripts/mobile_server.py',
         'site/dist/app.mjs', 'site/dist/index.html', 'site/dist/engine.mjs',
         'site/dist/downloads/pku-classrooms.user.js']
INSTALLER = r'''
import base64, gzip, json, os, shutil, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

root = Path('/opt/pku-classrooms')
if os.geteuid() != 0 or not (root/'scripts/mobile_server.py').is_file():
    raise SystemExit('请在已登录的 Ubuntu 服务器终端，以 root 运行此补丁。')
files = json.loads(gzip.decompress(base64.b64decode(PAYLOAD)))
allowed = {'scripts/snapshot_store.py', 'scripts/mobile_server.py', 'site/dist/app.mjs',
           'site/dist/index.html', 'site/dist/engine.mjs', 'site/dist/downloads/pku-classrooms.user.js'}
if set(files) != allowed:
    raise SystemExit('更新文件清单不匹配，未修改。')
for name, content in files.items():
    if name.endswith('.py'):
        compile(content, name, 'exec')
    if not (root/name).is_file() or (root/name).is_symlink():
        raise SystemExit('目标文件不存在或为链接，未修改：' + name)
backup_root = Path('/var/backups')
backup_root.mkdir(exist_ok=True)
backup = Path(tempfile.mkdtemp(prefix='pku-daily-sync-', dir=backup_root))
for name in files:
    target = backup/name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(root/name, target)

def replace(name, content):
    target = root/name
    stat = target.stat()
    fd, temporary = tempfile.mkstemp(prefix='.daily-sync-', dir=target.parent)
    try:
        with os.fdopen(fd, 'w') as stream:
            stream.write(content)
        os.chmod(temporary, stat.st_mode & 0o777)
        os.chown(temporary, stat.st_uid, stat.st_gid)
        os.replace(temporary, target)
    finally:
        Path(temporary).unlink(missing_ok=True)

try:
    for name, content in files.items():
        replace(name, content)
    subprocess.run(['systemctl', 'restart', 'pku-classrooms.service'], check=True)
    verified = False
    for attempt in range(20):
        try:
            with urllib.request.urlopen('http://127.0.0.1:8792/api/collector/status', timeout=3) as response:
                status = json.load(response)
            if 2 in status.get('schema_versions', []):
                verified = True
                break
        except Exception:
            pass
        time.sleep(0.5)
    if not verified:
        raise RuntimeError('新版接口未通过健康检查')
except BaseException:
    for name in files:
        replace(name, (backup/name).read_text())
    subprocess.run(['systemctl', 'restart', 'pku-classrooms.service'], check=False)
    print('更新未完成，已恢复原文件。备份：', backup)
    raise
print('按天更新补丁已启用，接口校验通过。')
print('备份：', backup)
print('接下来重新加载 Chrome 扩展至 1.3.0，并点一次“立即同步”。')
print('服务器收到新课表后，其他设备刷新页面即可查看。')
'''


def build():
    payload = base64.b64encode(gzip.compress(json.dumps(
        {name: (ROOT/name).read_text() for name in FILES}, ensure_ascii=False
    ).encode(), mtime=0)).decode()
    return "#!/bin/bash\nset -e\npython3 - <<'PKU_DAILY_SYNC'\nPAYLOAD = '" + payload + "'\n" + INSTALLER + "\nPKU_DAILY_SYNC\n"


if __name__ == '__main__':
    path = ROOT/'.runtime/releases/pku-daily-sync-update.sh'
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(build())
    print(path)
