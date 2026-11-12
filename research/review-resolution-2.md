# 第二轮评审修复记录（task-6 → 修订）

> 输入：`research/ui-review.md`（3 P0 / P1 / P2，针对 09 SOLID + 10 自适应及集成改动）。文档已就地修订。

## P0（全部已修）

| P0 | 问题 | 修复 |
|----|------|------|
| 1 | `host/ports.js` 用 TS `export interface`，但插件是纯 ESM JS、无构建步骤 | 09 §4 改为 **JSDoc `@typedef` + `// @ts-check`**，`export {}` 零运行时导出；usecase **不 import** 端口，而是由组合根注入端口对象（运行时边界也成立） |
| 2 | `apply()` 未创建 usecase/方法表/映射表/策略，OCP 装配链断裂 | 04 §4 重写组合根：`createMethodRegistry` + `registerSessionMethods/registerAdminMethods` + `createEntryMappers` + `createStrategy` + `adapters/session-api|workspace-api|blob-store`，并传入 `createGateway({methods,…})`；04 §6.2 补分发伪代码 |
| 3 | 手机横屏按文档自身 density 是 880dp=Expanded，却被写成 compact/Medium；`isTablet` 会误判 | 10 §1/§2 重写：横屏 = 宽度 Expanded + 高度 Compact；新增 `layoutMode()`（SINGLE / LIST_DETAIL / THREE_PANE），高度类参与判定；三栏仅 `widthDp≥1100 且高度非 Compact`；§3–§5/§12/§14 同步 |

## P1（全部已修）

- 端口数量统一为 **10**（09 §4 权威表；02/04 只引用）。
- 补 `adapters/session-api.js`、`workspace-api.js`、`blob-store.js`；04 §8 的 `ctx.workspaceRegistry`/`ctx.fileUploads` 改为经适配器。
- invoker 文件统一为 `adapters/invoker.js`（typert 默认、direct 降级同文件同契约）；删除 `typert-invoker.js`/`direct-invoker.js` 两套命名。
- 审批模式统一 `phone-first | observe | off`；04 §10.2 改为 `createStrategy(...).shouldClaim/decide`，不再内联 if/else；02 面板策略文案同步。
- 架构守护可执行化：模块边界交 Gradle `dependency-analysis`，Konsist 只做包级 import/命名；插件用 `no-restricted-syntax` 禁 `ctx` + `madge --circular`；07 增加插件 CI job 与 M1 任务。
- `core:network` 依赖修正为 `core:security + core:model`（09 与 05 一致）。
- fontScale 降级规则改为显式 `fontScale ≥ 1.5 → 字号密度档 + 支持面板默认收起`（不再用"宽度/缩放"伪算法）。
- Medium 覆盖：10 §5 每屏表增加"手机横屏/分屏"列；删除 `RightSideSheet`/`Table` 等非 Compose 组件名，改为 `ModalBottomSheet`/内嵌 pane/`LazyColumn + Row`。
- 高度类参与 pane 判定（Pad2 上下分屏 → LIST_DETAIL），§12/§14 增加分屏用例。
- §14 补齐 Pairing（键盘路径）/Question/Settings/Devices/Audit/Blocked/offline-outbox/平板锁屏凭据 验收，并区分手机竖屏、手机横屏、Pad2 竖屏/横屏。
- 旧命名清理：09 的 `bridge-*`/`event-pump`，07 的 `host/bridge-approval.js`，02 的 `usecases` 描述。
- 07 工期：87 人日、双人 ≈9 周；测试矩阵补 API 26 冒烟与 16KB page。
- 08 开放决策改名为 **OD-1…OD-12**（与 01 的 D1–D12 区分），ADR/R2 引用同步；R17 链接改到 10 §14。
- 设备事实修正：Pad2 比例 **7:5**、**六扬声器**、后摄 13MP+2MP 微距；X200 460ppi 标注"按 6.31" 计算"。
- 05 增加 material3-adaptive 依赖行与 `@OptIn` 提示；10 §4 给出 artifact 与三 pane 版本注意事项（extraPane，verify）。

## P2（已修）

- 注册表改为组合根创建的实例（`createMethodRegistry`/`createEntryMappers`），避免 Loader 重载重复注册。
- 09 §6 不再重复接口签名，明确"以 05 §4.1 为准"，只保留依赖关系。
- README 04 描述更新为 ports/adapters/usecases；目标设备 dp 改为"405/880 与 984/1400，实测为准"。
- 10 §7 修正 `configChanges` 表述（不声明、Activity 可重建、状态放 ViewModel），删除无效的 `android:minWidth`。
- 10 §9 明确 `THREE_PANE_MIN_WIDTH_DP` 为 `:core:adaptive` 唯一常量并标注实测依据。

## 结论

3 个 P0 全部消除；P1/P2 按建议修正。剩余 `(verify)` 项（adaptive 三 pane 版本、Pad2 16KB page、OriginOS 兼容模式与锁屏凭据、vivo 后台行为）已明确标注为 M0/M2 的实测点，不阻塞设计评审。

**仍未实现**：本文档是设计，不含代码；M0 六项验证（07 §2）是进入实现的前置门槛。
