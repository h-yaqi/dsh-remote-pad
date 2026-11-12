# 独立评审报告（task-5）

> 评审快照：2026-11-09 22:55 CST，14 个文件；docs/05 在被评审期间重写过两次，以 22:51:13 版（594 行，sha256 BF52ACEA…）为准；其余文件 22:36–22:46 后未变。只读评审，未改任何文档。
> 验证手段：research/{transport,session-api,approval-ui}.md + 安装包 0.2.1-rc.2 实测类型（`dsh-api-gateway/lib/types/types.d.ts:9-27,131`、`dsh-client-connection/lib/types/rpc.d.ts:197-200`、`dsh-api-session-controller/lib/typert.remote-client.d.ts:50,83`、`dsh-api-session-controller/lib/types/types.d.ts:267-273,284-293`、`dsh-user-approval/lib/types/types.d.ts:55-71`）；全部相对链接可解析；`typertGateway.invoke({namespace,method,args,peer,signal})` 形状本身已核实无误。

## P0

- `docs/01-需求与范围.md:95` — D7 写“手机与桌面赛跑（race），先到先得，输家收到 dismiss”，与 `docs/02:136`、`docs/04:387`、`README.md:68`、`research/approval-ui.md:117-119` 直接冲突：先 `next()` 再自答不会给桌面 pending 发 cancel 帧，必留幽灵审批；且 D7 缺 45s — 改为“插件前置应答者先声明接管（不调 next()）再由手机应答；手机应答映射 allowed-once/rejected，超时/离线/异常一律 next()，abort 返回 cancelled；无 race、无输家 dismiss”，并补“45s 超时”，同步 `docs/05:503` 标题“与桌面赛跑”改为“手机优先与超时回落”。
- `docs/03-通信协议规范.md:82`（+ `docs/03:64,314,319`、`protocol/proto-v1.schema.json:33`、`docs/06:41,178`、`docs/05:401,461`）— 角色被定义为单一 enum，却写默认“operator+approver”、示例/配对返回 `role:"operator"`，导致默认配对设备无 `approval.answer`（核心审批功能失效） — 维持单值+累积语义，默认改为 `approver`（含 operator 全部动作）：03 §3.4 改“默认 `approver`（含 operator 全部动作）”，§10 两处示例与 06 T9/§12、05 的“operator + approver”全部改为 `approver`/`operator（若桌面降级）`。
- `docs/03:241`（+ `docs/03:96,192,331`、`protocol/proto-v1.schema.json:217`、`protocol/examples/flow.json:89`、`docs/05:99,100,147`）— delta 帧是否带 `seq` 三处互斥：§6.3 说“瞬时帧不带 seq”，§4/示例/schema 要求每个 `item` 必有 `seq`，Android 又要求 `item.seq` 严格递增 — 定案“entry 帧 `seq`=DSH `es` 必填且严格递增；delta 不带 `seq`”：schema 的 `item` 拆成 `itemEntry`（required seq）与 `itemDelta`（禁止 seq）两个 oneOf 分支，删 `docs/03:192,331` 和 `flow.json:89` 的 seq，`docs/05:99` 改为“entry.seq 严格递增；delta 无 seq”。
- `docs/03:25,29,314`（+ `docs/02:88-92`、`docs/04:276,439-441`、`docs/03:296` 写超时 20s、`docs/05:165`）— 配对流程三份文档不一致：manual 确认要求 `POST /v1/pair` 阻塞到桌面点击（最长 120s），但无配对超时定义且写超时 20s；03 端点表有 `/v1/pair/confirm` 而 04 §6.2（225-231）无此路由；03 §10 示例直接 200 返回 deviceId — 改为异步配对：`POST /v1/pair → 202 {pairingId,status:"pending"}`，新增 `GET /v1/pair/status?pairingId=`（或 WSS `pair.confirmed` 事件），确认只走 04 §12.1 面板路由并从 03 删除 `/v1/pair/confirm`（或明确它与面板路由二选一），同步 03 §10 与 02 §3.1 时序。

## P1

- `docs/04-桌面插件设计.md:303` — `session/list` 的 wire 参数列了 `{cursor?,limit?,query?,workspaceId?}`，但实测 `SessionListRequest` 只有 `cursor?`（`.../types.d.ts:267-273`），多传即 `gateway/input-invalid`，与 04 §5“必须与描述符完全一致”自相矛盾 — 改 `args:{_request:{cursor?}}`；limit/query/workspace/status 过滤与分页在插件内存完成（内容搜索本 profile 禁用）。
- `docs/03:150` — `session.create` 参数 `{workspaceId?,cwd?,preset?,title?}` 与实测 `SessionCreateRequest{workspaceId?,cwd?,sessionId?,agentPreset?}` 不符（无 `title`） — 改 `{workspaceId?,cwd?,agentPreset?}`；`title` 用创建后 `session.rename` 实现并在 04 §8 注明。
- `docs/02:51`（+ `README.md:16`、`docs/07:18`）— `ctx.connection.createPeer({kind:'owner'})` 形状错误，实测为 `createPeer({principal:{kind:'owner'},interactions:'none'|'answer'})`（`rpc.d.ts:197-200`），M0 0.1 会直接失败 — 三处统一改为 `ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })`（04:144 已正确，可作模板）。
- `docs/02:13,60` — 架构图边标“直接调用（owner 权限）”，且把 service 直调称为“未文档化的实现细节/降级”，与 §2.1:51/04 §5 的 `typertGateway` 主路径矛盾；research/session-api.md §0/§4.10 实际推荐 Host service 直调 — 图边改为“typertGateway.invoke/stream（owner Peer）”；文字改为“typertGateway 为主（描述符校验/ACL）；Host service 直调是文档化降级路径，`sessionController.prompt` 必须传非可选 AbortSignal”。
- `docs/04:395` — `shouldClaim` 首条 `approvalMode !== 'off'` 会让 `desktop-first` 也抢占请求，退化成 phone-first — 改为 `approvalMode === 'phone-first'`；desktop-first/off 一律立即 `next()`。
- `docs/04:301-315`（+ `docs/03:157`、`docs/02:205`）— 协议方法 `approval.pending` 在插件侧没有任何实现映射，且 02 §8 说重启后未决审批失效、03 说“供 App 启动补拉”，语义未定 — 在 bridge-approval 维护 `Map<callId,ApprovalView>`（claim 时写入、resolve/timeout 时删除），`approval.pending` 返回该 map；03 注明“仅当前插件进程内有效，桌面/插件重启后为空，App 以 `approval.resolved` 收尾”。
- `docs/04:301-315`（+ `docs/03:123`）— `workspace.list` 无 DSH 映射；DSH 只有 `workspace/follow`（`...workspace-controller/lib/typert.remote-client.d.ts:37`）与 Host 服务 `ctx.workspaceRegistry.list()` — 04 §8 增加一行 `workspace.list → ctx.workspaceRegistry.list()`（owner service）或 `workspace/follow` 快照，字段按 03 §5.2 归一化。
- `docs/05:3,476,577,578`（vs `docs/04:275`）— 05 仍写“docs/04 待写/不存在”，深链假设 `dshremote://pair?a=&p=&fp=&n=&c=&v=`，与 04 实际 `dshremote://pair?v=1&host=&port=&fp=&nonce=&code=&exp=` 字段完全不同，按 05 实现配对必失败 — 05 §8.3 改为 04 的完整载荷并校验 `v=1`；删除 §13 第 7/8 条（“docs/04 不存在”/QR 未定）并更新第 3 条过期表述。
- `docs/05:281,314` — `setAuthenticationRequired(true)` 不属于 `NotificationCompat.Builder`；Android 该能力在 `Notification.Action.Builder`（逐 action）上，API 31+/Android 12，而非“API 34+” — 改为对 allow/deny 两个 `NotificationCompat.Action.Builder(...).setAuthenticationRequired(true)`，`SDK_INT>=31` 分支启用，低版本保留“点通知开 App 再指纹”降级。
- `docs/05:185` — `setIsStrongBoxBacked()` 是 API 28 方法，却在 `minSdk 26` 下无条件调用；API 26/27 会 `NoSuchMethodError` — 改为 `val b = KeyGenParameterSpec.Builder(...); if (SDK_INT >= 28) b.setIsStrongBoxBacked(true)`，`StrongBoxUnavailableException` 的 catch 只放在 API 28 分支内。
- `docs/05:302-306,313` — 所有审批通知的 `PendingIntent.getBroadcast` 复用固定 requestCode 1/2 且带 `FLAG_UPDATE_CURRENT`；多个待审批并存时后建的会覆盖前一个 extras 里的 `approvalId/callId`，用户点“允许”可能答错审批 — requestCode 改为按审批唯一（如 `approvalId.hashCode()` 组合 decision，或给 Intent 加唯一 `setData(dshremote://approval/<id>/<decision>)`），并为每个审批分配唯一 notification id。
- `docs/05:228`（vs `docs/06:56,63`）— 05 说配对时从 `/v1/health` 取 `tls.sha256` 作为钉扎，这是 TOFU；06 明确“首次指纹来自二维码”，攻击者可在首次连接时冒充 — 明确信任锚顺序：优先二维码 `fp`（手动模式为用户逐字核对的指纹）→ 用该 pin 发起连接 → `/v1/health` 的 `tls.sha256` 必须与之相等，否则中止并可触发 CERT_CHANGED。
- `docs/05:229,552`（vs `docs/03:16`、`docs/06:92,182`）— 明文/insecure 策略三处不一致：05 只允许 debug 构建、release 拒绝；03 允许开发/受信网络 `allowInsecure`；06 允许用户显式勾选并标注 — 定一种：推荐“release 也可由用户显式开启 insecure，但二维码/面板标红 + 二次确认 + 仅 loopback/受信网络提示”，并让 03/05/06 同一措辞；若坚持 release 禁止，则删 03/06 的开关描述。
- `docs/02:106-108,143,203,213` — 02 使用了协议中不存在的方法/名字：`session.snapshot/entry/delta`（实为 `snapshot`/`item{kind:"delta"}`）、`session.resync{sinceSeq}`（实为 `session.open{sinceSeq}` + `RESYNC_REQUIRED`）、`server.restarting`（实为 `server.draining`）、`PromptPart{type:'file',receiptId}`（协议是 `{type:'blob',blobId,kind,name}`） — 按 03 改名（05 §13 第 2 条已记录但 02 未改，属必改项）。
- `docs/03:207-208`（vs `protocol/proto-v1.schema.json:74-96`、`protocol/examples/flow.json:74-75`）— `user`/`assistant` 条目被文档为 `message{id,blocks}`，但 schema 与 flow 用扁平 `blocks`（无 `message` 字段），两端实现按哪份都会与另一份 conformance 冲突 — 统一为扁平 `blocks` + 可选 `messageId`，改 03 §6.2 表；或 schema/flow 增加 `message` 对象（二选一，推荐前者改动更小）。
- `docs/04:195` — “对每个要用到的 (namespace,method) 做探测调用”对写方法有副作用（`session/prompt` 会真发消息、`cancel` 会真中断、`create` 会真建会话），启动探测不可接受 — 改为用 `ctx.typert.remotes.get/list` + `toJSONSchema()`（research/transport.md:208-212）或 `cordis_inspect` 做无副作用能力探测；只对只读方法做真实调用探测。
- `docs/06:129` — “迟到的手机结论返回 CONFLICT”在 03 中没有定义（03 §7 的 CONFLICT 只用于重复流/重复 open） — 在 03 §5.3/§7 补 `approval.answer` 已决语义：`409 CONFLICT {details:{reason:"already_resolved",by:"desktop|timeout"}}`，App 收到后按已处理收起并丢弃。
- `docs/07:98,107`（+ `docs/08:39`）— 把 schema 称为“帧/方法/事件的 JSON Schema（单一事实来源）”并据此双端代码生成，但 schema 无方法/参数/事件载荷定义（`m/p/r.d` 全是自由 object，`evt.d` 亦然），生成不出 RPC 类型 — 要么为 v1 全部方法参数与 8 类事件补 `$defs`（并纳入 conformance），要么把 07 §4/§8、08 D10 改为“帧语法 + 共享 DTO 生成；方法参数手写 + conformance 兜底”。
- `protocol/proto-v1.schema.json:191` — `res` 只 required `ok`，`{ok:true}` 无 `r`、`{ok:false}` 无 `e` 都合法，与 03 §4 语义“`r` 或 `e`”不符 — 加条件：`if ok=true then required r`，`else required e`（allOf/if-then）。
- `docs/01:66`（+ `docs/04:95`、`docs/08:32`、`protocol/proto-v1.schema.json:122`）— 审批模式命名与枚举不一致：01 §3.2“镜像/手机优先/桌面仅确认”、04 配置 `phone-first|desktop-first|off`、08 D3“手机优先/桌面优先/关闭”、协议/ schema 只有 `phone-first|desktop-first` — 全库统一为 `phone-first|desktop-first|off`（写进 03 §3.4/§6.4 与 schema），把“镜像模式”标为 v2 或删除；`approval.request.mode` 只发 phone-first。

## P2

- `protocol/proto-v1.schema.json:74-96` — `sessionEntry` 要求 `es`（DSH seq），但插件合成的 `status`/`notice` 条目没有 DSH event seq（03:216-217） — `es` 改为可选，或为合成事件分配单调本地序号并在 03 说明。
- `protocol/proto-v1.schema.json:47-73` — `sessionSummary` 缺 03 §5.2 的 `unreadHint`（03:135），`additionalProperties:true` 虽放行但代码生成会丢字段 — 补 `"unreadHint":{"type":"boolean"}`。
- `protocol/proto-v1.schema.json:192` — `evt.d` 是无约束 object，8 类事件（03 §6.4）的必填字段完全不被校验 — 按 `ev` 做 oneOf 分支，至少覆盖 approval.request/approval.resolved/question.request/server.draining。
- `docs/03:174`（vs `docs/03:271-288`）— 使用了 `TOO_LARGE` 错误码（§5.4、schema:16），但 §7 错误表没有该行 — 在 §7 增补 `TOO_LARGE | 413 | 上传/帧超限 | 不重试，提示压缩`。
- `docs/03:102`（vs `docs/03:295-297`、`docs/04:176`）— 一元请求 30s 与读 15s/写 20s/流 10s 并存，04 适配层又统一用 30s，未说明哪层生效 — 明确“03 §4 是服务端处理上限，§8 是客户端等待超时；网关 invoke 超时应取客户端值”，并把 04:176 改为 15s/20s 分档。
- `docs/05:544` — `ImageDecoder` 是 API 28，低于 minSdk 26 — 26/27 走 `BitmapFactory` 采样分支，或把 minSdk 提到 28。
- `docs/05:573` — §13 第 3 条⑧称“ApprovalView/QuestionView 正式 schema 缺失”，但 schema 已有 `$defs.approvalView`/`questionView`（schema:111-165） — 删除该条或改为“schema 已定义，但 03 正文未给出字段表”。
- `docs/05:115` — 注释称方法名与 03 §5/§6“一一对应”，但接口缺 `workspace.list`/`device.*`/`audit.list`/`model.catalog`/`preset.list`，而 §8 设置/设备/审计/新建会话/模型选择都依赖它们 — 补齐接口或在注释限定为“MVP 子集，v1 追加”。
- `docs/06:36`（vs `docs/06:54`）— T4 写 nonce 128-bit，§3.1 写 24 字节（192-bit） — T4 改为 192-bit。
- `docs/06:95`（vs `docs/05:215-224`）— 06 要求 TrustManager“必须校验证书有效期与 EKU”，05 的 `SpkiTrustManager` 只 `checkValidity()`，未查 EKU serverAuth — 在 05 的实现里补 EKU 检查，或删 06 的 EKU 要求。
- `docs/03:289`（vs `docs/04:199-211`）— 03 的 DSH 错误映射缺 `gateway/bad-request`、`gateway/method-unavailable`、`gateway/uplink-overflow`，04 已扩展 — 合并到 03 单一映射表。
- `docs/03:249`（vs `docs/03:267`、`docs/03:335`、`flow.json:106`）— §6.4 `approval.request.context` 字段表未列 `enriched`/`cwd`/`approvalPolicy`，而 §6.5/示例/flow 都在用 — 补进 §6.4 字段表。
- `docs/04:288-295` — `ACTION_OF`/ROLE_ACTIONS 没有为 `session.rename` 和 `/v1/upload`（写 blob）定义 action，任何角色校验都会落空 — 定义 `session.write`（operator）与 `blob.write`（operator，或并入 `session.prompt`），并写入 03 §3.4 与 schema action enum。
- `docs/02:175,217` — “单机 10 台设备”与 04:119 `maxDevices: 8`、07 测试矩阵“上限 8”矛盾；`±5min` 与 03/04/06 的 `±300s` 单位不一 — 统一为 8 台与 `±300s`。
- `docs/01:105,89` + `docs/03:306` — 验收写“Agent 收到 `denied`”，DSH outcome 实为 `rejected`；`见 02 §7` 应指 02 §4（高级模式）；`见 04 §9` 应为 04 §13 — 分别改 `rejected`、`02 §4`、`04 §13`。
- `docs/07:3`（vs `docs/07:88`、M0–M4 表）— 称单人全职“4 周 MVP”“14 周 ≈70 人日”，但 M0–M4 工作量已约 50 人日（单人≈10 周） — 改为“2 人并行约 5–6 周，单人约 10 周”，或下调 M1–M4 范围。
- `docs/04:484,257` — `/v1/health` 的 `degraded:true` 未在 03 §2 的 health 响应中定义；`close(4409/4408/4429)` 也未在 03 §4/§7 出现 — 在 03 补 health 字段与 close code 表，或从 04 删除。
- `protocol/examples/flow.json:2` — 声称“Mirrors docs/03 section 10”，但 `ready.caps`（4 个 vs 2 个）与 snapshot 的 `pending` 与 03 §10 不一致 — 改为“superset of docs/03 §10”，或让两份示例逐字段一致。
- `README.md:15` — “`/api` 与 `/api/remote.mux` 只服务浏览器”与同段 `/connect` 换 owner API Peer 自相矛盾（research/transport.md:35-39 明确 API Peer 走同一 `/api`） — 改为“`/api` 只服务本机浏览器与 `/connect` 换来的 owner API Peer，均需 loopback/trustedHost 与 cookie”。
- `docs/04:352` — `sessionData` 不是任何 DSH 服务名 — 改为 `ctx.sessionQuery.readSession(id)` / `listEvents`（或 `session/page`）。

## Verdict

包**尚未 implementation-ready**：结构完整、事实引用总体扎实（`typertGateway.invoke` 形状、`_request` 参数名、审批 waterfall 语义均与安装包实测一致，链接全部可解析，52490/45s/120s/4 流/1MiB/10MiB×3/±300s 等硬数字基本一致），但存在 4 个会让双端实现分叉或直接跑不通的 P0：
1) docs/01 D7 的“手机与桌面 race”与 02/04/research 的“先接管再答、超时 next()”冲突，按 01 实现必留幽灵审批；
2) 角色单值 enum vs 默认“operator+approver”，默认配对设备无法审批；
3) delta 帧 `seq` 在 03 正文/schema/flow/05 四处互斥，流契约无法通过 conformance；
4) 配对 manual 确认与 `POST /v1/pair` 同步返回、20s 超时、`/v1/pair/confirm` 路由三处矛盾，首次配对即可能失败。
先修 P0 与 P1 中“协议字段/方法名错误”（session/list 参数、session/create 字段、02 伪方法名、QR 载荷），再改 Android 三条（StrongBox、通知权限 API、PendingIntent 串扰），之后可进入 M0；建议 M0 spike 前先冻结 proto-v1 一份无矛盾的 schema + 示例。
