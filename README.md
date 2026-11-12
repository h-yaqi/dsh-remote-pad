# DSH 手机遥控器 · 完整设计

> 给运行中的 DSH 桌面端配一个 Android 遥控端：**看得到 Agent 在干什么，批准它要干的高危操作，随时打断或追加指令**——人不在电脑前也能接管。

本目录是一套**可直接开工的完整设计**：从 DSH 内部接口的实测结论，到通信协议、桌面插件、Android App、安全模型与实施计划。没有实现代码，但每个接口、状态、失败路径都已定到可编码的粒度。

---

## 1. 为什么这么做

DSH 桌面端 = Host 进程 + 本地 Web GUI（`http://127.0.0.1:<port>`），Agent 长时间跑任务、频繁请求审批。人一离开电脑，就同时失去**观察**和**裁决**能力；而审批恰恰是 Agent 最容易卡住的地方。

已有的 DSH 机制（实测，见 [`research/`](research/)）：

- **没有**任何对外的远程客户端协议：`/api` 与 `/api/remote.mux` 只服务本机浏览器，以及用 `/connect?token=…` 换来的 **owner** API Peer；而那个 token 是每次启动打印的、Desktop 以 `--port 0 --no-open` 启动、端口随机且仅回环，手机上拿不到也不该拿。
- 外部客户端唯一被支持的接入方式是**在 Host 里装一个插件**，用 `ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })` 拿到 owner Peer，再经 `ctx.typertGateway.invoke/stream` 调 DSH 能力，并自带一套认证与传输。
- 审批/提问是 `approval/request` / `user-questions/request` 两个 **waterfall**；插件可以作为前置应答者替手机接单；**请求不带工具参数**，必须自己补上下文。
- 没有任何配对、二维码、推送；通知/唤醒只能由插件自己提供。

所以产品形态是：**桌面插件（Host + 设置面板）+ Android App + 一套版本化的 `/v1` 协议**。手机永远是"受限遥控器"，不是 DSH 的 owner。

> **实现版（已跑通，2026-11-12）**：桌面插件 `plugins/dsh-remote` 已安装并监听 `192.168.3.30:52490`；Pad APK `dsh-remote-pad-debug.apk` 已装到 vivo Pad2（**v0.2.3**）并完成配对/会话/转录/分页/横竖屏自适应验证；v0.2.0 追加**二维码配对**，v0.2.1 修复**聊天自动贴底**与**键盘布局跳变**，v0.2.2 **取消独立审批栏（审批内联）**并**颜色标记会话状态**，v0.2.3 **设置页独占内容区**。安装与使用见 [IMPLEMENTATION.md](IMPLEMENTATION.md)，真机截图见 [docs/screenshots](docs/screenshots/)。

## 2. 设计地图

| 文档 | 内容 | 适合谁读 |
|------|------|----------|
| [01 需求与范围](docs/01-需求与范围.md) | 目标、场景、T0–T3 能力分层、MVP/v1/v2 范围、D1–D12 决策、双端与架构验收标准 | 所有人先读 |
| [02 总体架构](docs/02-总体架构.md) | 组件全景、职责、五条关键数据流、为什么自建网关、并发/存储/部署/失败矩阵 | 架构/后端 |
| [03 通信协议规范](docs/03-通信协议规范.md) | `proto:1`：端点、设备签名、帧格式、方法、事件、错误码、幂等/重试、完整示例 | 两端实现者（契约） |
| [04 桌面插件设计](docs/04-桌面插件设计.md) | 包结构（ports/adapters/usecases）、网关/WS/TLS、认证、事件泵、审批策略、面板、测试 | 桌面插件开发 |
| [05 Android 应用设计](docs/05-Android应用设计.md) | 技术选型、模块、UDF 状态、协议客户端、Room、通知/FGS、UI 线框、测试、CI | Android 开发 |
| [06 安全与配对设计](docs/06-安全与配对设计.md) | 威胁模型 T1–T14、配对熵、密钥生命周期、TLS 固定、授权、审计、红队演练 | 安全/评审 |
| [07 实施路线与里程碑](docs/07-实施路线与里程碑.md) | M0 验证 → M1–M5、工作量（≈87 人日）、仓库结构、测试矩阵、发布 | 项目管理 |
| [08 风险与开放决策](docs/08-风险与开放决策.md) | R1–R17 风险、OD-1–OD-12 开放决策、ADR 索引、已知限制 | 决策者 |
| [09 SOLID 架构与扩展点](docs/09-SOLID架构与扩展点.md) | 变化源分析、端口—适配器、方法/事件/模式注册表、接口拆分、架构守护、扩展点速查 | 架构/两端开发 |
| [10 多端自适应设计](docs/10-多端自适应设计.md) | X200 Pro mini / Pad2 尺寸基线、断点、三档布局、每屏适配、键盘/触控笔/分屏、vivo 专项、双端验收 | Android/设计 |
| [`research/`](research/) | 三份实测调研（transport / session-api / approval-ui），带 `file:line` 引用 | 想核对依据的人 |
| [`protocol/`](protocol/) | `proto-v1.schema.json` + 示例帧，供双端 conformance 测试 | 实现者 |

## 3. 系统一览

```
┌──────────────┐   WSS(TLS, 设备签名)   ┌──────────────────────────────┐
│ Android App  │ ─────────────────────► │ @local/dsh-remote（桌面插件） │
│ Compose/Room │ ◄── 事件/流/审批 ───── │  /v1 协议 + 配对 + 审批桥     │
└──────────────┘    LAN / VPN           └──────────────┬───────────────┘
                                                       │ owner Peer
                                                       │ typertGateway.invoke/stream
                                                       ▼
                                          ┌──────────────────────────┐
                                          │ DSH Host（唯一事实来源）  │
                                          │ sessions · approval · …  │
                                          └──────────────────────────┘
```

- 插件**独立监听 `52490`**（默认主 LAN 网卡 + 自签 TLS + SPKI 固定），不动 Web GUI 的绑定。
- 手机用 **P-256 设备密钥**（Android Keystore，不可导出）通过**挑战签名**认证，没有长期 bearer token。
- 审批：插件注册 `approval/request` 前置应答者 → 广播给在线 approver 手机 → 手机先答则 `allowed-once/rejected`，超时/离线则 `next()` 回落桌面。
- 事件：持久事件按 DSH `seq` 可回补，瞬时 token 合帧推送，断线不丢不重。

## 4. 关键决策（详见 01 §4）

| # | 决策 | 结论 |
|---|------|------|
| D1 | App 接入方式 | 插件自有稳定协议 `/v1`，不复用内部 Typert RPC |
| D2 | 网络 | 默认 LAN 直连；远程用 Tailscale/WireGuard；云中继是 v2 可选 |
| D3 | 监听 | 插件自带独立 TLS 监听，固定端口 52490 |
| D4 | 传输 | 单条 WSS（JSON 帧多路复用）+ HTTPS 上传 |
| D5 | 身份 | 设备 P-256 密钥 + 挑战签名；无长期 token |
| D6 | 授权 | viewer/operator/approver/admin + 动作级校验 + 可选桌面二次确认 |
| D7 | 审批 | 手机优先 + 45s 超时回落桌面（不双答、不留幽灵面板） |
| D8 | 后台 | v0.1 前台服务持久连接；v1 加通知动作；v2 可选 FCM 中继 |
| D9 | 桌面 UI | `settings.section` 配对面板（二维码/设备/审计/策略） |
| D10 | 数据 | 正文默认不出桌面；App 缓存加密；中继只见信封（v2） |
| D11 | 架构原则 | **SOLID + 端口—适配器**：变化源隔离，注册式扩展，CI 边界门禁（[09](docs/09-SOLID架构与扩展点.md)） |
| D12 | UI 自适应 | **同一套业务/ViewModel，按 `WindowSizeClass` 三档布局**：手机单列、平板列表-详情/三栏（[10](docs/10-多端自适应设计.md)） |

## 5. 我核实过的 DSH 事实（摘要）

全部有 `file:line` 出处，见 [`research/`](research/)：

- 外部接入：只有 `/api`（浏览器 cookie / `/connect` 的 owner API cookie）+ `/api/remote.mux`；SDK/ACP 是 stdio，不能附加到运行中的 Host。
- Desktop 启动：`node <dsh>/lib/bin.js web --port 0 --no-open`，端口随机、仅回环、token 只在 stdout → 手机无法直连 GUI。
- 插件侧能力：`ctx.connection.createPeer`、`ctx.typertGateway.invoke/stream({namespace,method,args,peer,signal})`、`ctx.on('session/event'|'agent/assistant-stream'|'agent/status'|…)`、`ctx.sessionQuery`、`ctx.fileUploads`、`ctx.attachments`。
- 审批：`approval/request` waterfall，请求 `{agent,toolName,callId?,reason?,displayReason?,signal?}`，**无超时、无参数**，返回 `allowed-once|rejected|cancelled|unavailable`；非 owner Peer 收不到也答不了，Host 插件可以。
- 问题：`user-questions/request` waterfall；`userQuestions/answer` + `attachWait`。
- 会话：`session/follow`（snapshot+事件+assistant-stream）、`session/page`、`session/prompt`（`requestId` 幂等）、`session/cancel`、`session/updateQueue`、`session/selectModel`、`session/create`。
- 限制：本 profile 的 SQLite 内容搜索未启用（只能搜标题）；`FileAttachmentRef` 无字节下载；token 流不重放。

## 6. 建议的开工顺序

1. 读 01 → 02 → 03（协议是契约）。
2. 做 **M0 验证**（[07 §2](docs/07-实施路线与里程碑.md)）：`typertGateway.invoke/stream`、审批 waterfall、自签 TLS、最小 WS 四个 spike，1 周内出结论。
3. 按 M1（插件骨架）→ M2（配对）→ M3（会话/聊天）→ M4（审批）→ M5（打磨）推进，每步以真机端到端验收。
4. M1 同时落地端口/适配器与架构边界 lint（[09 §10](docs/09-SOLID架构与扩展点.md)）；M3 起按手机/平板双档验收（[10](docs/10-多端自适应设计.md)）。
5. 先侧载分发，Play 商店与云中继等 OD-1/OD-9 拍板后再做。

**目标设备**：vivo X200 Pro mini（6.31"，2640×1216，竖屏约 405 dp → compact、横屏约 880 dp 但高度 compact → 列表-详情，Android 15/OriginOS 5）与 vivo Pad2（12.1"，2800×1968（7:5），竖屏约 984 dp、横屏约 1400 dp → 列表情景/三栏，Android 13/OriginOS 3，Pencil2 + 键盘）。策略：**同一套 ViewModel/数据层，按 `WindowSizeClass` 切换 SINGLE / LIST_DETAIL / THREE_PANE**，不做平板专用业务逻辑；dp 为密度估算，实测 `wm size/density` 为准。细节见 [10](docs/10-多端自适应设计.md)。

## 7. 尚未拍板（[08 §2](docs/08-风险与开放决策.md)）

分发方式（侧载/Play）、是否需要公网中继、审批默认模式、T3 边界（文件写/终端）、是否多桌面、是否先做"手机当 owner 浏览器"Demo、推送方案、协议是否代码生成。未定项均按 08 的推荐默认设计。

## 8. 目录

```
docs/        10 篇设计文档（01–08 + 09 SOLID + 10 多端自适应）
research/    3 份带引用的实测笔记（transport / session-api / approval-ui）+ 评审与修复记录
protocol/    proto-v1 JSON Schema + 示例帧
```
