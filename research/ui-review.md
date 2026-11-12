# 独立评审：docs/09 SOLID + docs/10 多端自适应（task-6）

> 快照：2026-11-09 23:3x CST，只读评审。sha256(前12)：README `34EC67526A34`、01 `14BC23253CF5`、02 `A86FA7FFD21C`、04 `2C289BE6DB62`、05 `3E09DA10569F`、07 `0C0A428850B7`、08 `A014FB41C577`、09 `96D779B450EE`、10 `2FC160B77EFD`。docs/04/05/09 在评审期间被改过（`WssGateway`/7 接口已修），下文为当前行号。
> 核对依据：workspace 文件 + vivo 官方规格页（X200 Pro mini / Pad2）+ AndroidX 公开 API 元数据（developer.android.com 本环境不可达，组件签名取自其镜像页，标 (verify) 处需按最终版本确认）。

## P0

- `docs/09:55-92`（+`docs/04:56-70`、`docs/07:30`、`docs/07:112`）— `host/ports.js` 用 `export interface` 定义 9 个端口，但插件在 04 §3.1 是纯 ESM JS（`"type":"module"`、`files` 仅 `.js`、`exports` 指向 `./index.js`、04:50 零运行时依赖，全文无 tsc/构建步骤；07:112 只"生成 TS 类型"）。该文件按文档无法创建，`09:105`"usecase 只 import ports.js"也没有运行时导入物可 lint。— fix：二选一并写死：①`ports.js` 改 JSDoc（`@typedef`/`@callback` + `// @ts-check`，零导出/零运行时依赖），09 §4 标题改"类型注释"；或 ②插件改 TS：`src/**/*.ts` + tsc/esbuild → `dist/index.js`，package.json 增 `scripts.build`、`main`/`exports` 指向 `dist`，同步 04 §2 树与 07 §4。
- `docs/10:12,29,51-53,103`（+`docs/01:115`、`docs/10:257-269`）— 手机横屏尺寸类自相矛盾：按 10:12 自己取 density=3.0，竖屏 1216/3≈405dp（Compact），横屏 2640/3=**880dp → Expanded（≥840）**；但 10:29 把"手机横屏"归 Medium、10:103 写"手机横屏（宽度仍 compact）保持单栈"，且 10:52 `isTablet = width == EXPANDED` 会把 X200 横屏判成平板→走列表-详情两栏；01:115 验收 8 也未覆盖横屏。— fix：重写断点表（X200 竖 ~405dp Compact / 横 ~880dp Expanded；Pad2 竖 ~984 / 横 ~1400dp 均 Expanded）；"手机横屏单栈"改为显式产品规则（按设备类别或内容 `maxWidth`），不得写成尺寸类结论；补 10 §14 横屏（含 IME 弹起）验收与 §12 真机横屏用例。
- `docs/04:146-171`（+`docs/09:53,120-123`、`docs/04:163`）— 组合根缺装配：`apply()` 不构造任何 `usecases/*`，没有 `registerMethod`/`registerEntryMapper`/`createStrategy` 调用，`createGateway(..., {auth,invoker,pump,approval,audit,registry})` 也没有方法表；而 09:120 说"各 use-case 在装配时注册自己"、09:53 规定只有组合根可 new 实现 → 按两份文档写不出 `session.list` 的 handler 装配链。— fix：apply() 补 `const usecases = createUsecases({ invoker, … })`、`registerAllMethods(usecases)`、`createStrategy(config.approvalMode, deps)`，把 `{ methods, strategies }` 传入 `createGateway`；04 §6.2 注明 handler = `resolveMethod(name)`。

## P1

- `docs/09:63-91,96-103`（+`docs/04:19,24,318,329`）— 端口目录与实现/使用脱节：`SessionReader`/`SessionWriter`/`BlobStore` 在 09 有定义，但 09:96-103 对照表与 04 §2 树/§4 装配都没有对应适配器；反过来 04:318 `ctx.workspaceRegistry.list()`、04:329 `ctx.fileUploads.uploadStream` 把 DSH 调用直接写在 usecase 里，与 04:311"只依赖 ports.js"、09:52"适配器是唯一知道 DSH 的地方"冲突。— fix：补 `adapters/workspace-reader.js`、`adapters/blob-store.js`（或在 04:318/329 注明"由适配器内部实现"），把 SessionReader/Writer 降为 RemoteInvoker 的用例封装（删端口），同步 09 §4 表。
- `docs/09:25` + `docs/04:19` + `docs/02:60` + `docs/04:537` — 端口数量四处不一：09 定义/宣称 9 个；04:19 树注释列 8（缺 `QuestionSeam`）；02:60 列 7（缺 `QuestionSeam`/`BlobStore`）；04:537 写"9 个窄端口"。— fix：09 §4 出唯一权威表（9 行），02:60/04:19/04:537 只引用，不重列。
- `docs/09:98-99,244`（vs `docs/04:24,132,180,536`、`docs/07:30,149`）— invoker 适配器文件名两套：09 写 `adapters/typert-invoker.js` + `adapters/direct-invoker.js`，04/07 写单文件 `adapters/invoker.js`（typert|direct 二选一）。— fix：统一为 04 的单文件 `invoker.js`（09:98 改路径、删 09:99 行/R-2 措辞），或反向改 04/07。
- `docs/09:24`（+`docs/02:62`、`docs/04:210-222,536`）— LSP 断言不成立：直连 service 绕过 typert 的参数校验/ACL（02:62 自认"未文档化、绕过校验"），04:210-222 错误映射只覆盖 typert；"两实现行为契约一致"没有 error 归一化设计。— fix：加"两个 invoker 共用 adapter-contract 测试 + 统一错误归一化层"，或把 direct 降为 M0 一次性 spike、不进 M1 生产代码。
- `docs/09:105,224`（+`docs/04:143,176`、`docs/01:116`、`docs/07:35`、`docs/05:582`）— 边界守护不可执行：`no-restricted-imports` 只能看静态 import，而插件对 DSH 的访问全经注入的 `ctx`（`ctx.get('typertGateway')`/`ctx.connection`），import 规则拦不住；01:116 要求"CI 为绿"但 07 没有插件 CI 任务（05:582 的 CI 列表只有 Android）。— fix：规则改为"usecase 工厂只接收端口对象、禁止出现 `ctx`"（`no-restricted-syntax` 匹配 `Identifier[name='ctx']`），并在 07 §7 增 `node --test`/`eslint`/`madge --circular` 插件 CI job。
- `docs/09:27,221`（vs `docs/05:31,41`）— 依赖方向矛盾：09 说 `core:network` 只依赖 `core:model`，05 的模块表/依赖链是 `network → security → model`（`WssGateway` 在 network、Keystore/pin 在 security）。— fix：09:27/221 改为"`core:network` 只依赖 `core:security`+`core:model`；UI/feature 不得直连 OkHttp/Keystore"。
- `docs/09:220-221`（vs `docs/05:38`）— 工具与规则不匹配：Konsist 是 Kotlin 源码/包级静态分析，读不到 Gradle 模块图，证明不了"feature 不依赖 feature""network 只依赖 model"这类构建图边界；05:38 已用 `dependency-analysis`+自定义 task。— fix：模块边界交给 Gradle 配置检查/`dependency-analysis` 门禁，Konsist 只负责包级 import/命名，09 表拆成两行写清工具。
- `docs/02:71`（+`docs/01:70`、`docs/04:101`、`docs/08:35`、`docs/09:142-149`、`docs/04:385-418`）— 审批模式命名/实现不一致：02 面板写"手机优先/桌面优先/关闭"，其余文档是 `phone-first|observe|off`；09:142-149 要求 Strategy 三分支，04 §10.2 仍用 `shouldClaim` 内联 `approvalMode==='phone-first'`。— fix：02:71 改"仅观察（observe）"；04 §10.2 改为 `createStrategy(config.approvalMode).shouldClaim/resolve`。
- `docs/05:120-129`（vs `docs/09:157-168`）— 同名接口签名漂移：05 `get(): SessionGetDto` / 09 `SessionDetailDto`；05 `open(): Flow<StreamFrame>` / 09 `StreamFrameDto`；05 `queueEdit/Remove/Steer` / 09 `queue(..., QueueAction)`；05 `list` 多 `status/workspaceId`。— fix：09 §6 改为"端口签名以 05 §4.1 为准"（别重抄接口），或回填 05 签名。
- `docs/10:187` — 字体放大降级算法错误：Pad2 1400dp / fontScale 2.0 = 700dp 仍属 Medium，按 `effectiveWidth = widthDp/fontScale` 不会降为单栏，与"200% 时降级为单栏"相反；且该写法与 10:20、09:227"只用 WindowSizeClass、不写死 dp"冲突。— fix：改显式规则（`fontScale >= 1.5f → 单栏`，或按 `paneWidth >= 2*minColumnWidth` 判定），10 §12/§14 加 200% 用例。
- `docs/10:29,98,107-116,257-269` — Medium 档只有骨架、没有每屏行为与验收：§5 每屏表只有"手机/平板"两列，Medium（手机横屏/分屏）的审批、Question、Settings 未定义；10:29 的 `RightSideSheet` 不是 Material3 Compose 的公开组件名（M3 规范有 side sheet，Compose 侧无同名 API，(verify) 最新版本），10:114 的 `Table` 也不是 Compose 组件。— fix：§5 加 Medium 列；Medium 审批用 `ModalBottomSheet` 或内嵌 pane，删 `RightSideSheet`；表格用 `LazyColumn`+固定列宽 Row；§14 加 Medium 验收。
- `docs/10:32-36,100,102,157,209,267`（+`docs/10:238`）— 只按宽度决定 pane、高度类不参与：Pad2 横屏上下分屏后宽度仍 ~1400dp（≥1100）继续三栏，但高度约 490dp（Compact），三栏不可用；§2 说高度类只用于审批 sheet/键盘。— fix：pane 策略加高度条件（如 `showSupportingPane = widthDp>=1100 && heightClass != Compact`），§12/§14 增加 Pad2 上下分屏（期望收两栏/单栏）用例。
- `docs/10:257-269` — §14 验收只覆盖看板/聊天/审批/通知：Pairing（含平板相机被拒→键盘手输）、Question、Settings/Devices/Audit、Blocked、离线 outbox 均无验收；10:170/253 定义了平板配对布局却无验收。— fix：每屏至少 1 条，含平板配对键盘路径与 `insecure` 红警。
- 旧命名残留（与 09/04 新结构矛盾）：`docs/09:22`（SRP 仍写 `bridge-*`/`event-pump`/`bridge-approval`）、`docs/09:149,209`（`bridge-approval`）、`docs/02:58`（`bridge.*`）、`docs/07:59,85`（`bridge-approval`/会话桥）、**`docs/07:150`（`host/bridge-approval.js`，会让 M1 建错路径）**、`docs/04:333`（`event-pump`）。— fix：统一为 `usecases/`、`events/pump.js`、`approval/bridge.js`。
- `docs/10:100`（+`docs/10:44,89,98-99`、`docs/05:34`）— 三栏依赖 `SupportingPaneScaffold` 的第三个 pane，但该 `extraPane` 重载是新版 API：1.0.x 只有 main+supporting（2 pane）；文档只写组件名、不给 artifact/版本，`Compose BOM 2025.xx` 是否带 `extraPane` 未知（见 [SupportingPaneScaffold API](https://composables.com/jetpack-compose/androidx.compose.material3.adaptive/adaptive-layout/composable-functions/SupportingPaneScaffold/api)）。— fix：05 §1 显式写 `androidx.compose.material3.adaptive:adaptive{,-layout,-navigation-suite}` 版本并注明是否由 BOM 管理；明确用 `extraPane` 还是嵌套 `ListDetailPaneScaffold`，并注明 `@OptIn(ExperimentalMaterial3AdaptiveApi)`（pane scaffold 仍实验，(verify) 版本）。
- `docs/07:3`（vs `docs/07:81-95`）— 工期自相矛盾：86 人日/2 人 = 43 人日 ≈ 8.6 周，但 07:3 写"2 人并行约 6–7 周"、07:95 写"7–8 周"；07:95 又称 09 R-1…R-7 重构"不额外加人日"，其中 R-2（端口/双 invoker）、R-5（7 接口+Hilt）并非零成本。— fix：统一"≈8.5–9 周"或改为 3 人并行，并把 R-1/R-2/R-5 的 2–3 人日显式列入。
- `docs/10:10,16`（+`docs/10:14,22`）— 设备事实错误（对照 [Pad2 官方规格](https://www.vivo.com.cn/vivo/param/vivopad2)）：屏幕比例写 `16:10`，官方为 **7:5**（2800×1968 实际 175:123≈1.423，横竖都不是 16:10）；扬声器写"四扬声器"，官方为"六扬"；Pad2 无指纹正确，但后摄官方是 13MP 主摄+2MP 微距。X200 侧与 [官方页](https://www.vivo.com.cn/vivo/param/x200promini) 一致（6.31"/2640×1216/19.54:9/1–120Hz/187g/OriginOS 5 基于 Android 15/天玑 9400；460ppi 为按 6.31" 计算值，建议写"≈460"）。— fix：改"2800×1968（7:5）""六扬声器""后摄 13MP+2MP 微距"。
- `docs/09:24`（+`docs/09:89`、`docs/04:27`）— LSP 行写 `DeviceStore`，端口名是 `DeviceRegistry`，树里是 `json-device-store.js`，三处不同名。— fix：统一 `DeviceRegistry`。

## P2

- `docs/09:110-135` — `METHODS`/`MAPPERS` 为模块级可变注册表且重复注册抛错：配置重载/`apply()` 重入（02:208 Loader 重载）会重复注册或泄漏，测试无法隔离。— fix：`createMethodRegistry()`/`createEntryMapperRegistry()` 每组合根一份（或允许覆盖不抛错）。
- `docs/09:243-244` — R-1 拆分不存在的 `bridge-sessions.js`，R-2 的双 invoker 文件与 04 冲突（见 P1）；04 已是目标结构，R-1/R-2 实际是迁移史。— fix：改成验收检查表（文件数/≤120 行/无 DSH import），删对不存在文件的引用。
- `docs/09:30` + `docs/07:30` — YAGNI 与里程碑冲突：M1 就要求同时实现 typert/direct 两个 invoker，而 M0 0.1 尚未验证；08:24 R16 自身也警告过度抽象。— fix：M1 只做 typert invoker，direct 仅在 M0 0.1 失败时进入 M1′。
- `docs/08:25` — R17 引用 `[10 §12]`（测试矩阵），但 Macrobenchmark 门槛在 10:262/268（§14）。— fix 改 `[10 §14]`。
- `docs/08:33-44` — 08 开放决策 D1–D12 与 01 的 D1–D12 同号不同义（08 D11=平板交互、01 D11=架构；08 D12=CI 落地、01 D12=UI 自适应，恰好互换），README:95 "D1/D9" 指向不明。— fix：08 改 `OD-1…OD-12`（或 Q1…），全库引用同步。
- `README.md:29` — 04 地图仍是旧描述"会话桥、事件泵、审批桥"，未反映 `usecases/ports/adapters`；`README.md:97` 写"约 423 dp 宽"，与 10:12 的 density=3.0→405dp 并存。— fix：地图改"ports/adapters/usecases/方法注册表"；dp 写"405–423（按 density 估算，实测为准）"。
- `docs/07:128`（vs `docs/05:12`）— 测试矩阵只列 Android 10/13/15，但 minSdk 26（8.0）；承诺支持的 API 26/27 无覆盖。— fix：补 API 26 模拟器烟测，或 minSdk 提到 29（目标机 33/35，代价小）。
- `docs/10:250`（+`docs/05:582,617`）— "X200 是 15，SQLCipher/Native 库需支持 16KB"把系统版本等同于 16KB page 设备（16KB 仅部分 Android 15 设备启用，(verify)）；且称"已在 05 §13 R5 列出"，但 05:582 的 CI 列表没有 16KB job（05:617 只是风险行）。— fix：CI 增 16KB 模拟器 job 并在 05:582 与 10:250 互相引用。
- `docs/10:171`（+`docs/05:301`）— Pad2 官方无指纹，`BIOMETRIC_STRONG` 不可用，只能回落到 `DEVICE_CREDENTIAL`（PIN）；2D 人脸是否经 BiometricPrompt 暴露 (verify)。— fix：§14 增"平板审批走锁屏凭据"验收，并注明平板降级路径。
- `docs/10:155,158` — 10:155"`configChanges` 交给 Compose/ViewModel（不重建 Activity 也能适配）"表述矛盾：不声明时 Activity 会重建（需 ViewModel/SavedStateHandle 恢复）；声明了则要列具体项。10:158 的 `android:minWidth` 不是 `<activity>` 的 manifest 属性（自由窗口最小尺寸由系统/OEM 决定，(verify)）。— fix：删该括号说明，改为"不声明 configChanges，导航/pane 状态放 ViewModel"；删 `android:minWidth`，注明自由窗口最小尺寸以 Pad2 实测为准。
- `docs/10:53,100,102` — 硬编码 1100dp 三栏阈值与 10:20"不写死 dp 数字"、09:227"只用 WindowSizeClass"冲突；Pad2 实际 1400 或 1582dp 均 >1100，但密度未知。— fix：把 1100 收敛为 `:core:adaptive` 唯一常量，注明依据（Pad2 实测 `adb shell wm size/density`）。
- `docs/10:14,16,22,247-253` — 其余 OEM 细节（Pencil2 型号、Pad2"应用横屏"兼容模式、OriginOS 快捷键映射、`i管家`路径、specialUse 在 Pad2 的行为）未逐项引来源。— fix：逐项标 (verify) 或引用 vivo/OriginOS 官方说明。
- `docs/10:235` — Pixel Tablet 1280×800dp 正确；建议再列一个 600–840dp（Medium）真机/分屏配置，否则 Medium 只能靠 `wm size` 改。— fix（可选）：加"X200 分屏半屏（600–840dp）"。

## 已核对（无须改）

- API 名称/语义正确：`currentWindowAdaptiveInfo()`（material3-adaptive，取 `windowSizeClass`）、`WindowWidthSizeClass.COMPACT/MEDIUM/EXPANDED`（600/840 断点）、`NavigationSuiteScaffold`（compact 底栏、其余 rail）、`ListDetailPaneScaffold`、`SupportingPaneScaffold`（组件存在；三栏需新版 `extraPane` 重载，见 P1）、`imePadding()`、`WindowInsets.displayCutout`、targetSdk 35 强制 edge-to-edge、120/144Hz 帧预算 8.3/6.9ms、Pixel Tablet 1280×800dp、`Notification.Action.Builder#setAuthenticationRequired`（API 31+）。
- FGS 路径无缺陷（10:247 / 05:350,365、01 D8）：X200（A15/target 35）走 `specialUse`（`FOREGROUND_SERVICE_SPECIAL_USE`+`PROPERTY_SPECIAL_USE_FGS_SUBTYPE`，无时长上限、不在 A15 boot-start 禁用清单）正确；Pad2（A13）无 FGS 类型强制，`ServiceCompat`/两参 `startForeground` 分支正确；`dataSync` 6h/24h 上限的否决理由也正确——不需要改。
- X200 / Pad2 机身、重量、分辨率、刷新率、材质、后摄像素与 10:9-16 一致（除上述比例/扬声器）；Pad2 无指纹与 10:171 一致。

## Verdict

- 方向成立：09 的变化源/端口—适配器、10 的三档布局与 vivo 专项是有价值的补充，多数 Android API 名与 FGS/insets 结论可用。
- 但仍**不可直接开工**：3 个 P0——(1) `ports.js` 用 TypeScript 接口却装进纯 ESM JS 插件；(2) 组合根 `apply()` 未装配 usecase/方法表/策略，09 与 04 的 OCP 链路接不上；(3) X200 横屏按文档自己的 density 就是 880dp=Expanded，却被写成 compact/Medium，`isTablet` 会把横屏手机判成平板。
- P1 里最伤实现的：9 个端口四处计数不一 + `SessionReader/Writer/BlobStore` 无适配器而 usecase 直接调 `ctx`（DIP 名存实亡）；invoker 文件名两套；"CI 边界门禁"在纯 JS + 注入 `ctx` 下不可执行；Medium/高度类/验收覆盖缺口；Pad2 16:10 与"四扬声器"两处设备事实错误。
- 修完 3 个 P0 与 P1 前 5 条后可进入实现；其余为一致性/文档打磨，不需要返工。定级：**needs fixes**（非 rework）。
