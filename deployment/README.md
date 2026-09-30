# Ubuntu 22.04 / 阿里云 ECS 部署

目标服务器：`39.96.206.228`。此目录提供部署文件，尚未在该服务器安装或验证；端口与现有 nginx 配置需要由部署者确认。

## 当前能用什么

- 网页已支持手机布局、教学楼和楼层筛选、当前/区间查询。
- `scripts/mobile_server.py` 提供公开查询接口和带独立密钥的完整课表上传接口，已通过本地测试。
- `extension/` 是 Mac Chrome 采集扩展：本地服务仍使用 `127.0.0.1:8791`；在扩展“服务器同步设置”中开启并配置后，每次采集成功会自动上传 ECS。
- 安卓使用 Firefox + Tampermonkey 运行专用采集脚本。安装包已放在网页的 `/downloads/pku-classrooms.user.js`，操作见 [手机同步说明](../mobile/README.md)。代码已通过本地测试，尚待安卓真机和实际服务器首次联调。
- 仓库的 `data/0000-bootstrap/snapshot.json` 是初始课表，采集时间保存在文件内。它只覆盖当次的今天、明天、后天，不会自行变成新课表。

服务器不需要北大门户密码或 Cookie。服务器只接收经过校验的课表 JSON；上传密钥单独在服务器创建，不在 Git 中。

## 1. 安装文件与运行环境

先以具备仓库读取权限的账号克隆私人仓库：

```sh
git clone https://github.com/Lynn07160419/pku-free-classrooms.git
cd pku-free-classrooms
sudo apt-get update
sudo apt-get install -y python3-venv rsync nginx
id pku-classrooms >/dev/null 2>&1 || sudo useradd --system --home /var/lib/pku-classrooms --shell /usr/sbin/nologin pku-classrooms
sudo install -d -m 755 /opt/pku-classrooms
sudo rsync -a --exclude='.git' --exclude='.runtime' --exclude='extension/local-config.mjs' --exclude='venv' ./ /opt/pku-classrooms/
sudo python3 -m venv /opt/pku-classrooms/venv
sudo /opt/pku-classrooms/venv/bin/pip install -r /opt/pku-classrooms/deployment/requirements.txt
sudo install -d -o pku-classrooms -g pku-classrooms -m 750 /var/lib/pku-classrooms/data
sudo cp -r data/0000-bootstrap /var/lib/pku-classrooms/data/
sudo chown -R pku-classrooms:pku-classrooms /var/lib/pku-classrooms
sudo install -d -o root -g pku-classrooms -m 750 /etc/pku-classrooms
```

创建上传密钥；已有文件时不覆盖：

```sh
sudo python3 - <<'PY'
import os, pwd, secrets
path='/etc/pku-classrooms/upload-token'
if not os.path.exists(path):
    fd=os.open(path, os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600)
    with os.fdopen(fd,'w') as f: f.write(secrets.token_urlsafe(32)+'\n')
    account=pwd.getpwnam('pku-classrooms')
    os.chown(path,account.pw_uid,account.pw_gid)
print('Upload token file is ready.')
PY
sudo cp deployment/pku-classrooms.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pku-classrooms
curl --fail http://127.0.0.1:8792/api/collector/status
```

服务绑定服务器本机 `8792` 端口，仅由 nginx 代理访问。Gunicorn 保持 **1 个进程、4 个线程**，上传互斥锁在该进程内生效。

## 2. 配置 IP HTTPS

无需购买域名。Let's Encrypt 已支持公网 IP 证书，使用短期证书并自动续期：
https://letsencrypt.org/2026/03/11/shorter-certs-certbot.html

先检查现有站点：

```sh
sudo ss -lntp
sudo nginx -T
```

选择一个未占用的 HTTPS 端口，例如 `9443`；这是示例，不代表已经检查该端口。阿里云安全组和系统防火墙需允许实际选择的端口。HTTP-01 证书验证还需要公网 `80` 端口。

不要覆盖已有站点配置。在**目前负责该 IP 的 80 端口站点**中加入：

```nginx
location ^~ /.well-known/acme-challenge/ {
    root /var/www/letsencrypt;
    default_type text/plain;
}
```

执行 `sudo nginx -t` 成功后再 `sudo systemctl reload nginx`。

用独立环境安装支持 IP 证书的 Certbot：

```sh
sudo mkdir -p /var/www/letsencrypt
sudo python3 -m venv /opt/pku-certbot
sudo /opt/pku-certbot/bin/pip install 'certbot>=5.4,<6'
sudo /opt/pku-certbot/bin/certbot certonly --webroot --webroot-path /var/www/letsencrypt --preferred-profile shortlived --ip-address 39.96.206.228
```

按 Certbot 提示完成证书申请。将 `nginx-site.conf.template` 中的 `LISTEN_PORT` 替换成选定的端口，保存到新的 `/etc/nginx/sites-available/pku-classrooms`，再建立 `sites-enabled` 链接。已有同名配置时先检查内容。执行 `nginx -t` 成功后再 reload。

设置每天多次检查续期（证书约六天有效）：

```sh
sudo cp deployment/pku-cert-renew.service deployment/pku-cert-renew.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pku-cert-renew.timer
sudo /opt/pku-certbot/bin/certbot renew --cert-name 39.96.206.228 --dry-run
```

手机访问 `https://39.96.206.228:实际端口/`。可信 HTTPS 也用于“离我最近”的浏览器定位。

## 3. 配置自动上传和手机更新

服务器部署完成后，按照 [手机与 Mac 同步说明](../mobile/README.md) 配置客户端。Mac 可自动上传，安卓可手动采集。两端使用相同接口：

```text
POST /api/mobile/upload
Authorization: Bearer <服务器上传密钥>
Content-Type: application/json
请求正文：完整的 snapshot.json（不是外包一层的对象）
```

限制：最多 2 MiB；10 栋楼 × 3 天 × 完整节次；北京时间日期与服务器当天一致；采集时间距服务器现在不超过10分钟；旧快照不能覆盖新快照。失败时保留原课表。服务器应保持系统时间同步。

如果需要手工验证上传接口，可以将 Mac 刚采集的完整快照，通过现有 SSH 连接传到服务器，再在服务器终端调用上传接口。下例不会把密钥作为命令参数或打印出来；把最后一个参数替换成已传入的快照路径：

```sh
sudo /opt/pku-classrooms/venv/bin/python - /tmp/snapshot.json <<'PY'
import json, pathlib, sys, urllib.request
key=pathlib.Path('/etc/pku-classrooms/upload-token').read_text().strip()
request=urllib.request.Request('http://127.0.0.1:8792/api/mobile/upload',
    data=pathlib.Path(sys.argv[1]).read_bytes(),
    headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'})
with urllib.request.urlopen(request) as response: print(json.load(response))
PY
```

不要将服务器上传密钥放入网页 JavaScript、仓库或公开下载的扩展安装包。手机脚本和 Mac 扩展在首次设置时单独保存这个密钥。网页读取无需该密钥，网页的“更新课表”在服务器模式下提示从手机门户页面发起同步。

## 4. 检查与维护

```sh
sudo systemctl status pku-classrooms
sudo journalctl -u pku-classrooms -n 80 --no-pager
sudo systemctl list-timers pku-cert-renew.timer
curl --fail http://127.0.0.1:8792/api/data
```

服务器运行数据位于 `/var/lib/pku-classrooms/data`，上传密钥位于 `/etc/pku-classrooms/upload-token`。更新代码时保留两者，安装依赖后重启 `pku-classrooms` 服务；不需要重新生成密钥。
