# Ubuntu 22.04 / 阿里云 ECS 部署

已部署[服务器浏览器采集](server-collector/README.md)：北京时间每天零点启动一批，保留成功项并在本批内重试失败项，取齐三天共 30 组数据后统一发布；取不齐保留原课表，不另设当天补抓时段。2026-11-04 已完成真实采集、上传及公网电脑/手机布局验收，11 月 5 日根据凌晨缺失记录调整为上述策略。原手机与 Chrome 同步继续可用；新策略的自然零点执行及长期会话有效期仍需后续观察。

目标服务器：`39.96.206.228`。2026-09-30 已由用户在服务器运行安装脚本并放行安全组 TCP 443；网站现已部署至 https://39.96.206.228/ 。手机访问、公网证书校验、课表接口及原有 80/8080/8081 网站检查通过。用户提供的终端结果确认模拟续期成功、定时任务启用。详细证据见 [部署验收记录](verification-2026-09-30.md)。

## 本次服务器的自动安装入口

已根据服务器终端输出确认：Ubuntu 22.04；`info-hub` 在 80 端口代理 3000；`vocabulary` 在 8080 代理 3100；`group-chronicle` 在 8081 代理 8765；当时 443 和 8792 空闲。脚本会再次检查端口，并拒绝覆盖不同的现有 HTTPS 配置或应用服务。

在服务器上的可信项目目录运行：

```sh
sudo bash deployment/install-https.sh
```

也可使用本地生成的部署包，不需要在服务器登录私人 GitHub。先在 **Mac 终端**传输包（SSH 密码只在终端输入）：

```sh
scp pku-classrooms-https.tar.gz root@39.96.206.228:/root/pku-classrooms-https.tar.gz
```

然后在 **服务器终端**解压到新目录并安装：

```sh
pku_release_dir=$(mktemp -d /root/pku-classrooms-release.XXXXXXXX)
tar -xzf /root/pku-classrooms-https.tar.gz -C "$pku_release_dir"
bash "$pku_release_dir/pku-classrooms/deployment/install-https.sh"
```

脚本会把实际 `info-hub` 文件备份到 `/var/backups/pku-https.*`，只插入 `/.well-known/acme-challenge/` 路径；检查本地及公网 IP 的验证文件；安装 `/opt/pku-classrooms` 和后端服务；首次由 Certbot 提示确认账户/条款；新增 `/etc/nginx/conf.d/pku-classrooms-https.conf`，监听 443；开启每天两次的续期检查；测试原有站点状态码及模拟续期。证书验证由 CA 从公网完成。Nginx 语法或 reload 失败时，恢复本次对应的站点配置。其他阶段失败会停止并保留已经完成的步骤、日志和备份，可修复原因后重跑；不是整个系统的事务回滚。

已有课表和上传密钥保留。首次部署导入的初始课表不是最新数据。脚本不会修改其他项目文件，不会启用 UFW；若 UFW 已启用，仅添加 TCP 80/443 允许规则。**阿里云安全组仍需由控制台允许 TCP 80/443**，脚本不能代替云侧配置。

最后用手机移动网络访问 `https://39.96.206.228/` 验证公网 HTTPS，并确认原有 80/8080/8081 网站能打开。脚本的“服务器内部验收通过”不等于手机或外网验证已经通过。续期故障使用 `journalctl -u pku-cert-renew.service` 查看，目前没有主动推送提醒。

Nginx 模板为 `.mjs` 单独配置 `application/javascript`，防止 Ubuntu 默认 MIME 表缺少该扩展而导致页面一直加载。安装脚本检查所有前端模块的响应类型。公网验收还应运行 `NODE_PATH=<Playwright安装目录> node tests/deployed-browser.cjs`，验证桌面/手机页面实际加载、日期、楼宇与楼层筛选；仅首页和接口返回 200 不足以确认页面可用。

本地配置修改单元测试：

```sh
python3 -m unittest discover -s deployment -p 'test_*.py' -v
bash -n deployment/install-https.sh
```

以下保留手动部署步骤供排错使用。新的自动安装入口固定使用标准 HTTPS 443 端口；手动部署的 9443 仅为可选示例，不要同时安装两套相同站点。

## 当前能用什么

- 网页已支持手机布局、教学楼和楼层筛选、当前/区间查询。
- `scripts/mobile_server.py` 提供公开查询接口和带独立密钥的完整课表上传接口，已通过本地测试。
- `extension/` 是 Mac Chrome 采集扩展：本地服务仍使用 `127.0.0.1:8791`；在扩展“服务器同步设置”中开启并配置后，每次采集成功会自动上传 ECS。
- 手机已通过华为 Pura 70 Pro+ / HarmonyOS 4.2 / Via 完整采集与上传验证。安装包位于 `/downloads/pku-classrooms.user.js`，操作见 [手机同步说明](../mobile/README.md)。Firefox + Tampermonkey 是备用安装路线，尚未单独做手机真机验证。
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
sudo /opt/pku-certbot/bin/certbot certonly --webroot --webroot-path /var/www/letsencrypt --preferred-profile shortlived --ip-address 39.96.206.228 --cert-name 39.96.206.228
```

按 Certbot 提示完成证书申请。将 `nginx-site.conf.template` 中的 `LISTEN_PORT` 替换成选定的端口，保存到新的 `/etc/nginx/sites-available/pku-classrooms`，再建立 `sites-enabled` 链接。已有同名配置时先检查内容。执行 `nginx -t` 成功后再 reload。

设置每天多次检查续期（证书约六天有效）：

```sh
sudo cp deployment/pku-cert-renew.service deployment/pku-cert-renew.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pku-cert-renew.timer
sudo /opt/pku-certbot/bin/certbot renew --cert-name 39.96.206.228 --dry-run --run-deploy-hooks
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

限制：最多 2 MiB；旧版快照要求 3 天全部齐全；`schema_version: 2` 可包含 1–3 个完整日期，每个日期仍须覆盖全部 10 栋楼及完整节次；北京时间日期与服务器当天一致；采集时间距服务器现在不超过10分钟；旧快照不能覆盖新快照。失败时保留原课表。服务器应保持系统时间同步。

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

不要将服务器上传密钥放入网页 JavaScript、仓库或公开下载的扩展安装包。手机脚本和 Mac 扩展在首次设置时单独保存这个密钥。网页读取无需该密钥；正式站“刷新数据”只请求最新已发布课表，不显示手机或 Chrome 的维护操作，也不触发后台采集。维护者可继续用已配置的脚本、扩展或服务器的 `sudo pku-browser run` 手动采集。

## 4. 检查与维护

```sh
sudo systemctl status pku-classrooms
sudo journalctl -u pku-classrooms -n 80 --no-pager
sudo systemctl list-timers pku-cert-renew.timer
curl --fail http://127.0.0.1:8792/api/data
```

服务器运行数据位于 `/var/lib/pku-classrooms/data`，上传密钥位于 `/etc/pku-classrooms/upload-token`。更新代码时保留两者，安装依赖后重启 `pku-classrooms` 服务；不需要重新生成密钥。
