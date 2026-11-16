# 课表截图、Excel / CSV 导入测试版发布

发布地址：https://39.96.206.228/ 。本次更新至现有 ECS，不使用其他托管平台。

## 页面与功能

- 「添加课程」提供截图导入、Excel / CSV 导入、手动输入。两个导入入口及对应窗口明确标注“正在测试中，欢迎反馈”。
- 截图采用浏览器内 PaddleOCR.js / WASM；Excel、XLS 与 CSV 在浏览器 Worker 中解析。识别期间没有图片、表格上传或第三方网络请求；核对后才提交结构化课程。
- 包含近期修正：按实际课格边界识别时间、分开课程和教师信息、同课程连续节次合并、缺失周一表头时结合网格恢复；不再显示“星期按表格列序补全”或“已合并几个连续时段”提示。
- 新版弹窗内容为“课表截图识别、Excel/CSV 导入功能正在火热测试中”。可手动关闭、Esc 关闭或 5 秒自动关闭；刷新、跨页面不重复弹出。已看过旧版本公告的用户仍会看到本次公告。
- 教程同步解释三种添加方式；原有手动表单、保存失败重试和公共教室查询保留。

## 服务与备份

- 发布包：`course-import-20261116-211618`，应用文件共 31 个；正式站文件逐项 SHA-256 与发布清单一致。
- 发布前通过 SQLite 在线 backup API 备份，`integrity_check` 为 `ok`。备份目录：`/var/backups/pku-classrooms-releases/course-import-20261116-211618`，同时保存旧代码与配置。未迁移数据库，未改写已有账号或课表。
- `CLASSROOM_COURSE_IMPORT=1` 显式启用批量导入；原 HTTPS 会话、Host/Origin、CSRF、用户隔离和写请求限制继续生效。一次最多 80 条，整批校验，重复课程跳过。
- 浏览器模型与运行文件放于 `site/dist/ocr-assets/`，由现有 Nginx 提供；JS/WASM MIME、gzip 与模型缓存检查通过。Worker 保持 `no-store`。
- 服务器独有的管理员统计接口通过三方合并保留。`scripts/admin_stats.py` 的 SHA-256 仍为 `e5da9a793faae3acab4874e341600847362003528bf899e0d063b120c76c3eca`。
- 服务端个人 API SHA-256：`1601e29cfebdb2463ece7ff13398549e9e0f1b4301a56fd29488cea4f67b339c`（含服务器独有的统计接口）；OCR Worker SHA-256：`29bc363e1cf8c6447f38f8befcb87b7d5d677770b9aea9be925011c6998ab40a`。
- Nginx 配置检查通过，应用服务为 active，发布后错误级日志无新增记录。现有 Nginx 中其他网站的 include 配置保留。

## 验证范围

- 本地 Python 102 项、部署配置 8 项、Node 107 项测试全部通过。服务器上使用待发布的合并代码及临时数据库，再通过 4 项导入与 HTTPS 校验测试。
- 本地浏览器覆盖 1440、390、320 像素，包含真实 OCR、断网复用模型、Excel/XLS/CSV、多工作表、字段定位、保存失败重试、去重和放大文字。
- 公网 `tests/import-deployed-browser.cjs` 在 1440、390 像素实际加载正式站 Worker、模型和 SheetJS，完成截图、Excel 与 CSV 的识别和核对。真实匿名接口拒绝导入，功能开关已启用；保存接口在浏览器拦截验证，没有建立正式测试账号或写入用户课表。
- 公网 `release-notice-browser.cjs` 验证公告文案、手动及自动关闭、版本记录、教程顺序、已有账号、320 像素和放大文字。
- 公网 `guide-browser.cjs`、`course-form-response-browser.cjs`、`deployed-browser.cjs` 均通过；公共查询读到三天数据、默认全部楼栋、楼层筛选及刷新正常。
- 本地与公网界面截图保存在被 Git 忽略的 `.runtime/import-release/`，用户原始课表不纳入 Git。

## 回退

可先移除服务环境中的 `CLASSROOM_COURSE_IMPORT=1` 并重启应用，暂停导入入口，继续使用手动录入。完整回退使用本次备份的代码与 Nginx / systemd 配置；本次无数据迁移，应保留当前数据库，避免覆盖发布后用户新增的课程。
