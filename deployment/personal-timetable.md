# 个人课表运行与备份

## 存储和服务

个人页面 `/my/` 使用现有 `pku-classrooms.service` 的 Python API。公共 `/api/data`、维护者上传、Chrome / Via 采集和独立服务器采集均保持原接口。

- 生产库：`/var/lib/pku-classrooms/personal.sqlite3`，属主 `pku-classrooms`，权限 600；不在网页目录中。
- 本地库：`.runtime/personal-dev.sqlite3`；自动测试使用临时目录，并与本地预览、生产分离。
- 使用 SQLite WAL、每请求独立连接、外键级联和事务；课程修改比较 `version`，不匹配返回 409。
- 所有日期和时间表示北京时间。日历请求含首尾两天，最多 90 天。首版同日开始、同日结束，最多 500 个系列。
- 生产默认站点来源 `https://39.96.206.228`，如更换地址需设置 `CLASSROOM_ORIGIN`；数据库位置可由 `CLASSROOM_PERSONAL_DB` 指定。

生产依赖在项目 venv 中安装：`venv/bin/pip install -r deployment/requirements.txt`。本地 `scripts/start_preview.py` 优先使用 `.venv`，也兼容本次验证环境 `.runtime/personal-venv`。

## 账号与接口

用户名不区分大小写，使用 3–32 位英文字母、数字、下划线或短横线。密码 10–128 字符。注册时选一道预置题或自定义题目并填写答案。已有账号在「账号」内凭当前密码补设或修改密保。重设密码后须用新密码登录，旧会话全部撤销。

密码和密保答案以 Argon2id（19 MiB、2 轮、并行度 1）加盐哈希保存。答对后发放 256 位随机重设凭据，服务端保存摘要并绑定当前匿名会话，10 分钟内可使用一次。改密码、修改密保或删除账号会撤销该账号未使用的重设凭据。答题按用户名每 15 分钟限 5 次，按 IP 限 20 次，普通登录单独计数。

注册已取消同一 IP 在 24 小时内最多尝试 10 次的限制，历史每日计数不再阻挡注册。注册和登录仍共用每 IP 每 15 分钟 40 次的短时请求限制；各操作按用户名每 15 分钟最多 8 次，密保验证限制保持不变。

生产 Cookie 为 `__Host-pku_session`，Secure、HttpOnly、SameSite=Lax、Path=/，默认有效 30 天。仅显式本地预览使用非 Secure 的开发 Cookie。写请求检查 Host、Origin、Fetch Metadata 和与会话绑定的 CSRF 请求头。服务仅监听回环地址，生产 IP 限流读取 Nginx 重写的 X-Real-IP。

| 接口 | 用途 |
| --- | --- |
| GET `/api/auth/session` | 取得登录状态和 CSRF；未登录时创建一小时匿名会话 |
| POST `/api/auth/register`、`login` | 注册、登录并轮换会话。注册必填 `question_id` 和 `answer`，自定义时另填 `custom_question` |
| POST `/api/auth/recovery-question` | 按 `username` 返回题目。账号不存在或未设置密保时返回空题目 |
| POST `/api/auth/verify-recovery` | 凭 `username` 和 `answer` 换取一次性 `reset_token` |
| POST `/api/auth/recover` | 传入 `reset_token` 和 `new_password`，成功后返回匿名会话 |
| POST `/api/auth/security-question` | 凭当前 `password` 保存题目和答案 |
| POST `/api/auth/logout`、`password`、`delete` | 退出、改密码、删除账号；后两者需当前密码 |
| GET/POST `/api/me/courses` | 读取自己的课程系列／新增课程 |
| POST `/api/me/import/courses` | 批量导入已核对的课程 JSON；1–80 条、整批校验、重复跳过，要求登录和 CSRF |
| PATCH/DELETE `/api/me/courses/{id}` | 修改／取消；必填 version、scope；局部操作还需 original_date |
| POST `/api/me/courses/preview` | 校验结构化循环规则并返回前三次日期 |
| GET `/api/me/calendar?start=…&end=…` | 展开日期范围内课程，包括从范围外改入的单次课程 |
| GET/PATCH `/api/me/preferences` | 保存 balanced／next／previous 距离偏好及按日期、时段选择的自习教室 |
| GET `/api/me` | 当前用户和课表修订号 |

课程只按已登录用户查询。客户端传入其他用户的课程 ID 也无法读取或修改。循环按首次日期和星期一起校验，截止日期包含当天。取消次数不会补排；“本次及以后”按原始上课日期切分，保留过去课程和仍适用的单次例外。前端会将计划次数转换为从该次开始的剩余次数。整个系列编辑保留仍有对应原始日期的单次例外。

截图及 Excel / CSV 导入由 `CLASSROOM_COURSE_IMPORT=1` 显式启用，识别和文件解析在浏览器运行，服务器不接收原图或表格。批量接口的正文上限为 128 KiB，其他个人写接口仍为 32 KiB；账号仍最多保存 500 个课程系列。构建、Nginx 资源配置与回退方法见 [浏览器课表导入](../research/browser-course-import-2026-11-16.md)。

自习教室选择通过 `PATCH /api/me/preferences` 的 `study_choice` 写入现有用户偏好，含 `key`（`日期|时段类型|开始分钟|结束分钟`）、`building`、`room`。服务端在事务中合并单个时段，保留其他设备的选择和距离偏好，最多保存最近 100 次选择，并增加账号修订号。无需数据库迁移。前端每次重新计算所有可用教室后才应用已选方案；已占用、关闭或不再满足移动时间的教室不会强行保留。修改课程导致空档改变时，新的空档重新推荐。

录入时选择是否已开始上课，已开始的课程不要求回忆历史首次日期。星期在上课时间中选择，周循环直接沿用；每两周或更多周上一次时补选本周是否上课，必要时选择下次在哪一周。未开始和不重复的课程填写上课日期。编辑已有系列保留其起点，单次改期和“本次及以后”保留本次日期控件。课程 JSON 的可选布尔值 `started` 保存录入状态；临时 `align_start` 请求只用于将所选周期解析为实际上课日期，不保存到数据库。每年课程可明确月份和日期，2 月 29 日仍跳过非闰年。

新建、修改及预览接口中，教学楼要求 `room` 为去掉首尾空白后非空的教室号或教室名称，最长 30 字符。固定体育场馆（邱德拔、五四体育场、第一体育馆、第二体育馆）及其他自填地点的 `room` 可留空，填写时作为具体场地或房间。课程 `building` 可使用这些场馆名称，服务端自动填入 `place` 并清空参照楼；参照楼与自习教室偏好仍只接受原有十栋教学楼。旧记录仍能正常查看与取消，教学楼课程修改保存时需补上教室号；不改写历史记录，无数据库迁移。

## 每日备份

`pku-personal-backup.timer` 在北京时间每天 03:10 后的五分钟内运行。仅备份个人数据库，不触发课表采集。使用 SQLite 在线 backup API，包含已经提交但尚在 WAL 中的记录；备份后运行完整性检查，原子改名，保留最近 7 份。保存于 `/var/backups/pku-classrooms-personal`（目录 700、文件 600）。删除账号立即清除在线库中的用户、课程、例外和会话；旧备份中的记录随轮换淘汰。

首次启用：

```sh
sudo install -d -o pku-classrooms -g pku-classrooms -m 700 /var/backups/pku-classrooms-personal
sudo install -m 644 deployment/pku-personal-backup.service deployment/pku-personal-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pku-personal-backup.timer
sudo systemctl start pku-personal-backup.service
sudo systemctl list-timers pku-personal-backup.timer
```

日志：`journalctl -u pku-personal-backup.service`。当前备份保存在同一台服务器，尚未配置异地备份或故障推送。部署前另建一份独立备份，不参与每日七份轮换。

恢复时先停止 `pku-classrooms.service`，将当前数据库连同 `-wal` / `-shm` 文件移入单独备份目录，再用已验证的备份替换数据库，设置属主和权限后启动该服务。恢复前执行 `PRAGMA integrity_check`，恢复后验证个人接口和公共 `/api/data`。不要在服务运行时直接复制单独的主数据库文件，也不要重启服务器采集和显示服务。恢复可能带回旧会话；必要时离线清空 `sessions` 表强制重新登录。

发布密保版本前，用 SQLite 在线备份并检查完整性。个人 API 首次打开库时在事务内迁移到版本 2，新增密保和重设表并清空旧恢复码摘要，保留已有用户及课程。同步更新个人页面与 API，仅重启 `pku-classrooms.service`。上线后验证登录、课表读取和公共 `/api/data`，另核对采集和显示服务仍在运行。回退时优先保留当前数据库，避免丢失上线后写入的数据。

## 本地验证

```sh
.venv/bin/python -m unittest discover -s scripts -p 'test_*.py'
node --test tests/*.test.mjs tests/*.test.cjs
.venv/bin/python tests/personal_fixture_server.py --port 8794
# 另一终端；使用 Playwright 和已安装的 Chrome
node tests/personal-browser.cjs
node tests/security-recovery-browser.cjs
```

浏览器测试服务器使用临时数据库、合成教室数据，不运行采集。关闭后自动删除测试库。公开查询回归可将 `PKU_SITE_URL` 指向此服务器，运行 `tests/refresh-browser.cjs`（各分支使用网络 fixture）。部署后的只读检查为 `tests/deployed-browser.cjs`。
