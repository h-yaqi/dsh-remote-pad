# 评审问题修复记录（task-5 → 修订）

> 输入：`research/review-report.md`（4 P0 / 20 P1 / 20 P2）。以下是逐项处置。文档已就地修订，未保留旧版本（工作区无 git）。

## P0（全部已修）

| P0 | 问题 | 修复 |
|----|------|------|
| 1 | 01 D7 写"手机与桌面赛跑"，与 02/04/research 的"先接管再答、超时 next()"冲突 | 重写 01 D7：前置应答者先声明接管、手机优先、45s 超时/离线/异常 `next()` 回落、abort→cancelled、明确"不做 race"；05 §9.3 标题与内容同步改为"超时回落" |
| 2 | 角色单值 enum 与"默认 operator+approver"矛盾，默认配对设备无审批权 | 全库统一为单值累积角色，默认 `approver`（含 operator 全部动作）：03 §3.4、01 D6 表、06 T9/§12、05 设置线框、04 ROLE_ACTIONS |
| 3 | delta 帧 seq 在 03 正文/schema/flow/05 四处互斥 | 定案：entry 帧带 `seq`（=DSH `es`）且严格递增；delta 帧无 `seq`、按到达顺序。03 §4/§6.1/§6.3、schema 拆成 `itemEntry`/`itemDelta`、flow 删除 delta 的 seq、05 §3.3/§4.2 同步 |
| 4 | 配对 manual 确认与 `POST /v1/pair` 同步返回矛盾，`/v1/pair/confirm` 无归属 | 改为异步：`POST /v1/pair → 202 {pairingId,pending}` + `GET /v1/pair/status` 轮询；桌面确认走面板内部路由（04 §12.1）。03 §2/§3.1/§10、02 §3.1 时序、04 §6.2/§7.1、05 §4.1/§8.3 同步 |

## P1（全部已修）

- `session/list` 只接受 `{_request:{cursor?}}`（04 §8），limit/query/workspaceId 在插件内存过滤；`query` 仅标题/工作区名（03 §5.2）。
- `session/create` 参数改为 `{workspaceId?,cwd?,agentPreset?}`，标题用 `session.rename`（03 §5.3、04 §8、05 接口）。
- `createPeer` 形状统一为 `{principal:{kind:'owner'},interactions:'none'}`（02 §2.1、README §1、07 M0）。
- 02 §2.1 与 04 §5 统一"typertGateway 为主、service 直调为降级"；`inject` 只要求 `connection`（04 §4）。
- `shouldClaim` 仅在 `approvalMode==='phone-first'` 时接管；新增 `observe`/`off` 语义（04 §10.2、01/03/08 同步三态）。
- `approval.pending` 语义：`pending` map 进程内有效，重启后为空（04 §10.2、03 §5.3/§12）。
- `workspace.list` 映射到 `ctx.workspaceRegistry.list()` / `workspace/follow` 快照（04 §8）。
- 05：§13 的"docs/04 不存在/QR 未定义"整段替换为"已解决"清单；深链字段改为 04 §7.1 的完整载荷；删除不存在的 §9.7 引用。
- 05 三条 Android 实现级 bug：StrongBox 按 API 28 分支；`setAuthenticationRequired` 放到 API 31+ 的平台 Action；PendingIntent requestCode 与 notification id 按审批唯一。
- 05 TOFU 顺序明确：二维码 `fp` 为唯一信任锚，`/v1/health.tls.sha256` 只做一致性校验；insecure 策略在 03/05/06 统一（默认关，release 需显式开启+二次确认）。
- 05 信任链：TrustManager 增加有效期 + EKU serverAuth 校验（06 §5 的要求）。
- 04 能力探测改为无副作用：`ctx.typert.remotes.get/list` + `toJSONSchema()`，只对只读方法做真实调用。
- 03 超时语义：30s 是服务端处理上限，15s/20s 是客户端超时（03 §4/§8）。
- 03 错误表补 `TOO_LARGE`、`CONFLICT.already_resolved`、`gateway/bad-request`/`method-unavailable`/`uplink-overflow` 映射。
- 03 §6.4 `approval.request.context` 增加 `enriched/cwd/approvalPolicy` 等正式字段。
- 04 角色动作补 `session.write`/`blob.write`（03 §3.4 与 schema 同步）。
- 02 "10 台设备"→8、"±5min"→±300s；README `/api` 表述澄清。
- 07/08 的 schema 定位改为"帧文法 + 共享 DTO 生成，方法参数手写 + conformance"；07 周期改为"2 人 6–7 周 / 单人约 3 个月"。
- 05 §4.1 接口注明 v0.1 子集、随里程碑补齐（workspace/device/audit/model/preset/page）。

## P2（已修）

schema `res` 增加 `r`/`e` 条件必填；`sessionEntry.es` 对合成条目可缺省；`sessionSummary.unreadHint`；`evt.d` 按 `ev` 分支约束 approval/question/session.summary；flow 描述改为"extends 03 §10"；04 `sessionData`→`ctx.sessionQuery`；02 `server.restarting`→`server.draining`；01 `denied`→`rejected`；05 `ImageDecoder` 26/27 回退；`device.self.actions` 措辞；04 关闭码补 4409。

## 结论

评审指出的 4 个 P0 全部消除；P1 全部按建议修正或等价处理；P2 修正影响实现一致性的项。剩余不确定项已显式标注为 M0 spike 验证点（`typertGateway` 参数名、waterfall `global` 选项、`session/list` 分页语义、Android 冷启动 8s 预算）。
