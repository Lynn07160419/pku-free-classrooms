# 服务器教室采集

每日 **02:10** 先采集普通教室，完成后再采集北大空间的预约教室。预约教室另在 **08:00、11:00、14:00、17:00、20:00、23:00** 采集。时间均为北京时间。两项任务分别启停、独立发布，共用一个按需启动的浏览器。详见[普通教室验收](../verification-daily-0210-2026-11-07.md)和[预约教室运维说明](../reservation-classrooms.md)。

用 `sudo pku-browser status` 查看两项任务。顶层字段属于普通教室，`reservations` 属于预约教室。预约教室可用 `enable-reservations`、`disable-reservations` 和 `run-reservations` 启用、暂停和手动采集。首次登录或重新登录使用 `login-reservations`，按下文的 SSH 隧道方式进入北大空间。运行 `sudo pku-browser wait-reservations` 后，教室列表显示时会自动关闭远程画面并采集，也可用 `finish-reservations` 手动确认。需要事先部署支持预约上传的 API 和对应的教室目录。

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

## 2. 普通教室首次采集

```bash
sudo pku-browser run
```

程序先正常打开门户并读取今天、明天、后天。没有登录要求时，不额外要求人工登录。
输出 `ready` 表示已取得三天全部课表并经本机接口处理；同时检查 `upload_skipped` 为 false，
公网网站的 `fetched_at` 与输出一致，并确认三个日期各有 10 栋楼。`pending` 表示本批未取齐、未发布。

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

## 3. 启用普通教室每日采集

确认一次真实上传和公网查询成功后：

```bash
sudo pku-browser enable-daily
sudo pku-browser status
```

每天北京时间 02:10 开始自动采集。当天已经执行过一批时，下一次为次日 02:10；当天未执行且尚未到点时等待，到点后恢复运行则补当天一批。首次安装、登录完成和手动 run 是额外的管理员操作，不新增自动时段。
每天只启动这一批：先请求三天共 30 组楼宇/日期；成功项留在内存中，后续仅重试空结果或网络失败的项目。每组最多尝试 4 次，各轮之间等待 2、5、10 秒，请求之间至少间隔 1 秒，数据采集总预算为 180 秒。不会重复抓已经成功的项目。
取齐三天全部 30 组后，经校验一次上传；预算或次数耗尽仍未取齐，明确标记 `pending` 并保留原课表。页面临时打不开最多尝试 3 次，上传暂时失败也最多尝试 3 次，上传重试复用同一份完整数据，不重新抓课表。
原来的 00:05、00:15、00:30 整批补试已取消，也不增加白天补抓时段。失败后等待次日；登录失效、访问拒绝或格式异常暂停自动采集，需管理员处理。
02:10 停机后恢复运行时补抓当天，不补抓已经过去的每一天；重启服务不会让当天已经执行过的批次再次自动启动。浏览器崩溃由 systemd 有限速地恢复。

常驻调度服务在采集或人工登录时启动 Chromium，完成后关闭以释放内存。下次启动使用同一私有浏览器配置目录。
服务器重启时尝试使用保留状态，但无法延长门户规定的登录有效期。不会自动保存/填写账号密码，不用反检测插件或绕过验证码。

这里的每日调度由常驻服务执行，因此不会出现在 `systemctl list-timers` 中。
使用 `pku-browser status` 查看启用状态、下一次执行时间、上次采集与上传结果；`schedule_time=02:10`、`schedule_timezone=Asia/Shanghai` 明确标示每日时间及时区。
当前没有主动推送通知；公众网页沿用现有课表更新时间和缺失日期提示。

11 月 6 日安排的跨零点一次性只读观测已于 11 月 7 日 02:07 完成，不再追加观测。它没有上传数据；此次补齐和改时间是维护者之后另行授权的操作。证据见 [11 月 7 日数据观测](../readiness-observation-2026-11-07.md)。

## 4. 验收与回退

需要完成的服务器验收：

- 真实采集后，公网 API 和手机/电脑页面收到相同时间的课表。
- 启用每日任务并暂时关闭 Mac 扩展自动采集后，用自然日 02:10 的记录核对服务器独立采集与完整发布。
- 人工登录状态不与采集同时运行，关闭远程入口后 6087/5907 不再监听。
- 端口 80、8080、8081 的原网站和 443 的课表网站正常；外网不能访问远程画面端口。
- 正常重启采集服务后登录状态能否复用；真实登录有效期需要持续观察，不能用模拟测试代替。

分别暂停普通教室或预约教室，保留手动采集能力。

```bash
sudo pku-browser disable-daily
sudo pku-browser disable-reservations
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
`sudo pku-browser status` 中的 `diagnostics_file` 指向最近一次记录，`query_issues` 汇总尚未恢复的异常，成功补抓后会移除对应项，完整历史仍保留在诊断文件中。
记录包含教学楼、请求日期、HTTP 状态、返回教室数量、耗时及结果分类：`empty` 表示成功返回空列表，
`network` 表示请求异常（可区分 HTTP 错误、超时和连接失败），`access` / `format` 表示访问受限或格式不符。
`trigger` 区分 `scheduled`（定时）、`manual`（手动）和 `login_recovery`（登录后恢复）。

版本 2 的每条记录包含 `request_attempt`（该楼该日第几次请求），最多保存 120 条；`retry_count` 为追加请求次数，`unresolved_queries` 列出本批仍未取齐的项目，未请求的项目标为 `not_attempted`。状态中的 `attempt_available_dates` / `attempt_missing_dates` 描述本批实际取齐的日期，原有 `fetched_at` / `available_dates` / `missing_dates` 则保留上次成功发布的信息。遇到失败应结合 `status`、`last_attempt` 和本批字段判断，不能把保留的旧时间戳视为本日成功。

验收按三天完整数据和发布结果判断；若首次请求失败、本批补抓成功，应视为已恢复，不能仅因历史中存在一条 `empty` / `network` 就判断整批失败。人工验证与每日定时结果分别记录。

这些记录仅留在服务器私有目录，不进入公网课表接口；写入失败不会阻止课表发布。
2026-11-05 凌晨的原程序没有逐请求记录，历史原因只能缩小范围；新增日志不能补造当时的响应。

新单批策略的模拟故障、真实浏览器和服务器发布验证见 [11 月 5 日验收记录](../verification-single-batch-2026-11-05.md)。
