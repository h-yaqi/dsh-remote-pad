# DSH 遥控器 · Pad MVP 实现说明

> 本文件记录**已实现**的 Pad 优先版本（不是设计稿）：桌面插件 + Android App + 已打通的协议链路。设计文档仍以 `docs/` 为准；本文件只写"怎么用、怎么装、现在能做什么、还差什么"。

**当前状态（2026-11-12 23:47）**：插件已安装并在监听 `192.168.3.30:52490`；Pad2 上安装的是 **v0.2.3**；真机已验证：配对（含二维码/深链）、会话/转录/分页、聊天自动贴底、键盘布局稳定、审批内联、状态颜色、设置独占内容区、重启自动重连。截图见 `docs/screenshots/`。

## 1. 已完成

### 1.1 桌面插件 `@local/dsh-remote`

- 位置：`plugins/dsh-remote/`（源码）；已安装到当前 DSH profile（`~/.dsh-desktop/profiles/web`）。
- 监听：`https://192.168.3.30:52490`（自签 P-256 TLS，SAN 含本机 IPv4/127.0.0.1/localhost）。
- 协议：`/v1/health`、`/v1/pair`、`/v1/pair/status`、`/v1/ws`（WSS）。
- 方法：`server.info`、`session.list/get/page/open(流)/prompt/cancel`、`approval.pending/answer`、`device.self`。
- 事件：`session.summary`、`approval.request/resolved`、`notice`、`server.draining`；实时 `assistant-stream` 以无 `seq` 的 delta 帧推送。
- 审批：前置应答者（`approval/request`），手机优先、45s 超时回落桌面、abort→cancelled、绝不双答；双答返回 `409 CONFLICT already_resolved`。
- 面板：DSH 设置 → **手机遥控**：状态、地址、TLS 指纹、**配对二维码**/配对串（120s 轮转）、设备列表（改角色/撤销）、审批模式、诊断。
- 测试：`node --test --test-isolation=none 'test/*.test.mjs'` → 43/43 通过；真实 DSH 端到端已通。

### 1.2 Android App（Pad 优先，手机自适应）

- 位置：`android/`；APK：`dsh-remote-pad-debug.apk`（debug 签名，可直接侧载）。
- 功能：配对（手动 / 二维码扫码 / 系统相机深链）、WSS challenge→ECDSA 签名→ready、会话看板、转录（快照 + 实时 delta/工具卡片）、发消息、停止、**审批内联**（允许/拒绝 + 命令/路径 + 原因）、设置/断开/解绑。
- 自适应：`<600dp` 单列 + 底部导航；`>=1100dp 且高>=480dp` 三栏（导航 rail + 会话列表 + 聊天）；其余两栏（rail + 列表 + 聊天）。**设置是独立内容页：切到设置时仅保留导航 rail，设置占满其余区域**。
- 安全：Android Keystore P-256（私钥不可导出）、TLS SPKI 固定（二维码 `fp` 直连 pin，强于 TOFU）、`usesCleartextTraffic=false`；配对信息存 SharedPreferences，解绑删除密钥。

### 1.3 真机验证记录（vivo Pad2 / PA2373）

| 项 | 实测 |
|----|------|
| 屏幕 | `wm size` 1968×2800，`wm density` 400 → 竖屏约 **787dp 宽**、横屏约 **1120dp 宽**（设计按 2.0 密度估的 984/1400 偏大，以 400dpi 为准） |
| 自适应 | 横屏 1120dp → **三栏**；竖屏 787dp → **两栏**；与设计阈值一致 |
| 配对 | 手动输入 / 二维码深链 / App 内扫码三条路径；WSS 签名认证后 `已连接` |
| 会话 | 真实 DSH 会话 20 个；打开会话显示 196 条历史（思考折叠、工具卡片、命令 JSON） |
| 分页 | 「加载更早消息」可拉取更早条目 |
| 重启 | `force-stop` 后重开 App，自动用已保存 profile 重连 |
| 进程/崩溃 | `logcat` 无 FATAL；`pidof dev.dsh.remote` 正常 |
| 安装 | `adb install` 成功；vivo 首次会弹「允许 USB 安装」，需在 Pad 上点允许 |

### 1.4 二维码配对（v0.2.0）

二维码内容（插件 `buildPairContent` 生成）：

```
dshremote://pair?v=1&host=192.168.3.30&port=52490&fp=<spki-b64url>&nonce=<nonce>&code=<6位>&exp=<unix秒>
```

- 插件：`host/adapters/qr.js` 用 vendored `qrcode-generator`（MIT、零运行时依赖）渲染 SVG/data-URI；`/api/dsh-remote/state` 的 `pairing.qrSvg`/`qrDataUri` 供面板 `<img>` 显示；`pairing.json` 同样带这两个字段便于排障。
- Pad App 两种扫码方式：
  1. **App 内扫码**：配对页「扫码配对」→ CAMERA 权限 → CameraX 预览 + ZXing 解码 → 自动填充并配对；权限被拒有提示并保留手动输入。
  2. **系统相机扫码**：Pad 自带相机扫二维码 → `dshremote://pair` 深链拉起 App → 自动配对（无需相机权限）。
- `fp` 为桌面证书 SPKI 指纹，App 直接以它做 pin，不一致即 `CERT_CHANGED`；已配对时再次扫码会覆盖 profile（换桌面用）。

### 1.5 UI 修复（v0.2.1）

| 问题 | 原因 | 修复 |
|------|------|------|
| 聊天区不显示最新消息 | 初始 `followTail` 为 false；`scrollToItem(last)` 只对齐最后一条顶部 | 末尾 1dp 锚点 + 滚到锚点；初始/切会话/流式追加等两帧后贴底；上滑后停止跟随并出现「回到底部」 |
| 点输入框弹键盘后界面缩小/跳变 | 根布局 `safeDrawingPadding()` 把 IME 计入尺寸，键盘一开高度跌破 480dp → 三栏降级 | 根布局不计 IME；键盘由内容区 `imePadding()` 处理；配对页也补 `imePadding()` |

### 1.6 审批内联 + 状态颜色（v0.2.2）

- 取消独立审批页/侧栏，导航只剩「会话 / 设置」；聊天区变宽。
- 审批在工具调用卡片内联执行：显示等待审批、命令/路径、原因与「允许/拒绝」；`enriched=false` 时提示"信息不完整"并禁止一键允许。
- 会话状态颜色：🟢 运行中、⚪ 空闲、🟠 待审批、🟣 待回答、🔴 错误；待审批卡片加橙色描边 + 红色「待审批 N」角标。
- 聊天顶栏仅在该会话有待审批时显示红色标记，不再提供跳转审批页按钮。

### 1.7 设置独占内容区（v0.2.3）

- 设置与会话是两类内容：切到「设置」时**不再保留会话列表/聊天骨架**，仅保留左侧导航 rail，设置页占满其余宽度。
- 切回「会话」恢复「列表 + 聊天」；手机竖屏原本就是全屏设置。

## 2. 安装与使用

### 2.1 桌面侧（已完成，重启后自启）

1. 插件已安装；DSH Desktop 重启后自动监听 52490。
2. DSH Web GUI → 设置（左下）→ **手机遥控**：
   - 复制 **地址**（`192.168.3.30:52490`），或直接让 Pad 扫 **二维码**；
   - 手动配对时复制 **配对串**（`nonce` + 6 位 `code`，120s 有效，过期点"重新生成"）。
3. 确认 Windows 防火墙允许 `node.exe`/52490 的**专用网络**入站（首次监听会弹窗；没弹就手动允许）。
4. Pad 与电脑需在同一 Wi-Fi（`192.168.3.x` 网段）。

### 2.2 Pad 侧安装

**方式 A：adb 安装（当前 Pad 已授权）**

```powershell
adb install -r dsh-remote-pad-debug.apk
```

若 `adb devices` 显示 `unauthorized`：Pad 解锁 → 设置 → 开发者选项 → 撤销 USB 调试授权 → 重新插拔 → 弹窗点"允许/始终允许"。vivo 首次 USB 安装还会弹「是否允许安装」，需在 Pad 上点允许。本机 adb 主机密钥已放在 `%USERPROFILE%\.android\adbkey`；如弹窗不出现，改用无线调试（开发者选项 → 无线调试 → 使用配对码配对，`adb pair <ip:port> <code>` 后 `adb connect <ip:port>`）。

**方式 B：手动安装**：把 `dsh-remote-pad-debug.apk` 拷到 Pad，用文件管理器点开安装（允许"安装未知应用"）。

### 2.3 配对

1. Pad 打开 App → 输入地址（默认预填 `192.168.3.30`）与配对串，或点「扫码配对」扫桌面面板二维码；
2. 配对成功进入会话看板；点会话进入聊天，审批请求会出现在对应工具卡片里。

## 3. 现在能做什么（MVP 范围）

| 能力 | 状态 |
|------|------|
| 配对 / 设备密钥 / TLS 固定 / 撤销 / 二维码 / 深链 | ✅ |
| 会话列表（真实 20 个已实测） | ✅ 状态颜色化 |
| 打开会话：历史快照 + 实时文本/思考/工具调用 | ✅（196 条历史 + 实时 delta） |
| 发消息、停止 | ✅（协议与插件已实现；Pad 端按钮待真机点验） |
| 审批：允许/拒绝/信息不完整保护/已处理收起 | ✅ 内联（插件 43 项测试含审批竞态；真机待点验） |
| 两栏 / 三栏 / 手机单列 / 设置全屏 | ✅ 真机验证 |
| 聊天自动贴底、键盘稳定 | ✅ 真机验证 |

## 4. 已知限制（MVP）

- 未做 `/v1/upload`、`/v1/blob`：只能发文本/内联小图，不能传大图/文件。
- 未做 `question.*`（Agent 提问回答）、`session.queue.*`（队列编辑/steer）、`audit.list`。
- 通知/前台服务/后台保活未做：App 需在前台使用（Pad 优先版可接受）。
- 审批内联的「允许/拒绝」真机点击尚未实测（无真实待审批任务时未触发）。
- `approvalMode` 面板修改只对当前进程生效；`requireDesktopConfirm` 在当前 MVP 下回落桌面 UI。
- 审批上下文（命令/路径）尽力从会话事件补全；补不到时提示"信息不完整"。

## 5. 故障排查

| 现象 | 处理 |
|------|------|
| App 连不上 192.168.3.30:52490 | 确认同网段；防火墙放行 node.exe/52490；`netstat -ano | findstr 52490` 看监听 |
| 配对失败/过期 | 配对串/二维码 120s 过期，回面板刷新后重扫 |
| 连接被拒/掉线 | 设备被撤销会 401；设置里"解绑"后重新配对 |
| 证书/指纹变化 | 删除 `~/.dsh-desktop/dsh-remote/tls/` 后所有设备需重配（勿误删） |
| adb unauthorized | 见 2.2；或无线调试/手动安装 |
| 设置页仍看到会话列表（旧版） | 需要 v0.2.3+ |

## 6. 关键文件

- 插件：`plugins/dsh-remote/index.js`、`host/gateway/index.js`、`host/approval/bridge.js`、`host/adapters/qr.js`、`host/auth/`、`client.js`、`test/dev-client.mjs`
- App：`android/app/src/main/java/dev/dsh/remote/`（`AppViewModel.kt`、`net/RemoteClient.kt`、`net/Pinning.kt`、`security/DeviceKey.kt`、`ui/AppRoot.kt`、`ui/ChatPane.kt`、`ui/BoardPane.kt`）
- 协议：`docs/03-通信协议规范.md`；样例 `protocol/examples/flow.json`
