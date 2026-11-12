# 05 · Android 应用设计

> 只描述 **Android 客户端**。协议契约以 [03-通信协议规范](03-通信协议规范.md) 为准，本文不新增协议方法/字段；协议之外的命名标 **app-local**。桌面插件的二维码载荷/面板/配对确认见 [04-桌面插件设计](04-桌面插件设计.md) §7.1、§12。
> 定位：手机是"第二块屏 + 遥控器"，Host 是唯一事实来源；App 只发命令、收状态、做离线缓存（P1/D1/D2/P5）。

## 1. 技术选型与版本矩阵

| 关注点 | 选择 | 理由 |
|--------|------|------|
| 语言 | Kotlin 2.1.x（K2） | 协程 + 密封类直接映射协议状态机 |
| UI | Compose + Material3（BOM 2025.xx）+ Navigation-Compose | 流式高频列表用不可变集合 + 稳定 key 降重组 |
| 自适应 | `material3-adaptive`（adaptive / adaptive-layout / adaptive-navigation / adaptive-navigation-suite，版本随 BOM） | pane scaffold 需 `@OptIn(ExperimentalMaterial3AdaptiveApi)`；三级 pane 依赖版本见 [10 §4](10-多端自适应设计.md) |
| SDK | minSdk **26** / target & compile **35** | 26 覆盖 Keystore EC；35 满足 Android 15 的 FGS 类型与强制 edge-to-edge |
| 构建 | AGP 8.9 + Gradle 8.11 + Version Catalog + KSP | Room/Hilt 用 KSP，增量快 |
| 序列化 | kotlinx.serialization 1.8.x | 一个文本帧一个 JSON，`ignoreUnknownKeys` 即满足 03 §4 前向兼容 |
| 网络 | OkHttp 4.12.x（WebSocket + 自定义 `SSLSocketFactory`） | 需**按桌面动态**注入 TrustManager/SPKI 校验；5 个 HTTP 端点不值得引 Retrofit |
| DB / KV | Room 2.7.x + SQLCipher（`net.zetetic:sqlcipher-android`）；DataStore + EncryptedSharedPreferences（security-crypto 1.1.0-alpha06） | 结构化查询 + 整库加密；敏感配置进 ESP（02 §6） |
| DI | **Hilt 2.56.x** | 编译期校验依赖方向；FGS/Receiver 用 `AndroidEntryPoint` 少样板（Koin 无编译期保证） |
| 扫码 | CameraX 1.4.x + **bundled** ML Kit barcode 17.3.x（ZXing 兜底） | 模型离线，不依赖 Play 服务下载（P2） |
| 图片 / 后台 | Coil 3.1.x；WorkManager 2.10.x（仅清理/校准）+ 自管 FGS | 图片走签名 `/v1/blob`；周期任务做不了实时，实时靠 FGS + 长连接（§7） |
| 可选 | Firebase Messaging（`fcm` flavor，默认不打包） | 仅 v2 自建中继需要，默认零云依赖（D2） |

不用：Retrofit、gRPC、默认 Firebase、Room KMP、默认 WebView。

## 2. Gradle 模块结构

| 模块 | 职责 | 主要依赖 |
|------|------|----------|
| `:app` | `Application`、导航、`LinkService`(FGS)、通知、Receiver、Hilt 根 | 全部 feature + core |
| `:core:model` | 纯 Kotlin：`DesktopProfile/SessionSummary/SessionEntry/ConnState`、协议 DTO | 仅 serialization |
| `:core:security` | P-256 `DeviceKeyStore`、`Dsh1Signer`、SPKI `TrustManager`、biometric、wipe | model + security-crypto |
| `:core:network` | `FrameCodec`、`WssGateway`（WS 状态机 + 一元请求，实现 7 个端口接口）、`StreamRegistry`、上传、错误映射 | model/security + OkHttp |
| `:core:data` | Room（实体/DAO/迁移）、Repository、`SyncCursor`、outbox、清理 | model/network |
| `:core:design` | 主题、`StatusChip`、空态、无障碍修饰符、`Navigator` 抽象 | Compose/M3 |
| `:core:adaptive` | `AppWindowInfo`、`WindowSizeClass` 封装、单列/列表-详情/三栏骨架、断点策略 | Compose/M3 adaptive |
| `:feature:pairing` `:sessions` `:chat` `:approvals` `:settings` | 各屏 UI + ViewModel | core:* |
| `:testing:fake-dsh` | JVM 假桌面（MockWebServer + okhttp-tls 自签） | test-only |

依赖方向（CI 用 `dependency-analysis` + 自定义 task 强制）：

```
:app ─► :feature:* ─► :core:adaptive / :core:data / :core:design ─► :core:network ─► :core:security ─► :core:model
```

① feature 之间禁止互相依赖，跳转由 `:app` 导航图 + `core:design.Navigator` 承载；② `core:*` 禁止依赖 `feature:*`，`core:network` 不出现 Compose 类型；③ ViewModel 只依赖本模块 + `:core:data`；④ 共享 `libs.versions.toml`，`core:model` 保持纯 JVM。

⑤ 接口拆分与依赖倒置（ISP/DIP）见 [09 §6](09-SOLID架构与扩展点.md)：`WssGateway` 一个实现提供多个窄接口，ViewModel 只注入所需子集；⑥ 手机/平板布局只由 `:core:adaptive` 的断点决定，业务层不感知尺寸（[10](10-多端自适应设计.md)）。

## 3. 分层与状态管理

### 3.1 UDF 单向数据流

```
   ┌──────────────── 进程内单例 ────────────────┐
   │ LinkService(FGS) ─► WssGateway ─► FrameCodec ─► OkHttp WS
   │      │                 │ ▲                  │
   │      ▼                 ▼ │                  │
   │ ConnState(StateFlow)  StreamRegistry(Flow<StreamFrame>)
   └────────┬──────────────────────────┬─────────┘
            ▼                          │
   Repository（唯一写 Room 处：缓存+outbox）
            ▼                          │
   ViewModel(MutableStateFlow<UiState>) ◄┘
            ▼ ← UiAction（单向）
        Compose（collectAsStateWithLifecycle）
```

- Repository 是唯一写库处；ViewModel 只把 Flow 映射为 `UiState`，不回写；列表用 `ImmutableList`，每块稳定 `key = callId ?: entrySeq`。
- 屏幕状态如 `ChatUiState(session, blocks, streaming, banner, canSend)`。

### 3.2 连接状态机（`WssGateway` 单一真相）

```kotlin
sealed interface ConnState {                                                       // app-local
    val desktopId: String
    data class Disconnected(override val desktopId: String, val reason: String?) : ConnState
    data class Connecting(override val desktopId: String, val attempt: Int) : ConnState
    data class Authenticating(override val desktopId: String, val challengeAt: Long) : ConnState
    data class Ready(override val desktopId: String, val dev: ReadyDevice, val srv: ReadyServer,
                     val limits: Limits, val rttMs: Long) : ConnState
    data class Reconnecting(override val desktopId: String, val attempt: Int, val nextAt: Long,
                            val lastError: ProtoError?) : ConnState
    data class Blocked(override val desktopId: String, val kind: BlockKind, val detail: String?) : ConnState
}
enum class BlockKind { REVOKED, AUTH_FAILED, VERSION_UNSUPPORTED, CERT_CHANGED }   // 需干预，停止自动重连
```

| 当前 | 触发 | 下一状态 | 动作 |
|------|------|----------|------|
| Disconnected | 进桌面 / FGS 启动 | Connecting | `GET /v1/ws`，10s 超时 |
| Connecting | `challenge` | Authenticating | `sign(nonce.utf8)` → `auth`（10s 内） |
| Authenticating | `ready` | **Ready** | 存 `caps/limits/role`；`device.self` 补 `actions`；起事件泵；`attempt=0` |
| 任意 | 断链/IO 异常 | Reconnecting | `delay=min(30s,500ms·2^attempt)×U(0.7,1.3)`；Ready ≥60s 才重置 attempt |
| Ready | `evt server.draining{inMs}` | Reconnecting | 按 `inMs`+jitter 重连，UI 显示"桌面重载中" |
| 任意 | close `4401` / `UNAUTHENTICATED` | **Blocked** | wipe 该桌面 → 配对页（验收 5：<1s 失效） |
| 任意 | `VERSION_UNSUPPORTED` / `proto≠1` / 指纹不匹配 | **Blocked** | 提示升级 / 要求重新配对（防 MITM，02 §9） |

- **单飞认证**：`Mutex` + `@Volatile CompletableDeferred<Ready>`；UI/FGS/Receiver 共等一个 deferred，绝不并发握手；Service 只管 FGS 生命周期，`ensureConnected()` 幂等。

### 3.3 流、序号、时间

- `StreamRegistry` 按 `sessionId` 注册，上限 `limits.maxStreams`（默认 4）；超出 LRU `cancel` 旧流但保留 `SyncCursor`。
- `item{kind:"entry"}.seq`（=DSH `es`）必须**严格递增**（重复/回退=协议错误）；`item{kind:"delta"}` **无 seq**，按到达顺序消费。缺口不由本地猜，由 `sinceSeq` 重放与 `RESYNC_REQUIRED` 处理（03 §6.1）；重连 `open{sinceSeq=SyncCursor.lastSeq, maxMessages=50}`，收到 `RESYNC_REQUIRED` 则 `sinceSeq=null` 重开。
- 瞬时 delta 不落库不重放；重连用 `snapshot.assistantStream` 重建进行中文本。
- 时钟（app-local `DshClock`）：`offset = ready.time + rtt/2 − elapsedRealtime()`；签名时间戳与 `expiresAt` 一律用校正后的服务端时间，不信任本机时区（02 §9）。

## 4. 协议客户端设计

### 4.1 端点与客户端

| 端点（03 §2） | 组件 | 认证 |
|---------------|------|------|
| `GET /v1/health` | `PairingClient.health()` / 诊断 | 无；配对前取 `tls.sha256`、`pairingOpen`、`insecure` |
| `POST /v1/pair` / `GET /v1/pair/status` | `PairingClient.pair()`（202 后轮询） | 配对码 + nonce（尚无 deviceId，**不签名**） |
| `GET /v1/ws` | `WssGateway`（唯一长连接） | `challenge→auth`（EC 签 nonce） |
| `POST /v1/upload`；`GET /v1/blob/{id}?sessionId=&attachmentId=` | `UploadClient`；`BlobClient`→Coil Fetcher | `Authorization: DSH1 …` |

```kotlin
// 端口按能力拆分（ISP，详见 09 §6）；WssGateway 同时实现全部，Hilt 只暴露窄接口。
interface SessionReadApi {
    suspend fun list(cursor: String? = null, limit: Int = 50, status: String? = null, workspaceId: String? = null): SessionPageDto
    suspend fun get(id: String): SessionGetDto
    suspend fun page(id: String, beforeSeq: Long, maxMessages: Int = 50): EntryPageDto
    fun open(id: String, sinceSeq: Long?): Flow<StreamFrame>
}
interface SessionWriteApi {
    suspend fun prompt(requestId: String, sessionId: String, mode: PromptMode, parts: List<PromptPartDto>)
    suspend fun cancel(sessionId: String)
    suspend fun queueEdit(sessionId: String, itemId: String, text: String)
    suspend fun queueRemove(sessionId: String, itemId: String); suspend fun queueSteer(sessionId: String, itemId: String)
    suspend fun create(workspaceId: String?, cwd: String?, agentPreset: String?): String   // 标题另用 rename
    suspend fun rename(sessionId: String, title: String)
    suspend fun selectModel(sessionId: String, provider: String, model: String, effort: String? = null)
}
interface ApprovalApi {
    suspend fun answer(requestId: String, sessionId: String, callId: String, decision: Decision, note: String? = null) // allow|deny
    suspend fun pending(sessionId: String? = null): List<ApprovalViewDto>
}
interface QuestionApi { suspend fun answer(requestId: String, sessionId: String, callId: String, answers: List<AnswerDto>) }
interface AdminApi { suspend fun devices(): List<DeviceDto>; suspend fun revoke(id: String); suspend fun audit(cursor: String?): AuditPageDto }
interface BlobApi { suspend fun upload(file: File, name: String): BlobRefDto; fun url(ref: BlobRefDto, sessionId: String): String }
interface EventStream { fun events(): Flow<ServerEventDto> }
// 组合根：class WssGateway : SessionReadApi, SessionWriteApi, ApprovalApi, QuestionApi, AdminApi, BlobApi, EventStream
```

> 组合根（Hilt）只暴露窄接口；`WssGateway` 是唯一生产实现，测试用 `Fake*` 替换；每个 ViewModel 依赖 ≤4 个抽象（[09 §6](09-SOLID架构与扩展点.md)）。布局骨架按 compact/medium/expanded 三档（[10 §3–§4](10-多端自适应设计.md)），业务层不感知尺寸。

### 4.2 帧编解码骨架（03 §4）

```kotlin
internal val DshJson = Json { ignoreUnknownKeys = true; classDiscriminator = "t"; encodeDefaults = true; explicitNulls = false }

@Serializable sealed interface Frame {
    val v: Int
    @Serializable @SerialName("challenge") data class Challenge(override val v: Int = 1, val nonce: String, val serverTime: Long) : Frame
    @Serializable @SerialName("ready") data class Ready(override val v: Int = 1, val device: DeviceDto, val server: ServerDto, val time: Long, val limits: LimitsDto) : Frame
    @Serializable @SerialName("ping") data class Ping(override val v: Int = 1, val ts: Long) : Frame
    @Serializable @SerialName("pong") data class Pong(override val v: Int = 1, val ts: Long) : Frame
    @Serializable @SerialName("snapshot") data class Snapshot(override val v: Int = 1, val sid: String, val d: JsonObject) : Frame
    @Serializable @SerialName("item") data class Item(override val v: Int = 1, val sid: String, val seq: Long?, val d: JsonObject) : Frame  // entry: seq 必填；delta: seq 为 null
    @Serializable @SerialName("end") data class End(override val v: Int = 1, val sid: String, val reason: String?) : Frame
    @Serializable @SerialName("error") data class StreamError(override val v: Int = 1, val sid: String, val e: ProtoErrorDto) : Frame
    @Serializable @SerialName("evt") data class Evt(override val v: Int = 1, val seq: Long, val ev: String, val d: JsonObject) : Frame
    @Serializable @SerialName("res") data class Res(override val v: Int = 1, val id: String, val ok: Boolean, val r: JsonObject? = null, val e: ProtoErrorDto? = null) : Frame
}

object FrameCodec {
    fun decode(text: String): Frame = try { DshJson.decodeFromString<Frame>(text) }
        catch (e: SerializationException) { throw ProtocolViolation(closeCode = 4001, cause = e) }   // 03 §4：未知 t 立即关闭
        .also { require(it.v == 1) { "proto major mismatch" } }
    fun encode(f: Frame) = DshJson.encodeToString(f)
    // 业务体二次解码：DshJson.decodeFromJsonElement(EntryDto.serializer(), item.d)
    // 铁律：未知 ev 只记诊断不抛；evt.seq 仅本连接排序、重连从 0 重来；单帧 ≤ limits.maxFrameBytes
}
```

- `auth.sig` = ECDSA-P256-SHA256(DER) over `nonce` UTF-8（与 03 §10 示例 `MEUCIQ…` 一致）。
- **请求关联**：`ConcurrentHashMap<String, CompletableDeferred<JsonObject?>>`，`id=ulid()`；超时按 03 §8（读 15s/写 20s/流 10s）；`Mutex` 串行写请求、读请求并发；令牌桶 96/min（`reqPerMinute=120`×0.8）。
- **重试**：仅"断链或未收到 `res`"重试且**复用同一 `requestId`**（03 §5 幂等）；`INVALID_ARGUMENT/FORBIDDEN/NOT_FOUND` 不重试。

### 4.3 流管理（03 §6）

| 事件 | 客户端动作 |
|------|-----------|
| 发 `open` | 登记 `sid`，10s 等 `snapshot`；超时 `cancel` + 重试 1 次 |
| `snapshot` | 落库 `entries`，`cursor→SyncCursor`；渲染 `pending.approvals/questions`；`assistantStream` 重建流式块 |
| `item` | `kind:"entry"` 幂等 upsert（`sessionId+es` 唯一）并更新 `lastSeq`；`kind:"delta"` 进 `DeltaAccumulator`，50ms/1KB flush 到 UI、不落库 |
| `end` / `error` | 关流保留 cursor；`RESYNC_REQUIRED`→`sinceSeq=null` 重开；`CONFLICT`→关旧流重开；其他按 §4.7 |

### 4.4 Keystore 签名（HTTP `DSH1` 与 WS `auth` 共用）

```kotlin
class DeviceKeyStore(private val ks: KeyStore, private val alias: String = "dsh-device-p256-v1") {
    fun ensureKeyPair(): PublicKey {
        if (!ks.containsAlias(alias)) {
            val builder = KeyGenParameterSpec.Builder(alias, PURPOSE_SIGN).setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).setUserAuthenticationRequired(false)   // 03 §3.1：通知/重连需无人值守签名
            if (Build.VERSION.SDK_INT >= 28) builder.setIsStrongBoxBacked(true)                // API 28 才有该方法，低版本不可引用
            try { KeyPairGenerator.getInstance("EC", "AndroidKeyStore").apply { initialize(builder.build()) }.generateKeyPair() }
            catch (e: Exception) {
                if (Build.VERSION.SDK_INT >= 28 && e is StrongBoxUnavailableException) {       // 去 StrongBox 重试一次
                    KeyPairGenerator.getInstance("EC", "AndroidKeyStore")
                        .apply { initialize(KeyGenParameterSpec.Builder(alias, PURPOSE_SIGN).setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                            .setDigests(KeyProperties.DIGEST_SHA256).setUserAuthenticationRequired(false).build()) }.generateKeyPair()
                } else throw e
            }
        }
        return ks.getCertificate(alias).publicKey
    }
    fun sign(data: ByteArray): ByteArray =                                                 // DER 编码，私钥不出 Keystore
        Signature.getInstance("SHA256withECDSA").run { initSign((ks.getEntry(alias, null) as KeyStore.PrivateKeyEntry).privateKey); update(data); sign() }
    fun publicKeyBase64Url() = ensureKeyPair().encoded.b64UrlNoPad()
    fun destroy() = ks.deleteEntry(alias)                                                  // 仅 wipe/重配对
}

class Dsh1SigningInterceptor(private val deviceId: String, private val keys: DeviceKeyStore, private val clock: DshClock,
    private val signedPaths: Set<String> = setOf("/v1/upload", "/v1/blob")) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val req = chain.request(); val path = req.url.encodedPath
        if (signedPaths.none { path == it || path.startsWith("$it/") }) return chain.proceed(req)
        val body = req.tag(BodyBytes::class.java)?.bytes ?: ByteArray(0)                     // 先摘要后发 → body 必须可重放
        val ts = clock.serverUnixMs().toString(); val nonce = Ulid.next()
        val target = path + (req.url.query?.let { "?$it" } ?: "")                             // 含 query，原样
        val payload = "DSH1\n${req.method}\n$target\n$ts\n$nonce\n${body.sha256Hex()}"
        val sig = keys.sign(payload.toByteArray(Charsets.UTF_8)).b64UrlNoPad()
        return chain.proceed(req.newBuilder().header("Authorization", "DSH1 $deviceId $ts $nonce $sig").build())
    }
}
```

### 4.5 TLS：自签桌面证书的 SPKI 固定

```kotlin
class SpkiTrustManager(private val pinned: ByteArray /* 32B SHA-256(SPKI) */) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val leaf = chain.firstOrNull() ?: throw CertificateException("empty chain")
        leaf.checkValidity()                                                              // 过期照样拒，逼迫重新配对
        val eku = runCatching { leaf.extendedKeyUsage }.getOrNull()
        if (eku != null && "1.3.6.1.5.5.7.3.1" !in eku) throw CertificateException("EKU not serverAuth")
        if (!MessageDigest.isEqual(sha256(leaf.publicKey.encoded), pinned)) throw CertificateException("SPKI mismatch")
    }
    override fun checkClientTrusted(c: Array<X509Certificate>, a: String) = Unit
    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}
private val hostVerifier = HostnameVerifier { _, _ -> true }   // 身份由 SPKI 承载，仅配合上面使用
```

- 每个 `DesktopProfile` 一个独立 `OkHttpClient`（自己的 `SSLContext`+pin+`ConnectionPool(1)`），按 `desktopId` 缓存；**不用全局 `CertificatePinner`**（pin 逐桌面动态）。
- **信任锚顺序**：首次连接必须用二维码里的 `fp` 建 pin，再用它校验 `/v1/health` 的 `tls.sha256` 必须相等（不等即中止）；之后每次连接先校验 pin，变更即 `Blocked(CERT_CHANGED)`，**绝不 TOFU 放行**。手动模式由用户逐字比对指纹短码后写入 pin。
- `network-security-config`：`cleartextTrafficPermitted=false` + `usesCleartextTraffic=false`；自签证书**不**进 trust-anchors（无法只信一张），由上面的 TrustManager 承担；`insecure=true` 默认关闭，debug 允许，release 需用户在设置显式开启并二次确认（红色警告，03 §1 / 06 §12）。

### 4.6 上传与 blob

| 场景 | 路径 | 约束 |
|------|------|------|
| ≤256 KiB 图片 | `PromptPart{"type":"image",mediaType,data:<base64>,name}` 随 `session.prompt` | 03 §5.3；先压到 ≤1600px / ≤256KiB |
| 大图/文件 | `POST /v1/upload?name=&kind=` → `{blobId}` → `PromptPart{"type":"blob",blobId,kind,name}` | 单 blob ≤50 MiB；`blobId` 24h 有效 |
| 读回图片 | `GET /v1/blob/{id}?sessionId=&attachmentId=`（自定义 Coil Fetcher，带签名） | 仅会话内已引用附件 |

签名要先有 `sha256(body)` → body 必须可重放：>8MiB 先 spool 到 `cacheDir/upload/`（`HashingSink` 边写边算），再 `RequestBody.create(file)`；成功/失败都删临时文件，孤儿由启动清理 + WorkManager 定期清。

### 4.7 错误码 → UI（03 §7）

| code | App 行为 | 用户可见 |
|------|----------|----------|
| `UNAUTHENTICATED` | wipe + `Blocked(REVOKED/AUTH_FAILED)` | 全屏"已撤销/需重配对" |
| `FORBIDDEN` | 按 `details.requiredAction` 隐藏入口，不重试 | "需要审批权限" |
| `NOT_FOUND` / `INVALID_ARGUMENT` / `CONFLICT` | 刷新列表 / 标红不重试 / 关旧流重开 | Toast / 表单错误 / 静默 |
| `RATE_LIMITED` / `UNAVAILABLE` / `TIMEOUT` | 退避 1/2/4s ×3（写操作复用 `requestId`） | 顶部"请求过多" / 横幅 / 可重试 |
| `VERSION_UNSUPPORTED` | `Blocked`，跳设置 | 升级提示（含双方版本） |
| `RESYNC_REQUIRED` | `sinceSeq=null` 重开 | 静默 |
| `INTERNAL` | 记 `details.hostCode` + 诊断 ID | "桌面内部错误（bb-…）" |
| close `4401`/`4001` | 见 §3.2；`4001` 视为客户端 bug 并上报诊断 | — |

## 5. 数据层

| 实体 | 主键 | 关键列 / 索引 | 保留 |
|------|------|---------------|------|
| `DesktopProfile` | `desktopId` | `name,host,port,spkiSha256,deviceId,role,actions,caps,insecure,lastSeenAt,hostName` | 手动删；`device.revoked` 立即删 |
| `SessionSummary` | `(desktopId,sessionId)` | `title,workspaceId,running,status,pendingApprovals,pendingQuestions,updatedAt,lastPromptAt` | 随桌面；`op:"remove"` 删 |
| `TranscriptEntry` | `(sessionId,es)`（es=DSH seq） | `type,payloadJson,createdAt,turn` | 每会话 ≤600 条 / 30 天 LRU |
| `ChatBlock` | 自增 + `UNIQUE(sessionId,blockKey)` | `kind,entrySeq,order,text,callId,state` | 随 TranscriptEntry 级联 |
| `PendingApproval` / `PendingQuestion` | `approvalId` / `questionId` | `sessionId,callId,toolName/contextJson,enriched,expiresAt,mode` | 决策后 1h 删 |
| `OutboxMessage` | `requestId`(ULID) | `sessionId,mode,partsJson,state,attempts,createdAt` | sent 24h 删 |
| `SyncCursor` | `(desktopId,sessionId)` | `lastSeq,snapshotCursor,hasMore,updatedAt` | 随桌面 |
| `AuditEvent` | `(desktopId,at,id)` | `action,sessionId,outcome,detailJson`（本地审计） | 1000 条 / 90 天 |

- **幂等**：`OutboxMessage.requestId` 即协议幂等键（03 §5），重试/进程重启复用同一值，桌面 24h 去重 → 验收"断网 30s 无重复"。
- **发送**：事务内写 outbox + 乐观插入 `user` 块 → 连上后发 → `res.ok` 置 sent；echo `user` 条目用"同会话+文本相同+120s 内"去重（DSH 事件不带 `requestId`，见 §9.4）。
- **加密**：SQLCipher 整库；DB 口令 = Keystore 内 AES-GCM 密钥包裹的随机 32B（密文存 ESP）。转录含命令与路径，字段级易漏；`allowBackup=false` + `dataExtractionRules` 排除 DB/ESP；schema 导出 `schemas/` 入 review。

## 6. 安全

| 资产 | 存储 | 保护 |
|------|------|------|
| P-256 私钥 | Android Keystore（TEE/StrongBox） | 不可导出；`setUserAuthenticationRequired(false)`（通知动作需无人值守签名） |
| deviceId / spkiSha256 / 地址 | EncryptedSharedPreferences | 主密钥在 Keystore；禁备份 |
| Room 缓存 | SQLCipher | 口令经 Keystore 包裹 |
| 通知内容 | 系统 | `VISIBILITY_PRIVATE` + `publicVersion` 只显示"Agent 请求敏感操作" |
| 截图 | — | 聊天页可选 `FLAG_SECURE`（默认关），审批页默认开 |

- **生物识别门（默认对"允许"开启）**：`BiometricPrompt(BIOMETRIC_STRONG or DEVICE_CREDENTIAL)`，解锁窗口 60s 复用避免连批反复弹；通知路径不能弹窗口 → 用平台 `Notification.Action.Builder#setAuthenticationRequired(true)`（**Android 12 / API 31+**；低版本退化为"点通知开 App 再指纹"），由系统在触发 PendingIntent 前强制解锁。
- **撤销 wipe**（验收 5）：`evt device.revoked{deviceId}` 或 `4401` → 关 WS/停 FGS → `keys.destroy()` → 删该桌面 Room+ESP → 清 Coil → 回配对页；其他桌面不受影响。
- 剪贴板复制命令 `setSensitive(true)`（API 33+）+ 提示；`android:exported=false` 全量，仅深链 Launcher 导出并校验来源。
- root 立场：不主动检测，仅当 `KeyInfo.isInsideSecureHardware==false` 在设备页提示；威胁模型只覆盖"设备丢失 + 无 root"。
- 日志：release 只记帧元数据（`t/sid/ev`/长度），**不记 `d`/`p` 内容**；诊断包导出前脱敏。

## 7. 通知与后台保活

### 7.1 通道与审批通知

| 通道 | 重要性 | 用途 |
|------|--------|------|
| `approvals` | HIGH + 声音/振动 | 审批/提问（可操作、倒计时） |
| `activity` | DEFAULT | 会话结束/出错/被中断 |
| `connection` | LOW | FGS 常驻连接（不可关闭） |

`POST_NOTIFICATIONS`（API 33+）首启引导；**被拒**：FGS 仍可运行但通知可能被系统/ROM 抑制（不可假设可见），审批降级为"开 App 才能操作"，启动时红条告知 + "去设置"，不静默失败。

```kotlin
fun approvalNotification(p: PendingApproval, s: SessionSummary): Notification {
    val nid = p.approvalId.hashCode()                                  // 每个审批独立 notification id
    val open = PendingIntent.getActivity(ctx, nid, deepLink(p.sessionId, p.approvalId), FLAG_IMMUTABLE)
    fun act(label: String, d: Decision): NotificationCompat.Action {
        val pi = PendingIntent.getBroadcast(ctx, nid xor d.ordinal,   // 唯一 requestCode，防多审批串扰
            Intent(ctx, ApprovalActionReceiver::class.java)
                .putExtra(EXTRA_APPROVAL, p.approvalId).putExtra(EXTRA_SESSION, p.sessionId).putExtra(EXTRA_CALL, p.callId)
                .putExtra(EXTRA_DECISION, d.name).putExtra(EXTRA_REQUEST_ID, Ulid.next()),   // 一次操作一个 requestId
            FLAG_IMMUTABLE or FLAG_UPDATE_CURRENT)
        return if (prefs.biometricApproval && Build.VERSION.SDK_INT >= 31)
            platformActionWithAuth(icon, label, pi)                    // Notification.Action.Builder(…).setAuthenticationRequired(true)
        else NotificationCompat.Action.Builder(icon, label, pi).build() // <31：点通知开 App 再指纹
    }
    return NotificationCompat.Builder(ctx, CH_APPROVALS)
        .setSmallIcon(R.drawable.ic_shield).setContentTitle("${s.title} · 需要审批")
        .setContentText(p.context.command ?: p.context.path ?: p.toolName)
        .setCategory(CATEGORY_EVENT).setPriority(PRIORITY_HIGH).setContentIntent(open).setAutoCancel(true)
        .setUsesChronometer(true).setChronometerCountDown(true).setWhen(p.expiresAt)    // 系统自绘倒计时，进程死了也在走
        .setVisibility(VISIBILITY_PRIVATE).setPublicVersion(publicVersion(s))
        .addAction(act("拒绝", Decision.DENY)).addAction(act("允许", Decision.ALLOW)).build()
}
```

- `context.enriched == false` 时正文写"信息不完整，请在 App 内核对"，不给一键允许；过期清理由重连 reconcile 或 `AlarmManager.setExactAndAllowWhileIdle` 兜底 `cancel`。

### 7.2 前台服务类型：`specialUse` 而非 `dataSync`

| 方案 | Android 14 | Android 15+ | 结论 |
|------|------------|-------------|------|
| `dataSync` | 允许（需声明） | **6h/24h 上限**，超时 `onTimeout()` 必须停服 | 否决：常驻必超限（01 D8） |
| `specialUse` | 允许（`FOREGROUND_SERVICE_SPECIAL_USE` + `PROPERTY_SPECIAL_USE_FGS_SUBTYPE`） | 无时长上限；不在 Android 15 boot-start 禁用清单（dataSync/camera/mediaPlayback/phoneCall/mediaProjection/microphone） | **采用**；Play 需申报，本项目侧载（D8） |
| `connectedDevice`/`remoteMessaging` | 语义不符 | — | 否决 |

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE"/>
<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>
<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"/>
<service android:name=".service.LinkService" android:exported="false" android:foregroundServiceType="specialUse">
  <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
            android:value="Persistent WSS to a paired LAN DSH desktop for remote observe/approve"/>
</service>
<receiver android:name=".notify.ApprovalActionReceiver" android:exported="false"/>
```

- API 34+ 用 `ServiceCompat.startForeground(this, ID, n, FOREGROUND_SERVICE_TYPE_SPECIAL_USE)`；26–33 走两参 `startForeground`；设置可关"常驻连接"→ 停 FGS 改前台连接（省电模式）。

### 7.3 进程已死时的通知操作

```
用户点"允许"（进程可能已被杀）
  PendingIntent.getBroadcast ─► ApprovalActionReceiver(exported=false)
    ① 读 Room 的 PendingApproval（校验 expiresAt，过期改发"已超时"通知）
    ② goAsync() + IO 预算 8s：Keystore 读密钥 → WSS/TLS(SPKI 校验) → challenge → auth → ready
       → req approval.answer{requestId, sessionId, callId, decision:"allow"}
    ③ 成功 cancel 通知；失败改发"打开 App 处理"通知并标 failure
  runCatching { startForegroundService(LinkService) }    // 提高优先级/网络可用性
    （通知操作属用户主动交互，通常允许启 FGS；若抛
     ForegroundServiceStartNotAllowedException 则退化为 goAsync 直连）
```

- 同一 `approvalId` 重复点击：Receiver 内存 Set + Room 状态位去重；即使双发，`requestId` 幂等 + 桌面已决也会收敛。
- 冷启动 ≈0.6–1.2s（TLS+Keystore+1.5 RTT），满足验收"<3s 可操作"；重连/启动/FGS 重启后**必须**调 `approval.pending` 补拉（03 §5.3 即为此设计）。

### 7.4 Doze、电池、FCM

- FGS 让进程脱离 idle 判定；OEM（小米/华为/OPPO）仍会杀 → 设置页引导"自启动 + 不省电 + 锁后台"，诊断显示最后心跳时间。
- 电池优化豁免：release 走"设置→电池→不受限制"引导（避开 Play 政策），侧载可直接跳 `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`；`RECEIVE_BOOT_COMPLETED` 仅用户开"开机自连"时注册并启 `specialUse` FGS（Android 15 允许）。
- 保活：`OkHttp.pingInterval(20s)` 的 WS 控制帧打 NAT（不占协议）；应用层 `ping/pong{ts}` 每 60s 仅在需测 RTT/时钟时发。
- v2 FCM：仅 `fcm` flavor + 用户配置自建中继；数据消息只含 `{"desktopId":"…"}` 脱敏信标，收到后拉短时 FGS 重连再 `approval.pending`（不放正文，D10）。

## 8. UI/UX 设计

### 8.1 导航与屏幕

```
Pairing ─► Board ─► Chat ─► ApprovalSheet / QuestionSheet（通知可直达）
              │  ▲
              ├─► Desktops（多桌面切换）
              └─► Settings ─► Devices ─► Audit / ConnectionDiagnostics / NotificationBatteryGuide
Blocked（撤销/证书变更/版本不支持）──► 重新配对
```

| 屏幕 | 内容 | 空/错/离线 |
|------|------|-----------|
| Pairing | 扫码/手动、指纹与 6 位码核对、`/v1/health` 探测 | 二维码过期、`pairingOpen=false`、`insecure` 红警 |
| Board | 工作区分组、会话卡、状态 chip、筛选 | 引导配对；离线=缓存 + 横幅 |
| Chat | 转录、流式、思考折叠、工具卡、审批内联、Stop、图片 | 骨架；`RESYNC` 提示；发送禁用条件 |
| Approval/Question Sheet | 命令/路径/原因、倒计时、拒绝/允许、信息不完整确认 | 已决/超时/桌面已处理 → 收起 + toast |
| Desktops | 桌面卡（hostname + 指纹短码 + 最近在线） | 离线灰显，可重连 |
| Settings/Devices/Audit | 通知/省电/生物识别/清缓存/撤销/审计 | 非 admin 隐藏设备与审计 |
| Blocked | 原因 + 唯一动作（重配对/升级） | — |

### 8.2 ASCII 线框

**配对（扫码 / 手动）**
```
┌─ 配对新桌面 ────────────────────────────────┐
│  [ 扫码 ]  [ 手动输入 ]                       │
│   ╭──────────────╮  对准桌面"手机遥控"面板    │
│   │ ▓▓ ▞▚ ▓▓ ▞▚ │  二维码（CameraX+ML Kit）  │
│   ╰──────────────╯  仅面板打开配对时有效(120s)│
└──────────────────────────────────────────────┘
┌─ 核对桌面（手动输入同理）────────────────────┐
│ 桌面  DESKTOP-7F3A  192.168.1.23:52490       │
│ 指纹  3F 9A C2 71 0B 88 D4 5E（须与电脑一致） │
│ 校验码 482913    角色 operator + approver     │
│ ⚠ 未启用 TLS（insecure），仅调试网络可用       │
│ [ 取消 ]                    [ 配对并连接 ]    │
└──────────────────────────────────────────────┘
```

**会话看板（含桌面切换）**
```
┌─ DSH 遥控器   ▾ DESKTOP-7F3A ● 已连接 ───────┐
│ ⚠ 离线 · 显示缓存 · 正在重连（第 2 次）        │
│ 工作区 · proj/app                             │
│ ◆ 修复登录超时   waiting_approval  ⏱2m       │
│    bash · rm -rf build          [去处理]      │
│ ● 重构上传模块   running          ⏱12s       │
│ ○ 整理文档       idle             ⏱2h        │
│ ▲ 抓取失败       error            ⏱5m        │
│ [+] 新建会话                   [⚙] [设备]     │
└──────────────────────────────────────────────┘
```

**聊天（流式 + 工具卡 + 审批内联）**
```
┌─ ← 修复登录超时     ● running   ⏹ 停止  ⋮ ──┐
│ 你    把测试补上，顺便修一下超时               │
│ 助手  我会先检查现有测试…                      │
│   ▸ 思考过程（折叠 · 2.1k 字符）               │
│   ┌─ bash · 待审批 ───────────── 00:38 ──┐  │
│   │ rm -rf build      [拒绝]  [允许 🔒]    │  │
│   └────────────────────────────────────────┘  │
│   继续排查：超时来自 …▍                        │
│ [📷] [ 输入消息…                    ] [→]     │
│ 离线 · 2 条待发送 (outbox)                    │
└───────────────────────────────────────────────┘
```

**审批 sheet / 提问 sheet**
```
┌─ 审批请求 ─────────────────────  ⏳ 00:38 ─┐
│ bash · workspace-write · proj/app            │
│   $ rm -rf build                             │
│ 原因  sandbox escalation                     │
│ ⚠ 信息不完整（enriched=false）：先在电脑端     │
│   核对命令内容                                │
│ [ ] 我已核对（勾选后才能允许）                 │
│ [ 拒绝 ]                    [ 允许 (🔒) ]     │
└──────────────────────────────────────────────┘
┌─ Agent 提问 ───────────────────  ⏳ 00:52 ─┐
│ 选择要运行的测试范围（单选）                   │
│  ○ 仅本次改动   ● 全部   ○ 自定义…            │
│                    [ 取消 ]   [ 提交 ]        │
└──────────────────────────────────────────────┘
```

**设备 / 设置 / 审计**
```
┌─ 设置 ───────────────────────────────────────┐
│ 通知 [审批高优][活动][连接状态]                │
│ 审批 [x] 允许需生物识别 [x] 不完整二次确认     │
│ 后台 [x] 常驻连接(前台服务) [ 电池优化引导 ]   │
│ 安全 [ ] 聊天页禁止截屏    [ 清除本地缓存 ]    │
│ 桌面 DESKTOP-7F3A approver ●        ⚙     │
│      MACBOOK      viewer            ○  ⚙     │
│ [ + 配对新桌面 ]                               │
├─ 设备与审计（仅 admin）───────────────────────┤
│ Pixel 8 operator 在线 2h 前           [撤销]   │
│ 14:02 Pixel 8 approval.answer allow ses_1 成功 │
│ 14:01 Pixel 8 session.prompt ses_1 成功 220ms  │
└───────────────────────────────────────────────┘
```

### 8.3 设计系统、i18n、无障碍、深链

- Material 3 dynamic color（12+ 取壁纸色，以下用品牌色）；深色跟随系统 + 手动覆盖；targetSdk 35 强制 edge-to-edge → 全屏 `WindowInsets.safeDrawing`。
- i18n：`values/`(en) + `values-zh-rCN/` + `values-zh-rTW/`；协议枚举（`status`、`toolName`）不翻译，映射本地化标签；时间用用户时区。
- 无障碍：icon-only 按钮必带 `contentDescription`；状态 chip 用 `semantics{stateDescription}`；触控 ≥48dp；流式 `liveRegion=POLITE` 且 2s 节流播报；错误 `error()` 语义；对比度 ≥4.5:1。
- 深链：`dshremote://pair?v=1&host=<ip>&port=52490&fp=<sha256>&nonce=<…>&code=482913&exp=<unix>`（与 04 §7.1 的二维码内容完全一致；扫码与手动输入共用同一 parser）与 `dshremote://session/<desktopId>/<sessionId>?approval=<id>`；通知用 `TaskStackBuilder` 建返回栈。

## 9. 关键交互细节

### 9.1 流式渲染与滚动

- delta 不逐帧进 Compose：`DeltaAccumulator` 追加到最后一个同类块，**50ms 或 ≥1KB flush**（服务端已 30–60ms 合帧，客户端再兜一层防抖）。
- 块列表 `ImmutableList`，流式块 key 固定（`"streaming"`），只改字符串 → 仅该 `Text` 重组；markdown 只做代码围栏/粗体轻量增量解析，围栏未闭合按纯文本渲染；30s 无增长但 `running` 显示"等待模型…"骨架。

| 滚动状态 | 行为 |
|----------|------|
| 距底 ≤1 屏 | 自动跟随，`scrollToItem(last)` 无动画 |
| 上滑 >1 屏 | 暂停跟随 + "↓ 新内容"浮动按钮（未读计数） |
| 回底 / 发消息 / 切会话 | 恢复跟随、清零、回底；键盘弹起用 `imePadding` 保持底部锚定 |

### 9.2 工具卡片状态

| 状态 | 数据来源 | 展示 |
|------|----------|------|
| running | 有 `tool.call` 无 `tool.result` | 旋转器 + 参数折叠（>6 行折叠） |
| awaiting_approval | `evt approval.request` 同 `callId` | 内联按钮 + 倒计时 |
| ok / error | `tool.result.ok` | ✓/▲ + 结果前 3 行 + 展开 |
| denied | `approval.resolved{decision:"deny"}` | ⊘ "已拒绝（by …）" |
| expired | 本地 `expiresAt` 过 | 灰显"已超时，桌面可能已处理" |

工具参数增量只更新预览，**以持久 `tool.call.args` 为准**（03 §6.3）；工具名→图标映射在 `core:design`，未知工具用通用 icon + 原名。

### 9.3 审批倒计时与超时回落

| 事件 | 处理 |
|------|------|
| `evt approval.request` | 落库；`expiresAt = serverNow + expiresInMs`；推通知；前台会话内联 |
| 用户点允许 | 生物识别（若开启）→ `approval.answer{requestId,sessionId,callId,decision}`；`res.ok` 后乐观"已提交"等 `approval.resolved` |
| `approval.resolved{by:"desktop"}` | **立即收起 sheet + cancel 通知** + 轻提示"已在桌面处理"（不报错） |
| `by:"phone"`（其他设备） | 同上，"已由另一台手机处理" |
| `decision:"timeout"/"cancelled"` | 收起 + 禁用按钮 |
| 本地倒计时归零仍未决 | 置灰；10s 后 `approval.pending` 校正（不自行判死） |
| 重连/启动 | `approval.pending` 补拉，与服务端求并集 |

- **二次确认**：`context.enriched == false` → "允许"禁用，必须勾"我已核对"（状态不持久）；`sandboxMode=danger-full-access` 或命中危险命令（`rm -rf /`、`curl|sh`、写系统目录）→ 红色风险样式 + 长按 1s。
- **角色门**：`ready.device.role` 非 approver/admin 或 `device.self` 返回的 `actions` 里没有 `approval.answer` → 通知降为只读（`activity` 通道）。

### 9.4 多桌面 / 离线 / 分页

- 同时只维持 **1 条活跃 WSS**（省电，避免 4 流上限被摊薄）；其余 ≤3 个配置在 Room，切换时各自保留 `SyncCursor` 与缓存；审批通知带 `desktopId`，点开自动切桌面再开会话。
- 横幅三态：`离线·显示缓存` / `重连中（第 n 次）` / `桌面重载中`，可点开诊断（错误码+时间+建议）；outbox 指示"n 条待发送"，可删/重试；本地乐观 `user` 块与 echo 合并规则见 §5（宁可重复可见，不可吞消息）。
- **分页**：`snapshot.hasMore=true` 时用 `session.page{beforeSeq}`（03 §5.2）向上加载历史；滚动到顶触发，`hasMore=false` 停止。内存窗口 ≤600 块，超出用 Room keyset 分页（`entrySeq < ?`）并保留 `cursor` 以便回补。

## 10. 测试

| 层 | 内容 | 工具 |
|----|------|------|
| 编解码 | 03 §10 全部示例原样 decode→语义往返；未知 `t`→`4001`；未知字段忽略；`v≠1` 拒绝 | JUnit5 + 固定 fixture |
| 状态机 | §3.2 转移表逐行；4401→Blocked+wipe；draining 定时；退避/jitter 边界（mock 时钟） | Turbine + coroutines-test |
| 签名 | `DSH1` 字符串（含 query）逐字符断言；JVM 软密钥验签；nonce 唯一；时间戳用 offset | JUnit5 + BouncyCastle(test) |
| 协议一致性 | `:testing:fake-dsh`：MockWebServer + `okhttp-tls` 自签，实现 5 个端点最小语义；服务端侧独立验签、nonce 重放返回 401 | MockWebServer/okhttp-tls |
| 数据 / UI | 幂等 upsert、outbox 复用 `requestId`、LRU、SQLCipher 头部非明文；审批倒计时、桌面已处理收起、流式不 jank（`mainClock`）、深链 | Room testing/Robolectric；Compose UI Test |
| 安全 / 性能 | release 无 cleartext、证书变更→Blocked、撤销后无残留、日志脱敏；冷启动 TTI ≤1.2s、滚动 60fps、重组 ≤20/s | 静态断言；Macrobenchmark + baseline profile |
| 自适应 | compact / medium / expanded 三档 snapshot（Board/Chat/Approval/Settings）；三栏 pane 可见性；字体 1.3/2.0；分屏降级 | Compose Previews + Roborazzi；Compose UI Test |
| 架构边界 | feature 互不依赖、core:network 无 Room/Compose、VM 无 DAO、UI 无 OkHttp | Konsist（[09 §8](09-SOLID架构与扩展点.md)） |

协议 fixture 与 docs/03 同步 review：改协议必须改 fixture；真实联调记录 `dshVersion`，漂移由插件吸收、不在 App 打补丁。

双端回归：X200 Pro mini（compact）与 Pad2（expanded）各跑一遍 [10 §14](10-多端自适应设计.md) 验收；`adb shell wm size/density` 覆盖 medium 断点；平板键盘与分屏纳入 CI 冒烟（Robolectric 或真机 farm）。

## 11. 性能与电量预算

| 指标 | 目标 | 手段 |
|------|------|------|
| 冷启动 → 看板 | ≤1.2s | baseline profile；先渲染缓存再请求；Hilt 懒初始化 |
| 流式首字 | 同 Wi-Fi ≤1.5s（验收 2） | 单 WS 多路复用；服务端合帧 + 客户端 50ms 抖动 |
| 重组 / 内存 | ≤20 次/s；单会话 ≤600 块 / ≤8MB | 一元 `StateFlow` + `ImmutableList` + 稳定 key；窗口化 + keyset 分页；图片交给 Coil |
| 图片 | 上传 ≤1600px / ≤256KiB 内联 | API 28+ 用 `ImageDecoder` 采样，26/27 走 `BitmapFactory`；大图走 blob 磁盘缓存 |
| 空闲耗电 | ≈0.6–1.2%/h | 20s WS 控制 ping、无轮询、无空转定时器；背压丢弃中间 delta |
| 重连 / Doze | 30s 内恢复；屏幕关仍可达 | 指数退避 + ±30% jitter；`specialUse` FGS + 可选电池豁免；v2 FCM 兜底 |
| 包体 | ≤12MB（无 fcm flavor） | R8 + resource shrink；ML Kit bundled 模型 ~2.4MB 为最大单项 |

## 12. 交付与 CI

- **分发**：侧载 APK（GitHub Releases），不依赖 Play（D8）；签名 keystore 存 CI secret；`versionCode=runNumber`、`versionName=0.1.<run>`；`applicationId com.dshremote.app`。
- **Flavor**：`main`（无 Firebase）与 `fcm`（v2 中继，默认不打）；`debug` 允许 `allowInsecure` 与假桌面，`release` 关闭。
- **CI**：`assembleRelease`、`bundleRelease`、`testDebugUnitTest`、`lintRelease`、`ktlintCheck`、`detekt`、`dependency-analysis`、`apiCheck`；nightly 跑 API 34/35 模拟器 `connectedAndroidTest`。
- **R8（serialization）**：

```proguard
-keepattributes *Annotation*, InnerClasses
-keep,includedescriptorclasses class **$$serializer { *; }
-keepclassmembers class ** { *** Companion; }
-keepclasseswithmembers class ** { kotlinx.serialization.KSerializer serializer(...); }
-keepclassmembers class * { @kotlinx.serialization.SerialName <fields>; }
-dontwarn okhttp3.internal.platform.** -dontwarn org.conscrypt.**
```

- 发布门禁：协议 fixture 全绿、baseline profile 重生成、lint 零 error、detekt 零 blocker、`apksigner verify` 复检；崩溃上报默认关闭，可选"本地诊断包"（脱敏日志 + 版本矩阵）。

## 13. 风险与未决项

**协议/规格一致性（本稿按 03/04 修订版，以下均已解决）**

1. **审批模型**：01 D7、02 §3.3、04 §10 统一为"前置应答者先声明接管 → 手机优先 → 45s 超时/离线/异常 `next()` 回落桌面"，**不做手机-桌面赛跑**；03 §6.4 保留 `approval.resolved.by=desktop` 用于桌面接管后的收敛。
2. **02 命名**已改：`session.open{sinceSeq}`、`snapshot` / `item{kind:"entry"|"delta"}`、`PromptPart{type:"blob"}`、`server.draining`。
3. **03 已澄清**：30s 是服务端处理上限、15s/20s 是客户端超时；`context.enriched` 入字段表；默认角色 `approver`（累积含 operator）；`allow|deny → allowed-once|rejected` 已写明；签名固定 DER；blob 的 query 原样参与签名；`ready.device.actions` 直接下发；`ApprovalView/QuestionView` 入 schema；`session.get.projections` 至少含 `inbox`。
4. **反向翻页**：v1 新增 `session.page{beforeSeq}`（03 §5.2），§9.4 的"只能看最近 50 条"降级不再需要。
5. **配对**：`POST /v1/pair` 异步（202 + `GET /v1/pair/status`），桌面确认走面板内部路由；04 §7.1 给出二维码字段。
6. **审批模式**：`phone-first | observe | off` 三态，01/03/04/08 已统一。
7. **QR 载荷**：04 §7.1 已定义，§8.3 深链已逐字段对齐。
8. **交叉引用**：04/07 已存在；03 §9 的引用有效。

**工程风险**

| # | 风险 | 影响 | 缓解 |
|---|------|------|------|
| R1 | OEM 省电杀 FGS | 通知不到、审批超时 | 引导页 + 自启动白名单 + 电池豁免 + 诊断"最后心跳" |
| R2 | `specialUse` 上 Play 需申报 | 无法上架 Play | 侧载分发（OD-1）；未来上架补用途说明 |
| R3 | 冷启动通知操作超 8s | 审批失败 | goAsync + FGS 双路径，失败降级"开 App"，真机压测 |
| R4 | 自签证书轮换=必须重配对 | 用户困惑 | `CERT_CHANGED` 引导 + 重配对向导 |
| R5 | SQLCipher 原生库不支持 16KB page（Android 15+） | 启动崩溃 | 选支持 16KB 的版本；CI 加 16KB 模拟器冒烟 |
| R6 | `EncryptedSharedPreferences` 处于 alpha | 长期兼容 | 抽象 KV 接口，必要时换手写 Keystore+AES |
| R7 | 签名 ±300s 时间窗、设备无网络时钟 | 401 | `DshClock` 用 `serverTime` 校正；提示校时 |
| R8 | `maxStreams=4` + LRU 关流 | 回看尾部暂缺 | 重开带 `sinceSeq`，UI 显示"重新同步" |
| R9 | 倒计时以 `expiresInMs` 为准 | 与桌面实际超时不一致 | 以 `approval.resolved{timeout}` 为最终真相 |

**产品未决项**：① "仅观察"模式是否足够（还是需要"桌面优先、手机可接管"的第三种交互）；② "全部断开"一键 panic 是否保留（本文已设计）；③ FCM 中继是否进 v1（当前按 v0.1 纯 LAN）；④ 手机端删除会话（协议只有 `session.rename`，无 delete）；⑤ 图片保留时长与"清除缓存"粒度；⑥ 长流式输出下无障碍播报默认开关。
