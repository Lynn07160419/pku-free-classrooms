# 服务器浏览器采集部署验收（2026-11-04）

## 已部署

- 服务器：39.96.206.228，Ubuntu 22.04，专用 SSH 密钥连接成功；未读取或输出私钥。
- 独立程序 `/opt/pku-classrooms-collector`，账号 `pku-collector`，私有状态及浏览器目录 `/var/lib/pku-classrooms-collector`。
- `pku-browser-collector.service` 已启用开机启动，依赖 `pku-browser-display.service`。内部按北京时间每日 00:00 调度；不是 systemd timer。
- 管理命令 `/usr/local/bin/pku-browser`；`status` 查看状态，`run` 手动采集，`disable-daily` 暂停日常任务，`stop` 停止并禁用新增服务。手机和原 Chrome 扩展仍可备用上传。
- Chromium 内存软限制 512 MiB、硬限制 640 MiB。原先 384 MiB 软限制导致首次启动回收停顿，已调整；重启后约 4 秒就绪。虚拟显示硬限制 96 MiB。
- Playwright 1.64.1、Chromium 156.0.8078.4（revision 1248）。安装依赖清单保存在服务器 `/opt/pku-classrooms-collector/installed-requirements.txt`。

## 实际验证

1. 首次真实采集：`2026-11-04T20:14:42.685+08:00`，20:15:15 完成。30 组查询覆盖 10 栋楼、11 月 4/5/6 日，`upload_skipped=false`。
2. 公网 `/api/data` 和 `/api/collector/status` 的时间、日期及 30 组查询与采集输出一致。
3. `tests/deployed-browser.cjs` 针对真实 HTTPS 网站通过：1440×1050 和 393×852，模块 MIME/加载、日期、楼宇及楼层交互正常。
4. 启用每日任务后正常重启采集服务，持久状态和下一次调度保留。第二次真实采集：`2026-11-04T20:19:45.630+08:00`，20:20:18 完成；同样获得全部三天并上传，公网接口再次核对一致。
5. 两次都没有人工输入门户账号或密码。普通 HTTP 探测对不同请求有不同访问结果，但正常浏览器会话完整采集成功；不能据此承诺所有环境或未来永远免登录。
6. 推送前回归检查通过：46 项 Python 测试（含新增的 14 项服务器采集器测试）、8 项部署测试、39 项 JavaScript 测试。真实浏览器配合隔离的门户测试数据与上传 API 验证了完整/缺失日期、访问拒绝、旧数据保留和 profile 复用；电脑与手机布局下的按日更新、常规与换教室方案同时显示、刷新进度及失败保留结果也通过。
7. 最终状态 `enabled=true`、`ready`、`running=false`，下一次任务 `2026-11-05T00:00:00+08:00`。服务 `active`、开机启动 `enabled`。

## 隔离及部署记录

- 记录目录：`/var/backups/pku-browser-trial-20261104.HqRtMEPB`，保存安装包、原教室 unit/Nginx 配置、Nginx 校验清单、安装日志、前后服务 PID。
- Nginx 配置全部哈希一致；食堂、教室、小团、作品展示及词汇服务的前后 PID/运行状态完全一致。词汇原有 failed 状态未处理。
- HTTPS 根站、`/dining/`、`/portfolio/`、8081 入口安装前正常。教室静态页面、后台和原上传凭据没有替换；仅通过既有接口新增真实课表。
- 官方浏览器大文件下载慢，使用同一官方 HTTPS 文件分段下载，逐段校验 Content-Range，并验证完整 ZIP CRC。随后经临时回环缓存交给 Playwright 安装；仅安装有界面 Chromium，不下载不需要的 headless shell。
- 最初串行下载安装进程已停止，临时下载缓存 HTTP 服务已关闭；5907、6087、8797 均没有监听。远程浏览器入口没有向公网开放，也未开启过人工登录界面。

## 尚待自然运行验证

本次证明了服务器独立采集、发布及重启恢复。首次自然零点执行、连续两天定时更新、长期会话有效期尚未发生，不能视为已验收。没有主动推送告警；登录失效或数据结构异常会暂停，需管理员检查。失败/缺失日期的日内补试规则为本轮起点后第 5、15、30 分钟，最多四次；停机错过零点后补抓当天。
