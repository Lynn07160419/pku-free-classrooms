# 安卓手机同步课表

**已验证：华为 Pura 70 Pro+（HarmonyOS 4.2）使用 Via 内置脚本功能，可以完整采集并上传课表，无需 Tampermonkey，也不需要 Mac 在线。** 2026-09-30 19:36:19 的上传已通过公网接口核验，共 30 组数据、903 条教室日记录，覆盖 9 月 30 日、10 月 1 日和 10 月 2 日。

## Via 首次安装（已完成真机验证）

1. 在 Via 打开 `https://39.96.206.228/downloads/pku-classrooms.user.js`，安装“燕园课表同步”；若显示代码，在脚本管理中使用“下载脚本”输入这个地址。
2. 在 Via 设置 → 脚本中打开总开关及该脚本开关。关闭之前的“课表读取测试”。
3. 用 Via 打开 [北大门户教室查询](https://portal.pku.edu.cn/publicQuery/#/freeClassroom)，需要时登录，然后刷新。
4. 点击**门户网页右下角浮动面板的“设置”**（不是浏览器设置），服务器地址填 `https://39.96.206.228`；旧版脚本预填的 `:9443` 需要删除。
5. 从服务器终端运行 `sudo cat /etc/pku-classrooms/upload-token`，将结果直接填入手机弹出的密钥框。不要把实际密钥发到聊天、写入仓库或公开下载脚本。
6. 点击“同步课表”，保持 Via 在前台，等待 `30/30` 和“服务器课表已更新”。随后打开查询网站。

日常更新仍需打开门户并点一次“同步课表”；打开任意浏览器或查询网站本身不会触发采集。当前版本没有浏览器后台自动采集。门户登录失效时正常重新登录即可。

## Firefox + Tampermonkey 安装（备用路线，未做本机真机验证）

1. 先按照 [服务器部署说明](../deployment/README.md) 部署最新代码并配置可信 HTTPS，确认手机能打开查询网页。
2. 在安卓 Firefox 中安装 [Tampermonkey](https://addons.mozilla.org/en-GB/android/addon/tampermonkey/)。
3. 用同一个 Firefox 打开 `https://39.96.206.228:你的端口/downloads/pku-classrooms.user.js`，在 Tampermonkey 中确认安装“燕园课表同步”。如果浏览器仅显示代码，可在 Tampermonkey 的管理面板中创建新脚本，完整粘贴该文件内容并保存。
4. 用 Firefox 打开 [北大门户教室查询](https://portal.pku.edu.cn/publicQuery/#/freeClassroom)，需要时正常登录。右下角出现“同步课表”和“设置”。
5. 点击“设置”，填写查询网站的 **HTTPS 地址（含端口）**，以及服务器生成的同步密钥。密钥位于服务器 `/etc/pku-classrooms/upload-token`，由部署者读取并填入此处；它不是北大账号密码。不要将实际密钥写进脚本源代码。

脚本只在门户的 `publicQuery` 页面运行。允许连接的上传主机固定为 `39.96.206.228`，端口可在设置中更改；不支持任意第三方上传地址。

## 每次更新

1. 在 Firefox 打开门户教室查询。
2. 点击右下角“同步课表”。
3. 保持 Firefox 在前台，等待“采集 30/30”及“服务器课表已更新”。
4. 返回查询网页刷新即可；已打开的查询网页也会定期检查服务器新数据。

采集间隔仍为每个请求1秒。成功后的5分钟内不会再次采集。若门户要求登录，请登录后再点击同步。

网络上传失败会出现“重试上传”，在原页面中点击可复用刚采集的完整课表。超过9分钟会重新采集；关闭页面后未上传数据不保留。失败或采集不完整时不会覆盖服务器数据。手机后台定时采集不在此版本范围内。

## Mac 自动同步

更新 Mac 项目中的 `extension/` 后，在 `chrome://extensions/` 重新加载“燕园课表同步”（1.2.0）。打开扩展弹窗 → **服务器同步设置**：

- 勾选“自动上传服务器”。
- 填写同一个 HTTPS 地址和服务器同步密钥。
- 保存，允许扩展访问你的服务器。

之后每次 Mac 采集成功，会同时保存在本机并上传服务器。上传网络失败会短暂重试，扩展弹窗显示原因；不会撤销已经保存的本机课表。Mac、本地服务与 Chrome 需保持运行。Mac 休眠期间可以改用上述手机流程。

## 开发与验证

共享采集逻辑为 `extension/collector-core.js`，手机交互为 `mobile/sync-ui.js`。修改后运行：

```sh
python3 scripts/build_mobile_userscript.py
node --test tests/mobile-userscript.test.cjs tests/remote-upload.test.mjs tests/collector-content.test.cjs tests/collector-background.test.cjs
```

构建生成 `site/dist/downloads/pku-classrooms.user.js` 和 Chrome 的 `extension/collect.js`。两份生成文件均提交到仓库，部署时不必在服务器构建。
