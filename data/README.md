# 北京大学门户教室占用数据

来源：https://portal.pku.edu.cn/publicQuery/#/freeClassroom

每次完整采集保存源页面提供的今天、明天、后天数据。旧版 `python3 scripts/fetch_pku.py` 直接请求接口，目前可能收到 403；不能据此前成功的请求断言接口在所有环境下都无需登录。失败采集不会替换上次完整数据。

每个成功时间戳目录包含 `snapshot.json`。历史Python抓取还生成以下文件（Chrome采集只保存经过校验的完整快照）：

- `snapshot.json`：抓取时间、时区、12 节课的起止时间、30 个查询的原始教室记录。
- `availability.json`：原始占用记录加楼宇开放规则、来源及逐时段状态；后续抓取自动生成。
- `classrooms.csv`：可用 Excel 打开的 UTF-8 BOM 表格，每行是一间教室某一天的 12 节课状态。
- `*_raw.json`：每个日期、教学楼的接口原始响应。
- `source-view.html`、`source-controller.js`：页面布局、图例、作息表和请求逻辑的来源快照。

接口：`GET /publicQuery/classroomQuery/retrClassRoomFree.do`；参数 `buildingName` 为页面教学楼简称，`time` 为今天、明天、后天。日期依据抓取时的北京时间换算，接口记录本身不含绝对日期。响应的 `room` 为教室编号，`cap` 为座位容量（不是剩余座位），`c1` 至 `c12` 为逐节状态，`占用` 表示已占用，空字符串按原网页图例表示未占用。

数据使用边界：

- 只覆盖源页面返回的教室，不能据此断言覆盖燕园全部可自习空间。
- 不提供实时剩余座位、楼层、开闭楼时间和特殊开放限制。
- 不提供课间、午休及 08:00 之前、21:30 之后的独立占用状态。不能把这些时段自动视为确认空闲；连续课程中间的短课间也不宜推荐为自习窗口。
- 12 节均未占用仅说明所有已列节次未占用，不等于全天开放。
- 接口没有提供源数据更新时间；抓取时间不等于排课数据最后更新时间。
- 后续楼层映射需核实，不能直接把任意教室编号第一位当作楼层。

## 楼宇开放基线

`config/opening_hours.json` 采用北京大学官方账号 2025-08-31 发布的《北大新学年校历，来了！》中的七楼日常表：https://www.thepaper.cn/newsDetail_forward_31514552 。一教、理教、地学（老地学楼）、文史为 07:00—22:30；二教、三教、四教为 07:30—22:00。该表作为用户选定的日常基线，未经 2026 年秋季实时确认，不视为所有日期均已确认开放。哲学、国关、政管的开放时间仍为未知。2026 年六月考试阶段及暑假时段不覆盖当前日常基线。

配置中的 `overrides` 支持按楼宇和日期范围替换开放时间；每项填写 `buildings`（简称数组）、`start_date`、`end_date`（均为含端点的 YYYY-MM-DD）、`hours`（含 `open`、`close`）和 `source`（来源信息）。`hours: null` 表示全天封楼。日期到期后自动恢复基线。同楼同日存在多条覆盖规则时会报错，需先消除冲突。当前没有录入任何临时覆盖。

重新处理已有快照：`python3 scripts/opening_hours.py data/2026-09-28_100728/snapshot.json`。

逐时段记录分别给出 `building_status`、`classroom_status` 和 `availability`。采用左闭右开区间，闭楼时刻起不可用。楼内已列节次未占用记为 `free_by_schedule`；缺失、课间、午休及课表范围外的教室占用记为 `unknown`，不自动推荐为已确认空闲。此为保守数据处理层。网页已实现查询和同楼换教室算法，并默认推算课间及早晚空闲，参见根目录 README.md。

验证命令：`python3 -m unittest discover -s scripts -p 'test_*.py'`。
