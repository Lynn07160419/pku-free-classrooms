#!/usr/bin/env bash
# Run on the authorized Ubuntu ECS, from a trusted checkout or release package.
set -Eeuo pipefail
umask 022
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
SOURCE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
APP=/opt/pku-classrooms
IP=39.96.206.228
HUB=/etc/nginx/sites-enabled/info-hub
SITE=/etc/nginx/conf.d/pku-classrooms-https.conf
BACKUP=
PROBE=

fail() { printf '\n部署停止：%s\n' "$*" >&2; exit 1; }
cleanup() { if [[ -n "$PROBE" ]]; then rm -f -- "$PROBE"; fi; }
trap cleanup EXIT
trap 'printf "\n步骤失败（第 %s 行）。备份目录：%s\n请保留输出；不要删除证书或课表数据。\n" "$LINENO" "${BACKUP:-尚未修改配置}" >&2' ERR
[[ ${EUID} -eq 0 ]] || fail '请使用 sudo bash deployment/install-https.sh。'
[[ $(uname -s) == Linux ]] || fail '此脚本只能在 Ubuntu 服务器运行，不能在 Mac 运行。'
source /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 22.04 ]] || fail '此安装脚本仅针对已确认的 Ubuntu 22.04。'
for command in python3 nginx systemctl ss curl; do command -v "$command" >/dev/null || fail "缺少命令：$command"; done
[[ -f "$HUB" ]] || fail "未找到已确认的配置 $HUB。"
[[ -f "$SOURCE/site/dist/index.html" && -f "$SOURCE/data/0000-bootstrap/snapshot.json" ]] || fail '部署包不完整。'
[[ ! -L "$APP" && ! -L "$SITE" ]] || fail '应用目录或 HTTPS 配置是符号链接，请先核对实际位置。'
for path in /var/lib/pku-classrooms /var/lib/pku-classrooms/data /etc/pku-classrooms; do
    [[ ! -L "$path" ]] || fail "$path 是符号链接，请先核对实际位置。"
done
nginx -t
python3 "$SOURCE/deployment/configure_https.py" "$HUB"

# Refuse to take over a different service or a non-owned HTTPS site.
if [[ -e "$SITE" ]] && ! cmp -s "$SITE" <(sed 's/LISTEN_PORT/443/g' "$SOURCE/deployment/nginx-site.conf.template"); then
    fail "$SITE 已存在且内容不同；先人工核对。"
fi
if [[ -n $(ss -H -lnt 'sport = :443') && ! -f "$SITE" ]]; then fail '443 已被占用，未改动任何配置。'; fi
UNIT=$(systemctl show pku-classrooms.service -p FragmentPath --value 2>/dev/null || true)
if [[ -n "$UNIT" ]] && ! cmp -s "$UNIT" "$SOURCE/deployment/pku-classrooms.service"; then fail '发现不同的 pku-classrooms 服务，请先核对。'; fi
if [[ -n $(ss -H -lnt 'sport = :8792') ]] && ! systemctl is-active --quiet pku-classrooms; then fail '8792 已被其他程序占用。'; fi

BACKUP=$(mktemp -d /var/backups/pku-https.XXXXXXXX)
chmod 700 "$BACKUP"
nginx -T >"$BACKUP/nginx-before.txt" 2>&1
printf '配置备份：%s\n' "$BACKUP"
status_code() { curl --noproxy '*' -sS --max-time 20 -o /dev/null -w '%{http_code}' -H "Host: $IP" "$1"; }
URLS=('http://127.0.0.1/' 'http://127.0.0.1/welcome.html' 'http://127.0.0.1:8080/' 'http://127.0.0.1:8081/')
BEFORE=()
for url in "${URLS[@]}"; do BEFORE+=("$(status_code "$url")"); done
printf '%s\n' "${BEFORE[@]}" >"$BACKUP/http-status-before.txt"

printf '\n[1/5] 配置证书验证入口\n'
install -d -m 755 /var/www/letsencrypt/.well-known/acme-challenge
python3 "$SOURCE/deployment/configure_https.py" "$HUB" --backup-dir "$BACKUP"
if ! nginx -t; then
    cp -p "$BACKUP/info-hub.original" "$(cat "$BACKUP/info-hub.path")"
    fail '配置检查失败，info-hub 已恢复，未重新加载。'
fi
if ! systemctl reload nginx; then
    cp -p "$BACKUP/info-hub.original" "$(cat "$BACKUP/info-hub.path")"
    nginx -t && systemctl reload nginx
    fail 'Nginx 重新加载失败，info-hub 已恢复。'
fi
NONCE=$(python3 -c 'import secrets; print(secrets.token_hex(16))')
PROBE=/var/www/letsencrypt/.well-known/acme-challenge/pku-check-$NONCE
printf '%s' "$NONCE" >"$PROBE"
for host in 127.0.0.1 "$IP"; do
    # nginx reload is asynchronous; old workers may briefly answer with the old routes.
    BODY=$(curl --noproxy '*' -fsS --retry 5 --retry-all-errors --retry-delay 1 --retry-max-time 20 --max-time 8 -H "Host: $IP" "http://$host/.well-known/acme-challenge/pku-check-$NONCE")
    [[ "$BODY" == "$NONCE" ]] || fail 'HTTP 验证路径不正确；检查阿里云安全组的 TCP 80 和 Nginx。'
done

printf '\n[2/5] 安装应用与 Certbot\n'
apt-get update
apt-get install -y python3-venv rsync
id pku-classrooms >/dev/null 2>&1 || useradd --system --home /var/lib/pku-classrooms --shell /usr/sbin/nologin pku-classrooms
install -d -m 755 "$APP"
if [[ "$SOURCE" != "$APP" ]]; then
    for dir in scripts config site deployment; do
        install -d -m 755 "$APP/$dir"
        rsync -a --chmod=D755,F644 --exclude='__pycache__' "$SOURCE/$dir/" "$APP/$dir/"
    done
    install -d -m 755 "$APP/data/0000-bootstrap"
    install -m 644 "$SOURCE/data/0000-bootstrap/snapshot.json" "$APP/data/0000-bootstrap/snapshot.json"
fi
python3 -m venv "$APP/venv"
"$APP/venv/bin/pip" install -r "$APP/deployment/requirements.txt"
python3 -m venv /opt/pku-certbot
/opt/pku-certbot/bin/pip install 'certbot>=5.4,<6'
install -d -o pku-classrooms -g pku-classrooms -m 750 /var/lib/pku-classrooms /var/lib/pku-classrooms/data
install -d -o root -g pku-classrooms -m 750 /etc/pku-classrooms
python3 - "$SOURCE" <<'PY'
import os, pathlib, pwd, secrets, shutil, sys
account = pwd.getpwnam('pku-classrooms')
token = pathlib.Path('/etc/pku-classrooms/upload-token')
if token.is_symlink():
    raise SystemExit('上传密钥文件不能为符号链接。')
if not token.exists():
    fd = os.open(token, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as stream:
        stream.write(secrets.token_urlsafe(32) + '\n')
if len(token.read_text().strip()) < 32:
    raise SystemExit('现有同步密钥格式无效，未覆盖。')
os.chown(token, account.pw_uid, account.pw_gid)
os.chmod(token, 0o600)
data = pathlib.Path('/var/lib/pku-classrooms/data')
if not any(data.glob('*/snapshot.json')):
    shutil.copytree(pathlib.Path(sys.argv[1]) / 'data/0000-bootstrap', data / '0000-bootstrap', dirs_exist_ok=True)
for folder, dirs, files in os.walk(data):
    os.chown(folder, account.pw_uid, account.pw_gid)
    for filename in files:
        path = pathlib.Path(folder) / filename
        if path.is_symlink():
            raise SystemExit('数据目录包含符号链接，请检查。')
        os.chown(path, account.pw_uid, account.pw_gid)
PY
install -m 644 "$APP/deployment/pku-classrooms.service" /etc/systemd/system/pku-classrooms.service
systemctl daemon-reload
systemctl enable pku-classrooms
systemctl restart pku-classrooms
curl --noproxy '*' -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:8792/api/data -o /dev/null

printf '\n[3/5] 申请免费 IP 证书\n'
# Certbot asks for the initial account/terms choices when needed. No passwords are collected.
/opt/pku-certbot/bin/certbot certonly --webroot --webroot-path /var/www/letsencrypt \
    --preferred-profile shortlived --ip-address "$IP" --cert-name "$IP"

printf '\n[4/5] 启用 HTTPS 与自动续期\n'
SITE_EXISTED=false
if [[ -f "$SITE" ]]; then SITE_EXISTED=true; cp -p "$SITE" "$BACKUP/https.original"; fi
sed 's/LISTEN_PORT/443/g' "$APP/deployment/nginx-site.conf.template" >"$SITE"
restore_site() {
    if "$SITE_EXISTED"; then cp -p "$BACKUP/https.original" "$SITE"; else rm -f "$SITE"; fi
}
if ! nginx -t; then restore_site; fail 'HTTPS 配置检查失败，已撤回本次 HTTPS 配置。'; fi
if ! systemctl reload nginx; then
    restore_site
    nginx -t && systemctl reload nginx
    fail 'HTTPS 重新加载失败，已撤回本次 HTTPS 配置。'
fi
install -m 644 "$APP/deployment/pku-cert-renew.service" /etc/systemd/system/pku-cert-renew.service
install -m 644 "$APP/deployment/pku-cert-renew.timer" /etc/systemd/system/pku-cert-renew.timer
systemctl daemon-reload
systemctl enable --now pku-cert-renew.timer
# Do not enable a firewall or change any existing project/SSH rules.
if command -v ufw >/dev/null && LC_ALL=C ufw status | grep -q '^Status: active'; then
    ufw allow 80/tcp
    ufw allow 443/tcp
fi

printf '\n[5/5] 检查网站和模拟续期\n'
curl --noproxy '*' --resolve "$IP:443:127.0.0.1" -fsS --retry 5 --retry-all-errors --retry-delay 1 --retry-max-time 20 --max-time 8 "https://$IP/" -o /dev/null
curl --noproxy '*' --resolve "$IP:443:127.0.0.1" -fsS --retry 5 --retry-all-errors --retry-delay 1 --retry-max-time 20 --max-time 8 "https://$IP/api/data" -o /dev/null
for module in "$APP/site/dist/"*.mjs; do
    MIME=$(curl --noproxy '*' --resolve "$IP:443:127.0.0.1" -fsS --max-time 8 -o /dev/null -w '%{content_type}' "https://$IP/${module##*/}")
    case "$MIME" in
        application/javascript*|text/javascript*) ;;
        *) fail "前端模块 ${module##*/} 类型错误：$MIME；浏览器将拒绝执行。" ;;
    esac
done
for index in "${!URLS[@]}"; do
    AFTER=$(status_code "${URLS[$index]}")
    [[ "$AFTER" == "${BEFORE[$index]}" ]] || fail "原站点状态码发生变化：${URLS[$index]}，之前 ${BEFORE[$index]}，现在 $AFTER。"
    printf '原站点保持原状态：%s → %s\n' "${URLS[$index]}" "$AFTER"
done
/opt/pku-certbot/bin/certbot renew --cert-name "$IP" --dry-run --run-deploy-hooks
systemctl is-active --quiet pku-cert-renew.timer
systemctl is-enabled --quiet pku-cert-renew.timer
systemctl list-timers pku-cert-renew.timer --no-pager
printf '\n服务器内部验收通过：https://%s/\n' "$IP"
printf '还需从手机或另一台电脑验证公网访问；若不通，请检查阿里云安全组 TCP 443。\n'
printf '初始课表可能已过期；HTTPS 部署不会自动抓取北大门户。\n'
printf '备份：%s\n续期失败日志：journalctl -u pku-cert-renew.service\n' "$BACKUP"
printf '当前没有主动推送提醒。同步密钥留在服务器，未打印。\n'
