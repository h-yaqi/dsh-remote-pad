# 09 · SOLID 架构原则与扩展点

> [02](02-总体架构.md)/[04](04-桌面插件设计.md)/[05](05-Android应用设计.md) 给的是"怎么拆"，本文回答"为什么这样拆、边界靠什么保证、加东西时改哪里"。原则服务于**变化源的隔离**，不是教条：每个抽象都必须对应一个真实的变化原因，否则就是过度设计。

## 1. 变化源分析（先决定边界）

| # | 变化源 | 变化频率 | 应该被隔离在 | 不应波及 |
|---|--------|----------|--------------|----------|
| V1 | DSH 内部接口（`typertGateway` 参数、事件载荷、approval 形状） | 随 DSH 版本 | 插件 `host/adapters/*` | 协议、Android |
| V2 | 移动协议演进（`proto` 增字段/方法） | 慢 | `docs/03` + 两端 codec | 业务 use-case |
| V3 | UI 形态（手机/平板/分屏/横竖屏） | 中 | Android `:core:adaptive` + `:feature:*` 布局层 | 协议、数据层 |
| V4 | 安全策略（角色、审批模式、超时） | 中 | 插件策略对象 + 协议字段 | UI 布局 |
| V5 | 存储/传输实现（TLS、WS、Room、JSONL） | 低 | 适配器 | 领域接口 |
| V6 | 新增能力（终端、文件写、任务看板） | 中 | 新 use-case + 新协议方法 + 新 feature | 既有模块 |

**结论**：插件内部按"变化原因"分成 `auth / gateway / usecases / events / approval / audit / panel`；Android 按"能力域"分 feature、按"层"分 core。两边都用**端口—适配器**把 V1/V5 挡在边界外。

## 2. 原则 → 设计决策映射

| 原则 | 本设计中的落点 | 反例（明确禁止） |
|------|----------------|------------------|
| **SRP** | 插件：`auth`（身份）/`gateway`（传输）/`usecases`（每个能力一个文件）/`events`（聚合）/`approval`（裁决）/`adapters`（DSH 与文件）/`panel-api`（桌面数据）。Android：ViewModel 只编排、Repository 只聚合、Gateway 只协议、Mapper 只转换 | 在 `gateway/` 里写 DSH 调用；在 ViewModel 里 `new OkHttpClient()` + 解析 JSON + 写 Room |
| **OCP** | 协议方法表、事件映射表、审批模式 Strategy、导航目的地表全部**注册式**；新增不需要改分发器 | `switch (method)` / `switch (event.type)` 在 5 个文件里各写一遍 |
| **LSP** | 角色是**累积能力**（viewer ⊂ operator ⊂ approver ⊂ admin）；`RemoteInvoker` 的 typert/direct 两种实现遵守同一错误契约；`DeviceRegistry` 的文件/内存实现可互换 | 直连 service 模式返回不同错误码，导致 App 走不同分支；`admin` 少了 `operator` 的动作 |
| **ISP** | Android `WssGateway` 按能力拆成 7 个窄接口（SessionRead/SessionWrite/Approval/Question/Admin/Blob/EventStream）；插件 10 个端口；每个消费者只依赖自己用到的接口 | 一个 30 方法的胖接口被所有 ViewModel 注入；测试替身被迫实现全部方法 |
| **DIP** | UI → 领域接口 ← 数据适配器；usecase → 注入的端口对象 ← DSH/Cordis 适配器；组合根分别在各端唯一 | feature 直接依赖 `WssGateway` 具体类；usecase 直接 `import` `ctx.typertGateway` |
| **稳定依赖** | `core:model`（DTO）零依赖；`core:network` 只依赖 `core:security` + `core:model`；UI/feature 不直接 import OkHttp/Keystore | model 反过来依赖 network；DTO 引用 OkHttp 类型 |
| **无环依赖** | Android：Gradle `dependency-analysis` + 自定义 task；插件：`madge --circular` + `import/no-restricted-paths` | feature 之间互相引用；`usecases` 反向依赖 `gateway` |
| **组合优于继承** | 全部用接口 + 委托；无业务基类（只有 Compose 的 `Modifier` 组合） | `BaseViewModel`/`BaseFragment` 继承挂工具方法 |
| **YAGNI** | 只有"2 个实现 + 测试替身"才抽接口；协议不预设 v2 字段；`direct` invoker 只是 M0 失败时的降级，不进默认路径 | 为不存在的"多协议"预先做抽象层 |

## 3. 端口—适配器（两端同一张图）

```
Desktop 插件（Host 进程）                         Android App
┌─────────────────────────────────────┐         ┌─────────────────────────────────────┐
│ panel-api ──► usecases ──► ports*   │         │ Compose UI ──► ViewModel ──► ports  │
│                    ▲                │         │                     ▲               │
│        ┌───────────┴──────────┐     │         │        ┌────────────┴─────────┐     │
│        │ SessionReader/Writer │     │         │        │ SessionReadApi/…     │     │
│        │ ApprovalSeam/Question│     │         │        │ ApprovalApi/AdminApi │     │
│        │ EventSource/BlobStore│     │         │        │ EventStream/BlobApi  │     │
│        │ DeviceRegistry/Audit │     │         │        └────────────┬─────────┘     │
│        └───────────▲──────────┘     │         │                     │               │
│   adapters:        │                │         │   adapters:         │               │
│  invoker.js ───────┘                │         │  WssGateway ────────┘               │
│  session-api / cordis-events        │         │  FakeGateway (test)                 │
│  approval-waterfall / json-device   │         │  KeystoreSigner / SpkiTrustManager  │
└─────────────────────────────────────┘         └─────────────────────────────────────┘
* ports 是注入给 usecase 工厂的对象（运行时只是普通对象），类型由 JSDoc 校验。
```

- 适配器是**唯一**知道 DSH/OkHttp/Room/Keystore 细节的地方。
- 组合根（composition root）：插件 `index.js` 的 `apply()`；Android Hilt `@Module`。只有组合根可以 `new` 具体实现。
- **usecase 不 import 任何实现**，而是由组合根把端口对象作为参数注入（`createPrompt({ invoker, audit })`）——这样"边界"在运行时也是真的，不依赖 import 图。

## 4. 插件侧端口（`host/ports.js`，JSDoc 类型，零运行时依赖）

插件是**纯 ESM JS**（`"type":"module"`，无构建步骤），所以端口文件不能写 TypeScript 接口。做法：JSDoc `@typedef` + `// @ts-check`，供编辑器/`tsc --noEmit` 检查，运行时文件无导出值。

```js
// host/ports.js —— 无运行时导出，仅类型；usecases 用 // @ts-check 引用
/**
 * @typedef {object} RemoteInvoker
 * @property {(ns: string, method: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>} invoke
 * @property {(ns: string, method: string, args: Record<string, unknown>, signal?: AbortSignal) => AsyncIterable<unknown>} stream
 *
 * @typedef {object} SessionReader
 * @property {(cursor?: string) => Promise<object[]>} list
 * @property {(sessionId: string) => Promise<object>} get
 * @property {(sessionId: string, beforeSeq: number, maxMessages: number) => Promise<object>} page
 *
 * @typedef {object} SessionWriter
 * @property {(request: object) => Promise<void>} prompt
 * @property {(sessionId: string) => Promise<void>} cancel
 * @property {(request: object) => Promise<void>} updateQueue
 * @property {(request: object) => Promise<string>} create
 * @property {(sessionId: string, title: string) => Promise<void>} rename
 * @property {(request: object) => Promise<void>} selectModel
 *
 * @typedef {object} ApprovalSeam
 * @property {(req: object, signal: AbortSignal) => Promise<'allowed-once'|'rejected'|'cancelled'|undefined>} answer
 *
 * @typedef {object} QuestionSeam
 * @property {(req: object, signal: AbortSignal) => Promise<object|undefined>} answer
 *
 * @typedef {object} EventSource
 * @property {(fn: Function) => () => void} onSessionEvent
 * @property {(fn: Function) => () => void} onAssistantStream
 * @property {(fn: Function) => () => void} onAgentStatus
 * @property {(fn: Function) => () => void} onInbox
 *
 * @typedef {object} DeviceRegistry
 * @property {(d: object) => object} add
 * @property {(id: string) => object|undefined} find
 * @property {(id: string) => void} revoke
 * @property {() => object[]} list
 *
 * @typedef {object} AuditSink
 * @property {(e: object) => void} record
 *
 * @typedef {object} BlobStore
 * @property {(stream: AsyncIterable<Uint8Array>, meta: object) => Promise<object>} put
 * @property {(ref: object, sessionId: string) => Promise<Uint8Array>} get
 */
export {}
```

| 端口 | 生产适配器（唯一接触实现） | 测试替身 | 变化被隔离在 |
|------|---------------------------|----------|--------------|
| `RemoteInvoker` | `adapters/invoker.js`（typert 为主；M0 失败时 `direct` 降级，**同一文件、同一契约**） | `FakeInvoker` | DSH 参数名/描述符变化 |
| `SessionReader` / `SessionWriter` | `adapters/session-api.js`（封装 `RemoteInvoker`，提供具名语义） | `FakeSessionApi` | 协议方法签名变化 |
| `ApprovalSeam` / `QuestionSeam` | `adapters/approval-waterfall.js`（`ctx.on('approval/request')` / `user-questions/request`） | `FakeSeam` | 审批/问题 seam 变化 |
| `EventSource` | `adapters/cordis-events.js` | `FakeEventSource` | Host 事件名/载荷变化 |
| `WorkspaceReader` | `adapters/workspace-api.js`（`ctx.workspaceRegistry`） | `FakeWorkspace` | 工作区 API 变化 |
| `BlobStore` | `adapters/blob-store.js`（`ctx.fileUploads` + `ctx.attachments`） | `MemoryBlobStore` | 上传/附件实现变化 |
| `DeviceRegistry` | `adapters/json-device-store.js` | `MemoryDeviceRegistry` | 存储格式 |
| `AuditSink` | `adapters/jsonl-audit.js` | `MemoryAudit` | 落盘/轮转 |

## 5. OCP：三类注册表（新增不改分发器）

注册表是**组合根创建的实例**（不是模块级单例），避免 Loader 重载时重复注册或跨组合根污染。

### 5.1 协议方法表

```js
// gateway/methods.js
export function createMethodRegistry() {
  const methods = new Map()
  return {
    register(name, { action, handler }) {
      if (methods.has(name)) throw new Error(`duplicate method ${name}`)
      methods.set(name, { action, handler })
    },
    resolve(name) { return methods.get(name) },
  }
}

// usecases/session-list.js —— 注册函数由组合根调用
export function registerListSessions(methods, { reader }) {
  methods.register('session.list', { action: 'session.read', handler: () => reader.list() })
}
```

```js
// index.js（组合根）
const methods = createMethodRegistry()
registerListSessions(methods, { reader })
registerPrompt(methods, { writer })
// … 新增方法 = 新增 usecase 文件 + 一行 register；gateway.dispatch 不改
const gateway = createGateway(ctx, config, { methods, … })
```

### 5.2 事件映射表

```js
// events/entry-mappers.js
export function createEntryMappers() {
  const mappers = new Map(Object.entries({ 'user/message': mapUser, 'assistant/message': mapAssistant }))
  return {
    map(event) {
      const mapper = mappers.get(event.type)
      return mapper ? mapper(event) : { kind: 'entry', type: 'unknown', name: event.type, ignorable: true }
    },
    register(type, mapper) { mappers.set(type, mapper) },
  }
}
```

### 5.3 审批模式 Strategy（替代 if/else 膨胀）

```js
// approval/strategies/index.js
const FACTORIES = { 'phone-first': phoneFirst, observe, off }
export function createStrategy(mode, deps) {
  const factory = FACTORIES[mode]
  if (!factory) throw new Error(`unknown approvalMode ${mode}`)
  return factory(deps)          // { shouldClaim(req), resolve(req, next) }
}
// approval/bridge.js 只调用接口；新增模式 = 新文件 + 一行注册
```

## 6. Android 侧：ISP + DIP 的接口拆分

> **签名以 [05 §4.1](05-Android应用设计.md) 为准**（本节不重复定义，只给依赖关系）。

```kotlin
// :core:model — 零依赖 DTO（与协议 schema 对应）
// :core:network — 一个实现 WssGateway 同时提供下列窄接口；不向业务暴露 OkHttp
interface SessionReadApi { /* 见 05 §4.1 */ }
interface SessionWriteApi { /* 见 05 §4.1 */ }
interface ApprovalApi { /* 见 05 §4.1 */ }
interface QuestionApi { /* 见 05 §4.1 */ }
interface AdminApi { /* 见 05 §4.1 */ }
interface BlobApi { /* 见 05 §4.1 */ }
interface EventStream { /* 见 05 §4.1 */ }
class WssGateway : SessionReadApi, SessionWriteApi, ApprovalApi, QuestionApi, AdminApi, BlobApi, EventStream
```

依赖关系（ISP 的收益）：

| 消费者 | 依赖的接口 | 不依赖 |
|--------|-----------|--------|
| `BoardViewModel` | `SessionReadApi` + `EventStream` | 写、审批、管理、blob |
| `ChatViewModel` | `SessionReadApi` + `SessionWriteApi` + `EventStream` + `BlobApi` | 审批、管理 |
| `ApprovalViewModel` | `ApprovalApi` + `QuestionApi` + `EventStream` + `SessionReadApi` | 写会话、管理 |
| `SettingsViewModel` | `AdminApi` | 会话/审批 |

组合根（Hilt）：

```kotlin
@Module @InstallIn(SingletonComponent::class)
object GatewayModule {
    @Provides @Singleton fun eventStream(impl: WssGateway): EventStream = impl
    @Provides fun approvalApi(impl: WssGateway): ApprovalApi = impl
    @Provides fun sessionReadApi(impl: WssGateway): SessionReadApi = impl
    // 同一实现提供多个窄接口；测试用 Fake* 替换，VM 无需修改
}
```

> DTO 保持扁平/可序列化（`blocks` 数组而非多态继承），这是序列化契约的选择，**不**违反 ISP：隔离点在接口，不在 DTO。

## 7. 扩展点速查（OCP 验收）

| 要加什么 | 改哪里 | 明确不用改 |
|----------|--------|-----------|
| 一个新协议方法 | `docs/03` + 插件 `usecases/<name>.js` + `register…` + Android 一个 API 方法 + 一个 ViewModel 动作 | gateway 分发器、其他 usecase、其他 feature |
| 一种新 DSH 事件 | `events/entry-mappers.js` 的 `register` + 协议 `SessionEntry.type`（只增） | pump 主体、Android 转录渲染（未知类型跳过） |
| 一种新审批模式 | `approval/strategies/` 新文件 + 注册 + 配置枚举 | bridge、gateway、App（未知 `mode` 按 observe 展示） |
| 适配新 DSH 版本 | `adapters/invoker.js` 参数映射 + 能力探测表 | 协议、usecase、App |
| 新 UI 形态（折叠屏/桌面模式） | `:core:adaptive` 断点策略 + 受影响 feature 的布局 | 数据层、网络层、ViewModel |
| 新设备角色 | 协议 `role` 枚举 + 插件角色表 + App 菜单可见性 | 审批/会话逻辑 |
| 新桌面存储格式 | `adapters/json-device-store.js` | auth 逻辑、协议 |
| 新推送通道（FCM/ntfy） | `notify/` 新适配器 + 配置 | gateway、审批、App 主流程 |

## 8. 架构守护（自动化的"不要越界"）

| 规则 | 工具（可执行） | 违反示例 |
|------|----------------|----------|
| Gradle 模块边界（feature 不互相依赖、core 不依赖 feature） | **`dependency-analysis` Gradle 插件 + 自定义 check task** | `:feature:chat` 依赖 `:feature:approvals` |
| 包级 import/命名（UI 不出现 okhttp3、VM 不出现 Room DAO） | **Konsist**（只能做源码/包级静态分析，不替代模块图） | Composable 里直接发请求 |
| 插件 usecase 不接触 `ctx`/adapters/gateway | ESLint：`no-restricted-syntax`（禁标识符 `ctx`）+ `import/no-restricted-paths` | usecase 里 `ctx.typertGateway.invoke(...)` |
| 插件无循环依赖 | `madge --circular` | `gateway` ↔ `usecases` |
| 协议 DTO 只在 `core:model` 定义 | 文件白名单 + Konsist | 在 feature 里复制 DTO |
| 尺寸适配只用 `:core:adaptive` 的断点 | 自定义 lint + grep | 散落的 `screenWidthDp > 600` |

> 插件是纯 JS，**没有** `ctx` 的静态类型可查，所以"usecase 不碰 ctx"必须用语法规则（禁 `ctx` 标识符）而不是 import 规则；"模块边界"用 Gradle 依赖图而不是 Konsist。

CI 门槛（M1 起）：Android 侧 `dependency-analysis` + Konsist + detekt；插件侧 `node --test` + `eslint` + `madge --circular`。任一项失败阻断合并。

## 9. 有意的取舍（不做过度设计）

1. **协议 codec 允许集中 `when/switch`**：帧类型是封闭集合，集中在 `FrameCodec` 一处比多态更可读；新增帧类型本来就要改 schema/文档。
2. **事件泵是单例有状态对象**：SRP 的"单一变化原因"是"DSH 事件如何聚合"，不是"每类事件一个类"。
3. **不引入通用 DI 容器到插件**：只有组合根一个 `apply()`，手工装配更直白；Android 用 Hilt 是因为有生命周期/作用域需求。
4. **不预先抽象"多桌面协议"**：协议是单版本；`caps` 已足够表达能力差异。
5. **`direct` invoker 不默认启用**：它是 M0 0.1 失败时的降级路径；默认只走 typert，避免维护两条行为不同的路径。
6. **DTO 不用继承/密封多态**：`kind` 判别字段 + 扁平结构，跨语言（TS/Kotlin）最好生成与校验。

## 10. 落地重构清单（从当前设计到可维护实现）

| # | 动作 | 验收 |
|---|------|------|
| R-1 | `usecases/` 按能力拆分（04 §2 已是目标结构）；每个文件只接收注入的端口对象 | 每文件 ≤120 行；`no-restricted-syntax` 检查无 `ctx` |
| R-2 | `adapters/invoker.js` 单文件双实现（typert 默认，direct 降级）；`session-api.js` 封装具名方法 | 同一契约测试跑两个实现；默认路径只走 typert |
| R-3 | `approval/strategies/` 三策略 + `createStrategy` | 单测覆盖 phone-first/observe/off；新增模式不改 bridge |
| R-4 | `events/entry-mappers.js` 工厂 + 注册 | 65 种 DSH 事件可增量补齐；未知事件不 crash |
| R-5 | Android `WssGateway` 实现 7 个窄接口 + Hilt 绑定 | 每个 ViewModel 构造函数依赖 ≤4 个抽象 |
| R-6 | Gradle 模块边界检查 + Konsist/detekt + 插件 eslint/madge 进 CI | 故意违规的示例 PR 被拦住 |
| R-7 | `:core:adaptive` 模块 + 断点策略（见 10） | 同一 Composable 在 compact/medium/expanded 三档 snapshot 通过 |
