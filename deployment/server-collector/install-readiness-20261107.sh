#!/usr/bin/env bash
set -euo pipefail
# Run from the explicit five-file package directory, as root on the existing ECS.
[[ $(id -u) -eq 0 ]]
observer_source=$(cd -- "$(dirname -- "$0")" && pwd)
observer_code=/opt/pku-classrooms-collector/readiness-20261107
observer_state=/var/lib/pku-classrooms-collector/readiness-20261107
[[ -x /opt/pku-classrooms-collector/venv/bin/python ]]
[[ ! -e "$observer_code" && ! -e "$observer_state" ]]
[[ ! -e /etc/systemd/system/pku-data-readiness-20261107.service ]]
[[ ! -e /etc/systemd/system/pku-data-readiness-20261107.timer ]]
systemctl is-active --quiet pku-browser-collector.service
getent passwd pku-collector >/dev/null
install -d -o root -g root -m 0755 "$observer_code"
install -d -o pku-collector -g pku-collector -m 0700 "$observer_state"
install -o root -g root -m 0644 "$observer_source/readiness_observer.py" "$observer_source/snapshot_store.py" "$observer_code/"
install -o root -g root -m 0644 "$observer_source/pku-data-readiness-20261107.service" "$observer_source/pku-data-readiness-20261107.timer" /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/pku-data-readiness-20261107.service /etc/systemd/system/pku-data-readiness-20261107.timer
systemctl daemon-reload
# A separate transient unit proves the same browser and sandbox can read two requests.
# This never starts the dated observation or changes formal collection settings.
systemd-run --unit=pku-data-readiness-smoke-20261107 --wait --pipe --collect \
  -p User=pku-collector -p Group=pku-collector -p NoNewPrivileges=true \
  -p ProtectSystem=strict -p ProtectHome=true -p PrivateTmp=true \
  -p "ReadWritePaths=$observer_state" -p MemoryMax=576M -p OOMScoreAdjust=500 \
  -p CPUWeight=10 -p Nice=10 -p UMask=0077 -p RuntimeMaxSec=90 \
  --setenv="HOME=$observer_state" \
  --setenv=PLAYWRIGHT_BROWSERS_PATH=/opt/pku-classrooms-collector/browsers \
  --setenv=PYTHONDONTWRITEBYTECODE=1 \
  /opt/pku-classrooms-collector/venv/bin/python "$observer_code/readiness_observer.py" \
  --target-date 2026-11-07 --state-dir "$observer_state/smoke" --smoke
systemctl enable --now pku-data-readiness-20261107.timer
systemctl show pku-data-readiness-20261107.timer --property=ActiveState,NextElapseUSecRealtime
