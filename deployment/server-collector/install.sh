#!/bin/bash
# Add an isolated trial collector. Does not change nginx, public API, or existing data.
set -euo pipefail
if [[ $(id -u) != 0 || ! -f /etc/pku-classrooms/upload-token ]]; then
  echo '请在已部署课表网站的 Ubuntu 服务器，以 root 运行安装程序。'; exit 1
fi
source /etc/os-release
if [[ $ID != ubuntu || $VERSION_ID != 22.04 || $(uname -m) != x86_64 ]]; then
  echo '此试运行包仅用于 Ubuntu 22.04 x86_64；未安装。'; exit 1
fi
collector_src=$(cd -- "$(dirname -- "$0")" && pwd)
collector_root=/opt/pku-classrooms-collector
collector_state=/var/lib/pku-classrooms-collector
if [[ -e $collector_root || -e $collector_state ]]; then
  echo '检测到已有采集安装，未覆盖。请先运行 sudo pku-browser status 并保留结果。'; exit 1
fi
curl --fail --silent --show-error http://127.0.0.1:8792/api/collector/status >/dev/null
python3 - <<'PY'
import shutil
from pathlib import Path
mem = {line.split(':')[0]:int(line.split()[1]) for line in Path('/proc/meminfo').read_text().splitlines() if len(line.split())>=2 and line.split()[1].isdigit()}
if mem.get('MemAvailable',0)<650*1024 or shutil.disk_usage('/opt').free<3*1024**3:
    raise SystemExit('当前空闲内存不足 650 MiB 或磁盘不足 3 GiB；先检查资源，未安装。')
PY
if [[ -e /tmp/.X92-lock || -S /tmp/.X11-unix/X92 ]]; then
  echo '虚拟显示编号 92 已使用，未修改。'; exit 1
fi
if ss -lntH | awk '{print $4}' | grep -Eq ':(5907|6087)$'; then
  echo '远程画面端口已使用，未修改。'; exit 1
fi
for unit in pku-browser-display pku-browser-collector pku-browser-vnc pku-browser-view; do
  if systemctl cat "$unit.service" >/dev/null 2>&1; then echo "服务 $unit 已存在，未覆盖。"; exit 1; fi
done
if [[ -e /usr/local/bin/pku-browser ]]; then echo '管理命令已存在，未覆盖。'; exit 1; fi
echo '预检查通过，正在安装隔离的浏览器依赖。'
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l
apt-get update
apt-get install -y --no-install-recommends python3-venv xvfb xauth x11vnc novnc websockify
id pku-collector >/dev/null 2>&1 || useradd --system --home "$collector_state" --shell /usr/sbin/nologin pku-collector
install -d -m 755 "$collector_root"
install -d -m 700 -o pku-collector -g pku-collector "$collector_state"
install -m 644 "$collector_src/server_collector.py" "$collector_src/snapshot_store.py" "$collector_src/collector-core.js" "$collector_root/"
install -m 644 "$collector_src/reservation_collector.py" "$collector_src/reservation_store.py" "$collector_src/reservation_rooms.json" "$collector_root/"
python3 -m venv "$collector_root/venv"
"$collector_root/venv/bin/pip" install --upgrade pip
"$collector_root/venv/bin/pip" install 'playwright>=1.55,<2'
PLAYWRIGHT_BROWSERS_PATH="$collector_root/browsers" "$collector_root/venv/bin/python" -m playwright install --with-deps --no-shell chromium
"$collector_root/venv/bin/pip" freeze > "$collector_root/installed-requirements.txt"
python3 - <<'PY'
import os, pwd, secrets, subprocess
from pathlib import Path
root=Path('/var/lib/pku-classrooms-collector')
account=pwd.getpwnam('pku-collector')
auth=root/'Xauthority'
auth.touch(mode=0o600)
subprocess.run(['xauth','-f',str(auth),'source','-'],input=('add :92 . '+secrets.token_hex(16)+'\n').encode(),check=True,stdout=subprocess.DEVNULL)
password=secrets.token_urlsafe(8)[:8]
(root/'vnc-password').write_text(password+'\n')
subprocess.run(['x11vnc','-storepasswd',password,str(root/'vnc-auth')],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
for name in ['Xauthority','vnc-password','vnc-auth']:
    p=root/name
    p.chmod(0o600)
    os.chown(p,account.pw_uid,account.pw_gid)
PY
install -m 644 "$collector_src/"*.service /etc/systemd/system/
install -m 755 "$collector_src/pku-browser" /usr/local/bin/pku-browser
systemctl daemon-reload
systemctl start pku-browser-collector.service
for ((i=0;i<60;i++)); do
  if [[ -S /run/pku-classrooms-collector/control.sock ]]; then
    pku-browser status
    echo '试运行安装完成，尚未启用每日任务。请运行：sudo pku-browser run'
    exit 0
  fi
  sleep 2
done
echo '浏览器尚未就绪，请查看：systemctl status pku-browser-collector --no-pager'
echo '安装文件及原网站已保留；不要重复运行安装程序。'
exit 1
