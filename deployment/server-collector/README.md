# 服务器浏览器试运行

2026-11-04 已在 ECS 完成首次真实采集与上传，公网电脑、手机布局检查通过；已启用北京时间每日零点任务及开机恢复。此次浏览器会话未要求人工登录。首次自然零点运行及长期登录有效期仍需观察。
独立安装在 `/opt/pku-classrooms-collector`。安装不覆盖现有 Nginx、课表 API、历史课表或其他网站；采集成功后通过原上传接口发布新课表。
浏览器进程组内存软限制 512 MiB、硬限制 640 MiB。使用固定的私有浏览器 profile，禁止同时启动另一个实例占用同一目录。

## 1. 上传和安装

本项目目录运行 `python3 scripts/build_server_collector.py` 生成白名单安装包。
包中只有采集程序、共享校验逻辑和服务配置，没有浏览器登录状态或上传密钥。

在 **Mac 终端**运行：

```bash
scp "/Users/lynn/Desktop/我想吃可乐鸡翅/空闲教室查询/.runtime/releases/pku-server-collector.tar.gz" root@39.96.206.228:/root/
ssh root@39.96.206.228
```

本 Mac 已有可用的部署密钥，可在上述 `scp` / `ssh` 命令中增加 `-i /Users/lynn/.ssh/ecs_deploy_39_96_206_228 -o IdentitiesOnly=yes`；不读取或复制私钥内容。已安装的服务器无需重跑安装命令，直接使用后面的管理命令。

登录后在 **服务器终端**运行：

```bash
pku_trial_dir=$(mktemp -d /root/pku-collector-trial.XXXXXXXX) &&
tar -xzf /root/pku-server-collector.tar.gz -C "$pku_trial_dir" &&
bash "$pku_trial_dir/pku-server-collector/install.sh"
```

安装脚本检查 Ubuntu 22.04、x86_64、现有上传接口、磁盘/可用内存、端口及显示编号冲突。
创建专用账号和独立 Python 环境，安装 Playwright Chromium、Xvfb、x11vnc、noVNC；需从软件源和浏览器下载源联网下载。
已有安装或中途失败留下的安装目录不会覆盖。若失败，保留输出供排查，不删除 profile 或重新生成上传密钥。

## 2. 首次真实采集

```bash
sudo pku-browser run
```

程序先正常打开门户并读取今天、明天、后天。没有登录要求时，不额外要求人工登录。
输出 `ready` / `partial` 表示已采集并经本机接口处理；同时检查 `upload_skipped` 为 false，
公网网站的 `fetched_at` 与输出一致，并确认日期和教室列表。`partial` 只发布完整的日期。

如果输出 `access`，运行：

```bash
sudo pku-browser login
```

该命令暂停采集并启动仅本机监听的临时远程画面。它打印 Mac 的 SSH 隧道命令：

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:6087:127.0.0.1:6087 root@39.96.206.228
```

保持此 Mac 终端打开，在 Mac 浏览器打开 `http://127.0.0.1:6087/vnc.html`，点击 Connect，
输入服务器终端显示的远程画面密码，再在画面中的官方门户亲自登录。
不要把门户密码、Cookie、远程画面密码发到聊天里。

完成后回到另一个 **服务器终端**运行：

```bash
sudo pku-browser finish-login
```

它关闭远程入口、结束人工模式并立即试采集。远程入口也会在开启 30 分钟后自动关闭，
但仅超时关闭入口不会结束人工模式；仍需执行 finish-login。相同的操作适用于日后重新登录。
若 `login` 提示门户打不开，先通过服务日志和正常网络检查定位原因，不反复重试账号。

## 3. 启用每日采集

确认一次真实上传和公网查询成功后：

```bash
sudo pku-browser enable-daily
sudo pku-browser status
```

首次采集当日成功且数据齐全时，下一次为次日北京时间 00:00。首次安装、登录完成和手动 run 是额外的管理员操作。
日常失败或缺少日期时，在本轮开始后第 5、15、30 分钟补试（正常零点启动对应 00:05、00:15、00:30），最多四次。
补试耗尽后等待次日；登录失效、访问拒绝或格式异常暂停自动采集，需管理员处理。
零点停机后恢复运行时补抓当天，不补抓已经过去的每一天。浏览器崩溃由 systemd 有限速地恢复。

登录状态留在同一浏览器和私有 profile 中，日常不重建浏览器、不清理 Cookie。
服务器重启时尝试使用保留状态，但无法延长门户规定的登录有效期。不会自动保存/填写账号密码，不用反检测插件或绕过验证码。

这里的每日调度由常驻服务执行，因此不会出现在 `systemctl list-timers` 中。
使用 `pku-browser status` 查看启用状态、下一次执行时间、上次采集与上传结果。
当前没有主动推送通知；公众网页沿用现有课表更新时间和缺失日期提示。

## 4. 验收与回退

需要完成的服务器验收：

- 真实采集后，公网 API 和手机/电脑页面收到相同时间的课表。
- 启用每日任务并暂时关闭 Mac 扩展自动采集后，两个自然日的零点记录显示服务器独立更新。
- 人工登录状态不与采集同时运行，关闭远程入口后 6087/5907 不再监听。
- 端口 80、8080、8081 的原网站和 443 的课表网站正常；外网不能访问远程画面端口。
- 正常重启采集服务后登录状态能否复用；真实登录有效期需要持续观察，不能用模拟测试代替。

只暂停日常计划（保留浏览器及手动采集）：

```bash
sudo pku-browser disable-daily
```

停用新增服务及其开机启动，保留原网站、数据和浏览器状态：

```bash
sudo pku-browser stop
```

状态与故障检查：

```bash
sudo pku-browser status
sudo systemctl status pku-browser-collector --no-pager
sudo journalctl -u pku-browser-collector -n 40 --no-pager
```

采集程序只记录分类后的错误，不记录认证 URL、Cookie 或门户响应正文。
上传沿用现有本机 API，由原服务统一校验、串行写入并拒绝旧快照，兼容手机与 Mac 上传。

## 5. 缺失日期的诊断记录

诊断版为每次采集保留独立记录：`/var/lib/pku-classrooms-collector/diagnostics/时间.json`。
`sudo pku-browser status` 中的 `diagnostics_file` 指向最近一次记录，`query_issues` 汇总异常请求。
记录包含教学楼、请求日期、HTTP 状态、返回教室数量、耗时及结果分类：`empty` 表示成功返回空列表，
`network` 表示请求异常（可区分 HTTP 错误、超时和连接失败），`access` / `format` 表示访问受限或格式不符。
`trigger` 区分 `scheduled`（定时）、`manual`（手动）和 `login_recovery`（登录后恢复）。

这些记录仅留在服务器私有目录，不进入公网课表接口；写入失败不会阻止课表发布。
每日零点及本轮开始后第 5、15、30 分钟的补试规则不变。
2026-11-05 凌晨的原程序没有逐请求记录，历史原因只能缩小范围；新增日志不能补造当时的响应。
