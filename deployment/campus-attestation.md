# 免费 IPv6 验证入口

状态（2026-11-24）：Cloudflare Worker 已部署并配置签名，正式站已接入，保持公开访问。线上校外请求完成了挑战、签名和验签流程，未获得校园资格；重复提交被拒绝。PKU / My BJMU 实际网络连通和识别覆盖仍待校内测试，暂不能估算覆盖率。

## 工作方式

1. 主站向当前浏览器发放一个两分钟有效的随机挑战，绑定 HttpOnly Cookie 与这次访问主站的出口地址。
2. 浏览器直接访问 Cloudflare Worker，只发送挑战，不发送账号、课表或主站 Cookie。
3. Worker 对 Cloudflare 边缘实际看到的 `CF-Connecting-IP`、挑战、有效期及主站来源签名。
4. 主站校验签名、浏览器和挑战有效性，并按自己的校园网地址段设置决定是否授予资格。这个签名入口不接受客户端自行填写的 IP、成功标志或转发头；另行启用的较弱论文平台辅助验证见 [访问模式说明](campus-access.md#论文平台辅助验证)。
5. 已验证浏览器沿用原来的访问 Cookie；已登录时绑定账号。严格模式另使用 90 秒的当前网络证明，不能用长期资格代替当前网络检查。

这是额外的来源识别途径。原有可信出口 IPv4 判定继续工作。双栈入口由客户端选择 IPv4/IPv6，不能保证每次请求都使用 IPv6；校园网实际连通及识别覆盖仍须实测。

## Cloudflare 配置

- Worker：`quna-campus-verifier`
- 免费入口：`https://quna-campus-verifier.ningjingwang0716.workers.dev/attest`
- 源码：`deployment/campus-verifier/worker.mjs`
- 文本变量 `ALLOWED_ORIGIN`：`https://39.96.206.228`
- Secret 变量 `ATTESTATION_SECRET`：32 随机字节编码为 64 位小写十六进制；和主站配置一致。
- Workers Logs 与 Traces 已开启，当前试运行采样为 100%；代码不记录签名密钥或凭据正文。
- `GET /health` 只返回服务标识，不返回地址或凭据。

不要把密钥写进 Worker 源码、前端、仓库、日志或命令行参数。界面新增 Secret 时由持有人自行输入。默认免费地址需要从真实 PKU / My BJMU 浏览器分别测通；本地代理或服务器的连接结果不能代替校园网测试。

主站不会回源请求 Worker：浏览器把签名转交主站，主站在本机验签。因此主站服务器不能访问 `workers.dev` 本身，并不直接阻断此流程。

## 主站开关与发布

配置文件 `/var/lib/pku-classrooms/campus-attestation.json` 结构如下：

```json
{
  "url": "https://quna-campus-verifier.ningjingwang0716.workers.dev/attest",
  "secret": "由安全随机源生成的64位小写十六进制值"
}
```

由服务账号持有，权限为 0600。在独立的 `91-campus-attestation.conf` systemd drop-in 中设置 `CLASSROOM_CAMPUS_ATTESTATION_FILE` 指向该文件。没有这个环境变量时功能关闭，不创建新的挑战记录表。

增量发布文件：

- `scripts/campus_attestation.py`
- `scripts/campus_access.py` 中调用验证模块的增量
- `site/dist/campus-verification.mjs`
- `site/dist/campus-access.mjs` 中后台自动验证的增量

`deployment/install-campus-attestation.py` 对新旧文件摘要进行核对，保存线上源码、SQLite 在线备份和当前服务配置；先在隔离库检查实际服务运行时，再以服务用户迁移。已有安装不可再次运行首次安装脚本。保持 `mode=public`，不修改过渡截止日期或自动开启限制。

本次备份：`/var/backups/pku-classrooms-releases/campus-attestation-20261124-175050/`。详细结果见 [本次验收记录](verification-campus-attestation-2026-11-24.md)。

既有数据库不会自动套用新的默认网段。新增网段需另行核对来源、保留原有设置并记录审计。`240c:c001::/32` 的来源是北京大学计算中心付中南在 CERNET 2024 大会的报告（原文称 2019 年申请该 IPv6 地址池）；不可将其他大学共用的 CERNET 上级网段加入白名单。

回退时移除本次独立 drop-in、恢复本次增量代码并重启服务。保留原有账号、课表和已发放的浏览器资格；无需恢复旧数据库覆盖新增用户数据。

## 回归与验收

```sh
PYTHONDONTWRITEBYTECODE=1 .runtime/personal-venv/bin/python -B -m unittest discover -s scripts -p 'test_campus*.py'
node --test tests/campus-verifier-worker.test.mjs
# 已安装 Playwright 的环境：
node tests/campus-attestation-browser.cjs
```

浏览器测试还可通过 `PKU_PLAYWRIGHT_MODULE` 指向本地已有的 Playwright 包，`PKU_TEST_PYTHON` 指向包含后端依赖的 Python。测试使用临时 SQLite、独立浏览器、模拟网络地址，运行结束后清理，不操作正式站账号。

本地覆盖：签名伪造、过期、跨浏览器、重复使用、伪造来源头、网络变化、严格模式短时证明、账号绑定、移除网段、密钥轮换、未登录自动识别、晚到的成功提示、校外保留资格、失败不阻断公开页面及网络恢复重试。

`campus_network_counts` 按北京时间保留最近 30 天的检测次数：`started` 为发起数，`ipv4` / `ipv6` 为主站收到并验签、核对浏览器挑战成功的结果数，`matched_ipv4` / `matched_ipv6` 为命中校园网范围的结果数。只保存日期、类型和计数，不保存原始 IP 或人员信息。差值可能包含尚未完成、关闭页面和连接失败；重复检测会重复计数，不能当作独立用户人数或实际校内用户的覆盖率。

校内实测需分别确认：PKU / My BJMU 无代理访问可达、主站签名核验成功、确实命中经核对的学校网段；随后切换校外网络刷新，同浏览器仍有资格，新浏览器没有继承资格。无法识别时保留未验证状态，不扩大运营商网段。

## 资料

- [Workers 免费额度及限制](https://developers.cloudflare.com/workers/platform/limits/)
- [workers.dev 及自动客户端的 Browser Integrity Check](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
- [Cloudflare 来源头与 Worker 子请求](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
- [Cloudflare 双栈连接选择](https://developers.cloudflare.com/network/ipv6-compatibility/)
- [CERNET 2024 报告](https://www.cernet2024.edu.cn/upload/1/editor/1737680359365.pdf)
