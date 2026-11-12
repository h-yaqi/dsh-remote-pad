package dev.dsh.remote.net

import dev.dsh.remote.model.HealthInfo
import dev.dsh.remote.model.PairResult
import dev.dsh.remote.model.ReadyInfo
import dev.dsh.remote.model.RemoteException
import dev.dsh.remote.model.parseHealth
import dev.dsh.remote.model.parseReady
import dev.dsh.remote.security.DeviceKey
import dev.dsh.remote.store.Profile
import dev.dsh.remote.util.DshJson
import dev.dsh.remote.util.bool
import dev.dsh.remote.util.intOr
import dev.dsh.remote.util.lng
import dev.dsh.remote.util.obj
import dev.dsh.remote.util.parseJsonObject
import dev.dsh.remote.util.str
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** 服务端下行消息（除 req/res 关联外的所有帧）。 */
sealed interface RemoteMsg {
    data class ReadyMsg(val info: ReadyInfo) : RemoteMsg
    data class EvtMsg(val seq: Long, val ev: String, val d: JsonObject) : RemoteMsg
    data class SnapshotMsg(val sid: String, val d: JsonObject) : RemoteMsg
    data class ItemMsg(val sid: String, val seq: Long?, val d: JsonObject) : RemoteMsg
    data class EndMsg(val sid: String, val reason: String?) : RemoteMsg
    data class StreamErrMsg(val sid: String, val e: JsonObject) : RemoteMsg
    data class ClosedMsg(val code: Int, val reason: String) : RemoteMsg
    data class FailedMsg(val message: String) : RemoteMsg
}

/**
 * 桌面插件协议客户端（03 §2–§3）：
 * - health / pair：HTTPS + SPKI 指纹固定（首配 TOFU 或二维码 fp，随后校验 health.tls.sha256）
 * - connect：WSS challenge → auth(ECDSA DER over nonce) → ready
 * - request：一元 req/res 关联 + 超时
 */
class RemoteClient(private val deviceKey: DeviceKey) {

    private val _frames = MutableSharedFlow<RemoteMsg>(extraBufferCapacity = 512)
    val frames: SharedFlow<RemoteMsg> = _frames.asSharedFlow()

    private val pending = ConcurrentHashMap<String, CompletableDeferred<JsonObject>>()
    private val requestCounter = AtomicInteger(0)
    private val streamCounter = AtomicInteger(0)

    @Volatile
    private var webSocket: WebSocket? = null

    @Volatile
    private var ready: ReadyInfo? = null

    private var httpClient: OkHttpClient? = null
    private var readyDeferred: CompletableDeferred<ReadyInfo>? = null
    private var closedDeferred: CompletableDeferred<Unit>? = null
    private var currentProfile: Profile? = null

    // ------------------------------------------------------------------
    // HTTP：health / pair
    // ------------------------------------------------------------------

    /**
     * GET /v1/health�?     * - �?[expectedPin]：TOFU 模式，记录握手观察到�?SPKI，并校验与响应声明一致；
     * - �?[expectedPin]（来自二维码 fp）：直接�?SPKI 固定校验，防中间人�?     */
    suspend fun health(
        host: String,
        port: Int,
        expectedPin: ByteArray? = null,
        expectedFpB64: String? = null,
    ): HealthInfo = withContext(Dispatchers.IO) {
        val observed = AtomicReference<ByteArray?>(null)
        val client = Net.client(pinned = expectedPin, onObserved = { pin -> observed.set(pin) })
        try {
            val request = Request.Builder()
                .url("https://$host:$port/v1/health")
                .get()
                .build()
            client.newCall(request).execute().use { response ->
                val bodyText = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    throw RemoteException("健康检查失败（HTTP ${response.code}）", "UNAVAILABLE")
                }
                val json = parseJsonObject(bodyText)
                    ?: throw RemoteException("健康检查响应不是合法 JSON", "PROTOCOL")
                val info = parseHealth(json)
                if (info.insecure) {
                    throw RemoteException("桌面处于明文(insecure)模式，本版本仅支持 TLS", "VERSION_UNSUPPORTED")
                }
                val observedB64 = observed.get()?.let { Net.b64Url(it) }
                val declared = info.tlsSha256?.let { Net.normalizeB64(it) }

                if (expectedFpB64 != null) {
                    val expected = Net.normalizeB64(expectedFpB64)
                    if (declared != null && declared != expected) {
                        throw RemoteException("二维码中的证书指纹与桌面证书不一致（疑似中间人）", "CERT_CHANGED")
                    }
                    if (observedB64 != null && observedB64 != expected) {
                        throw RemoteException("二维码中的证书指纹与握手证书不一致（疑似中间人）", "CERT_CHANGED")
                    }
                    return@withContext info.copy(tlsSha256 = expected)
                }

                if (declared != null && observedB64 != null && declared != observedB64) {
                    throw RemoteException("证书指纹与桌面声明不一致（疑似中间人）", "CERT_CHANGED")
                }
                val pin = declared ?: observedB64
                    ?: throw RemoteException("无法获取桌面证书指纹", "CERT_INVALID")
                info.copy(tlsSha256 = pin)
            }
        } finally {
            Net.shutdown(client)
        }
    }

    /**
     * POST /v1/pair�?3 §3.1）：
     * 1) �?health �?SPKI / 校验 TLS（若二维码带 fp 则按其固定）�?     * 2) 用固定的 pin �?client 上传公钥�?     * 3) 兼容两种返回：直�?200 {deviceId,role} �?202 pending + 轮询 /v1/pair/status�?     */
    suspend fun pair(
        host: String,
        port: Int,
        nonce: String,
        code: String,
        deviceName: String,
        expectedFpB64: String? = null,
    ): PairResult = withContext(Dispatchers.IO) {
        val expectedPin = expectedFpB64?.let { Net.pinBytes(Net.normalizeB64(it)) }
        if (expectedFpB64 != null && expectedPin == null) {
            throw RemoteException("二维码中的证书指纹格式无效", "CERT_INVALID")
        }
        val health = health(host, port, expectedPin, expectedFpB64)
        val pin = Net.pinBytes(health.tlsSha256 ?: "")
            ?: throw RemoteException("桌面证书指纹格式无效", "CERT_INVALID")
        val client = Net.client(pinned = pin)
        try {
            val body = buildJsonObject {
                put("v", 1)
                put("nonce", nonce.trim())
                put("code", code.trim())
                putJsonObject("device") {
                    put("name", deviceName.trim().ifBlank { "vivo Pad2" })
                    put("platform", "android")
                    put("appVersion", APP_VERSION)
                    put("publicKey", deviceKey.publicKeyDerB64Url())
                }
            }
            val request = Request.Builder()
                .url("https://$host:$port/v1/pair")
                .post(body.toString().toRequestBody(JSON_MEDIA))
                .build()
            val response = client.newCall(request).execute()
            response.use { resp ->
                val text = resp.body?.string().orEmpty()
                val json = parseJsonObject(text)
                if (!resp.isSuccessful) {
                    val errorObj = json?.obj("e")
                    val state = json?.str("state")
                    val message = errorObj?.str("msg")
                        ?: when (state) {
                            "denied" -> "配对被桌面拒绝"
                            "expired" -> "配对码已过期，请在桌面重新生成"
                            else -> "配对失败（HTTP ${resp.code}）"
                        }
                    throw RemoteException(message, errorObj?.str("code") ?: "PAIR_FAILED")
                }
                val deviceId = json?.str("deviceId")
                if (deviceId != null) {
                    return@withContext PairResult(
                        deviceId = deviceId,
                        role = json.str("role") ?: "approver",
                        spkiSha256 = Net.normalizeB64(health.tlsSha256 ?: ""),
                    )
                }
                val pairingId = json?.str("pairingId")
                    ?: throw RemoteException("配对响应缺少 deviceId / pairingId", "PROTOCOL")
                val expiresInMs = json.lng("expiresInMs") ?: 120_000L
                val pollAfterMs = json.lng("pollAfterMs") ?: 1_000L
                pollPairing(client, host, port, pairingId, pollAfterMs, expiresInMs, health)
            }
        } finally {
            Net.shutdown(client)
        }
    }

    private suspend fun pollPairing(
        client: OkHttpClient,
        host: String,
        port: Int,
        pairingId: String,
        pollAfterMs: Long,
        expiresInMs: Long,
        health: HealthInfo,
    ): PairResult {
        val deadline = System.currentTimeMillis() + expiresInMs
        while (System.currentTimeMillis() < deadline) {
            delay(pollAfterMs.coerceIn(300L, 3_000L))
            val request = Request.Builder()
                .url("https://$host:$port/v1/pair/status?pairingId=$pairingId")
                .get()
                .build()
            client.newCall(request).execute().use { response ->
                val json = parseJsonObject(response.body?.string().orEmpty())
                if (!response.isSuccessful) {
                    throw RemoteException("配对状态查询失败（HTTP ${response.code}）", "UNAVAILABLE")
                }
                val state = json?.str("state")
                if (state == "approved") {
                    val deviceId = json?.str("deviceId")
                        ?: throw RemoteException("配对已批准但缺少 deviceId", "PROTOCOL")
                    return PairResult(
                        deviceId = deviceId,
                        role = json?.str("role") ?: "approver",
                        spkiSha256 = Net.normalizeB64(health.tlsSha256 ?: ""),
                    )
                }
                if (state == "denied") throw RemoteException("配对被桌面拒绝", "PAIR_DENIED")
                if (state == "expired") {
                    throw RemoteException("配对码已过期，请在桌面重新生成", "PAIR_EXPIRED")
                }
            }
        }
        throw RemoteException("等待桌面确认配对超时", "TIMEOUT", retryable = true)
    }

    // ------------------------------------------------------------------
    // WSS：connect / auth / ready
    // ------------------------------------------------------------------

    /** 建立 WSS 并完�?challenge/auth/ready。返�?ready 信息�?*/
    suspend fun connect(profile: Profile): ReadyInfo {
        close()
        currentProfile = profile
        val pin = Net.pinBytes(profile.spkiSha256)
            ?: throw RemoteException("本地保存的证书指纹无效，请重新配对", "CERT_INVALID")
        val client = Net.client(pinned = pin, webSocket = true)
        httpClient = client
        val readyDef = CompletableDeferred<ReadyInfo>()
        readyDeferred = readyDef
        closedDeferred = CompletableDeferred()
        val socket = client.newWebSocket(
            Request.Builder().url("wss://${profile.host}:${profile.port}/v1/ws").build(),
            WsListener(),
        )
        webSocket = socket
        return try {
            withTimeout(20_000L) { readyDef.await() }
        } catch (e: TimeoutCancellationException) {
            close()
            throw RemoteException("连接桌面超时", "TIMEOUT", retryable = true)
        }
    }

    /** 挂起直到当前连接关闭（用�?ViewModel 的自动重连循环）�?*/
    suspend fun awaitDisconnect() {
        closedDeferred?.await()
    }

    val isReady: Boolean get() = ready != null

    val readyInfo: ReadyInfo? get() = ready

    /** 一元请求：req/res 关联 + 超时（读 15s / �?20s，由调用方传入）�?*/
    suspend fun request(method: String, params: JsonObject, timeoutMs: Long = 15_000L): JsonObject {
        val socket = webSocket
            ?: throw RemoteException("尚未连接桌面", "UNAVAILABLE")
        if (ready == null) throw RemoteException("尚未完成认证", "UNAUTHENTICATED")
        val id = "c${requestCounter.incrementAndGet()}"
        val deferred = CompletableDeferred<JsonObject>()
        pending[id] = deferred
        val frame = buildJsonObject {
            put("v", 1)
            put("t", "req")
            put("id", id)
            put("m", method)
            put("p", params)
        }
        if (!socket.send(frame.toString())) {
            pending.remove(id)
            throw RemoteException("请求发送失败", "UNAVAILABLE", retryable = true)
        }
        return try {
            withTimeout(timeoutMs) { deferred.await() }
        } catch (e: TimeoutCancellationException) {
            throw RemoteException("请求超时：$method", "TIMEOUT", retryable = true)
        } finally {
            pending.remove(id)
        }
    }

    // ------------------------------------------------------------------
    // 流：session.open / cancel
    // ------------------------------------------------------------------

    /** 发�?open 帧，返回本地 streamId（sid）�?*/
    fun openStream(sessionId: String, sinceSeq: Long?, maxMessages: Int = 50): String {
        val socket = webSocket ?: throw RemoteException("尚未连接桌面", "UNAVAILABLE")
        val sid = "st${streamCounter.incrementAndGet()}"
        val params = buildJsonObject {
            put("sessionId", sessionId)
            if (sinceSeq != null) put("sinceSeq", sinceSeq) else put("sinceSeq", JsonNull as kotlinx.serialization.json.JsonElement)
            put("maxMessages", maxMessages)
        }
        val frame = buildJsonObject {
            put("v", 1)
            put("t", "open")
            put("sid", sid)
            put("m", "session.open")
            put("p", params)
        }
        if (!socket.send(frame.toString())) throw RemoteException("打开会话流失败", "UNAVAILABLE")
        return sid
    }

    fun cancelStream(sid: String) {
        val socket = webSocket ?: return
        runCatching {
            socket.send(buildJsonObject { put("v", 1); put("t", "cancel"); put("sid", sid) }.toString())
        }
    }

    // ------------------------------------------------------------------
    // 关闭与生命周�?    // ------------------------------------------------------------------

    fun close() {
        val socket = webSocket
        webSocket = null
        ready = null
        readyDeferred = null
        runCatching { socket?.close(1000, "client close") }
        failAllPending("连接已关闭")
        closedDeferred?.complete(Unit)
        closedDeferred = null
        httpClient?.let { Net.shutdown(it) }
        httpClient = null
    }

    private fun failAllPending(message: String) {
        pending.values.forEach { it.completeExceptionally(RemoteException(message, "UNAVAILABLE", retryable = true)) }
        pending.clear()
    }

    private fun handleText(text: String) {
        val frame = parseJsonObject(text) ?: return
        when (frame.str("t")) {
            "challenge" -> handleChallenge(frame)
            "ready" -> handleReady(frame)
            "res" -> handleResponse(frame)
            "evt" -> _frames.tryEmit(
                RemoteMsg.EvtMsg(
                    seq = frame.lng("seq") ?: 0L,
                    ev = frame.str("ev") ?: "",
                    d = frame.obj("d") ?: JsonObject(emptyMap()),
                )
            )
            "snapshot" -> _frames.tryEmit(
                RemoteMsg.SnapshotMsg(frame.str("sid") ?: "", frame.obj("d") ?: JsonObject(emptyMap()))
            )
            "item" -> _frames.tryEmit(
                RemoteMsg.ItemMsg(
                    sid = frame.str("sid") ?: "",
                    seq = frame.lng("seq"),
                    d = frame.obj("d") ?: JsonObject(emptyMap()),
                )
            )
            "end" -> _frames.tryEmit(RemoteMsg.EndMsg(frame.str("sid") ?: "", frame.str("reason")))
            "error" -> _frames.tryEmit(
                RemoteMsg.StreamErrMsg(frame.str("sid") ?: "", frame.obj("e") ?: JsonObject(emptyMap()))
            )
            "ping" -> {
                val pong = buildJsonObject {
                    put("v", 1)
                    put("t", "pong")
                    put("ts", frame.lng("ts") ?: 0L)
                }
                runCatching { webSocket?.send(pong.toString()) }
            }
            else -> Unit // 未知 t 忽略（服务端会自行关闭）
        }
    }

    private fun handleChallenge(frame: JsonObject) {
        val nonce = frame.str("nonce") ?: return
        val signature = runCatching { deviceKey.sign(nonce.toByteArray(Charsets.UTF_8)) }.getOrNull()
        if (signature == null) {
            readyDeferred?.completeExceptionally(RemoteException("设备签名失败，请重新配对", "UNAUTHENTICATED"))
            return
        }
        val auth = buildJsonObject {
            put("v", 1)
            put("t", "auth")
            put("deviceId", currentProfile?.deviceId ?: "")
            put("sig", Net.b64Url(signature))
            putJsonObject("app") {
                put("version", APP_VERSION)
                put("sdk", android.os.Build.VERSION.SDK_INT)
                put("locale", java.util.Locale.getDefault().toLanguageTag())
            }
        }
        runCatching { webSocket?.send(auth.toString()) }
            .onFailure { readyDeferred?.completeExceptionally(RemoteException("发送认证帧失败", "UNAVAILABLE")) }
    }

    private fun handleReady(frame: JsonObject) {
        val info = parseReady(frame)
        ready = info
        readyDeferred?.complete(info)
        _frames.tryEmit(RemoteMsg.ReadyMsg(info))
    }

    private fun handleResponse(frame: JsonObject) {
        val id = frame.str("id") ?: return
        val deferred = pending.remove(id) ?: return
        if (frame.bool("ok") == true) {
            deferred.complete(frame.obj("r") ?: JsonObject(emptyMap()))
        } else {
            val error = frame.obj("e") ?: JsonObject(emptyMap())
            deferred.completeExceptionally(
                RemoteException(
                    messageText = error.str("msg") ?: "请求失败",
                    code = error.str("code") ?: "INTERNAL",
                    retryable = error.bool("retryable") ?: false,
                    details = error.obj("details"),
                )
            )
        }
    }

    private inner class WsListener : WebSocketListener() {

        override fun onOpen(webSocket: WebSocket, response: Response) = Unit

        override fun onMessage(webSocket: WebSocket, text: String) {
            runCatching { handleText(text) }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            val message = t.message?.takeIf { it.isNotBlank() } ?: "连接中断"
            ready = null
            failAllPending(message)
            readyDeferred?.completeExceptionally(
                RemoteException(message, "UNAVAILABLE", retryable = true)
            )
            closedDeferred?.complete(Unit)
            _frames.tryEmit(RemoteMsg.FailedMsg(message))
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            ready = null
            failAllPending("连接已关闭")
            val errorCode = if (code == 4401) "UNAUTHENTICATED" else "UNAVAILABLE"
            readyDeferred?.completeExceptionally(
                RemoteException("连接已关闭（$code）", errorCode, retryable = code != 4401)
            )
            closedDeferred?.complete(Unit)
            _frames.tryEmit(RemoteMsg.ClosedMsg(code, reason))
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            runCatching { webSocket.close(code, reason) }
        }
    }

    companion object {
        const val APP_VERSION = "0.2.3"
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
    }
}

