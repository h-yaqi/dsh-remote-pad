package dev.dsh.remote

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.dsh.remote.model.ApprovalItem
import dev.dsh.remote.model.ChatItem
import dev.dsh.remote.model.ConnState
import dev.dsh.remote.model.ItemKind
import dev.dsh.remote.model.RemoteException
import dev.dsh.remote.model.SessionSummary
import dev.dsh.remote.model.parseApproval
import dev.dsh.remote.model.parseEntryItems
import dev.dsh.remote.model.parseSession
import dev.dsh.remote.model.userMessage
import dev.dsh.remote.net.RemoteClient
import dev.dsh.remote.net.RemoteMsg
import dev.dsh.remote.security.DeviceKey
import dev.dsh.remote.store.Profile
import dev.dsh.remote.store.ProfileStore
import dev.dsh.remote.util.DshJson
import dev.dsh.remote.util.PairLink
import dev.dsh.remote.util.PairLinkResult
import dev.dsh.remote.util.PairLinks
import dev.dsh.remote.util.bool
import dev.dsh.remote.util.boolOr
import dev.dsh.remote.util.intOr
import dev.dsh.remote.util.lng
import dev.dsh.remote.util.longOr
import dev.dsh.remote.util.obj
import dev.dsh.remote.util.objList
import dev.dsh.remote.util.raw
import dev.dsh.remote.util.str
import dev.dsh.remote.util.strList
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlin.random.Random
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

data class PairingState(
    val host: String = ProfileStore.DEFAULT_HOST,
    val port: Int = ProfileStore.DEFAULT_PORT,
    val nonce: String = "",
    val code: String = "",
    val deviceName: String = ProfileStore.DEFAULT_DEVICE_NAME,
    val busy: Boolean = false,
    val error: String? = null,
    val notice: String? = null,
)

data class ChatState(
    val sessionId: String? = null,
    val title: String = "",
    val items: List<ChatItem> = emptyList(),
    val streamingText: String = "",
    val streamingReasoning: String = "",
    val lastSeq: Long? = null,
    val hasMore: Boolean = false,
    val loading: Boolean = false,
    val running: Boolean = false,
    val sending: Boolean = false,
)

data class UiState(
    val conn: ConnState = ConnState.DISCONNECTED,
    val profile: Profile? = null,
    /** 已配对时仍可通过深链/扫码打开配对页（重新配对）。 */
    val showPairing: Boolean = false,
    val pairing: PairingState = PairingState(deviceName = defaultDeviceName()),
    val sessions: List<SessionSummary> = emptyList(),
    val sessionsLoading: Boolean = false,
    val selectedSessionId: String? = null,
    val chat: ChatState = ChatState(),
    val approvals: List<ApprovalItem> = emptyList(),
    val answeringIds: Set<String> = emptySet(),
    val role: String = "",
    val actions: List<String> = emptyList(),
    val serverVersion: String = "",
    val lastError: String? = null,
) {
    val isReady: Boolean get() = conn == ConnState.READY
}

/**
 * 单一 ViewModel 持有全部 UI 状态（UDF，05 §3.1）。
 * MVP 不落 Room：转录/审批都在内存里，重连用 snapshot/sinceSeq 重建。
 */
class AppViewModel(context: Context) : ViewModel() {

    private val profileStore = ProfileStore(context)
    private val deviceKey = DeviceKey()
    private val client = RemoteClient(deviceKey)

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    private var connJob: Job? = null
    private var currentSid: String? = null

    @Volatile
    private var wantConnected = false

    init {
        val saved = profileStore.load()
        if (saved != null) {
            _state.update {
                it.copy(
                    profile = saved,
                    pairing = it.pairing.copy(
                        host = saved.host,
                        port = saved.port,
                        deviceName = saved.deviceName,
                    ),
                )
            }
            connect()
        }
        viewModelScope.launch {
            client.frames.collect { message -> onFrame(message) }
        }
    }

    // ==================================================================
    // 配对
    // ==================================================================

    fun pair(
        host: String,
        port: String,
        nonce: String,
        code: String,
        deviceName: String,
        expectedFingerprint: String? = null,
    ) {
        val cleanHost = host.trim()
        val portInt = port.trim().toIntOrNull()
        val cleanNonce = nonce.trim()
        val cleanCode = code.trim()
        val cleanName = deviceName.trim().ifBlank { ProfileStore.DEFAULT_DEVICE_NAME }
        val inputError = when {
            cleanHost.isBlank() -> "请填写桌面地址"
            portInt == null || portInt !in 1..65535 -> "端口无效"
            cleanNonce.isBlank() -> "请填写配对串 nonce"
            cleanCode.isBlank() -> "请填写 6 位校验码"
            else -> null
        }
        if (inputError != null) {
            _state.update { it.copy(pairing = it.pairing.copy(error = inputError)) }
            return
        }
        val cleanPort = portInt ?: return
        _state.update {
            it.copy(
                pairing = it.pairing.copy(
                    host = cleanHost,
                    port = cleanPort,
                    nonce = cleanNonce,
                    code = cleanCode,
                    deviceName = cleanName,
                    busy = true,
                    error = null,
                ),
            )
        }
        viewModelScope.launch {
            try {
                val result = client.pair(cleanHost, cleanPort, cleanNonce, cleanCode, cleanName, expectedFingerprint)
                val profile = Profile(
                    host = cleanHost,
                    port = cleanPort,
                    deviceId = result.deviceId,
                    role = result.role,
                    spkiSha256 = result.spkiSha256,
                    deviceName = cleanName,
                )
                profileStore.save(profile)
                _state.update {
                    it.copy(
                        profile = profile,
                        showPairing = false,
                        pairing = it.pairing.copy(busy = false, error = null, notice = null),
                        lastError = null,
                    )
                }
                connect()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update {
                    it.copy(
                        pairing = it.pairing.copy(busy = false, error = e.userMessage(), notice = null),
                    )
                }
            }
        }
    }

    /**
     * 处理配对载荷（深链 / App 内扫码共用）：
     * 解析 -> 预填配对字段 -> 自动发起配对；过期/非法给出可读提示并保留手动输入。
     */
    fun consumePairPayload(raw: String) {
        when (val result = PairLinks.parse(raw)) {
            is PairLinkResult.Ok -> {
                val link = result.link
                prefillPairing(link)
                pair(
                    host = link.host,
                    port = link.port.toString(),
                    nonce = link.nonce,
                    code = link.code,
                    deviceName = _state.value.pairing.deviceName,
                    expectedFingerprint = link.fingerprint,
                )
            }
            is PairLinkResult.Expired -> {
                prefillPairing(result.link, autoPairing = false)
                _state.update {
                    it.copy(
                        showPairing = true,
                        pairing = it.pairing.copy(
                            busy = false,
                            notice = null,
                            error = "二维码已过期，请在桌面刷新后重新扫码",
                        ),
                    )
                }
            }
            is PairLinkResult.Invalid -> {
                _state.update {
                    it.copy(
                        showPairing = it.profile != null,
                        pairing = it.pairing.copy(busy = false, notice = null, error = result.message),
                    )
                }
            }
        }
    }

    private fun prefillPairing(link: PairLink, autoPairing: Boolean = true) {
        _state.update {
            it.copy(
                showPairing = true,
                pairing = it.pairing.copy(
                    host = link.host,
                    port = link.port,
                    nonce = link.nonce,
                    code = link.code,
                    busy = false,
                    error = null,
                    notice = if (autoPairing) "已读取配对二维码，正在连接…" else null,
                ),
            )
        }
    }

    fun closePairing() {
        _state.update { it.copy(showPairing = false) }
    }

    fun unpair() {
        wantConnected = false
        connJob?.cancel()
        connJob = null
        client.close()
        deviceKey.delete()
        profileStore.clear()
        currentSid = null
        _state.update {
            it.copy(
                profile = null,
                showPairing = false,
                conn = ConnState.DISCONNECTED,
                sessions = emptyList(),
                selectedSessionId = null,
                chat = ChatState(),
                approvals = emptyList(),
                lastError = null,
                role = "",
                actions = emptyList(),
            )
        }
    }

    // ==================================================================
    // 连接（自动重连 + 恢复选中会话）
    // ==================================================================

    fun connect() {
        val profile = _state.value.profile ?: return
        wantConnected = true
        connJob?.cancel()
        connJob = viewModelScope.launch {
            var attempt = 0
            while (isActive && wantConnected) {
                try {
                    _state.update {
                        it.copy(conn = if (attempt == 0) ConnState.CONNECTING else ConnState.RECONNECTING)
                    }
                    val ready = client.connect(profile)
                    attempt = 0
                    _state.update {
                        it.copy(
                            conn = ConnState.READY,
                            role = ready.role,
                            actions = ready.actions,
                            serverVersion = ready.serverVersion,
                            lastError = null,
                        )
                    }
                    refreshSessionsInternal()
                    refreshApprovalsInternal()
                    reopenSelectedSession()
                    client.awaitDisconnect()
                    if (!wantConnected) break
                    _state.update { it.copy(conn = ConnState.RECONNECTING) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (!wantConnected) break
                    val message = e.userMessage()
                    val code = (e as? RemoteException)?.code
                    if (code == "UNAUTHENTICATED" || code == "CERT_CHANGED" ||
                        code == "CERT_INVALID" || code == "VERSION_UNSUPPORTED"
                    ) {
                        if (code == "UNAUTHENTICATED") {
                            profileStore.clear()
                            _state.update {
                                it.copy(
                                    profile = null,
                                    conn = ConnState.DISCONNECTED,
                                    lastError = null,
                                    pairing = it.pairing.copy(error = "设备认证失败或已被撤销，请重新配对"),
                                )
                            }
                        } else {
                            _state.update { it.copy(conn = ConnState.ERROR, lastError = message) }
                        }
                        break
                    }
                    _state.update { it.copy(conn = ConnState.RECONNECTING, lastError = message) }
                }
                if (!wantConnected) break
                attempt++
                val backoff = minOf(30_000L, 800L * (1L shl minOf(attempt, 5))) +
                    Random.nextLong(0L, 400L)
                delay(backoff)
            }
        }
    }

    fun disconnect() {
        wantConnected = false
        connJob?.cancel()
        connJob = null
        currentSid = null
        client.close()
        _state.update { it.copy(conn = ConnState.DISCONNECTED) }
    }

    fun dismissError() {
        _state.update { it.copy(lastError = null) }
    }

    // ==================================================================
    // 会话列表 / 选择 / 转录
    // ==================================================================

    fun refreshSessions() {
        viewModelScope.launch { refreshSessionsInternal() }
        viewModelScope.launch { refreshApprovalsInternal() }
    }

    fun selectSession(sessionId: String) {
        _state.update { it.copy(selectedSessionId = sessionId) }
        viewModelScope.launch { openSessionInternal(sessionId, sinceSeq = null) }
    }

    fun clearSelection() {
        currentSid?.let { client.cancelStream(it) }
        currentSid = null
        _state.update { it.copy(selectedSessionId = null, chat = ChatState()) }
    }

    fun loadOlder() {
        val snapshot = _state.value
        val sessionId = snapshot.chat.sessionId ?: return
        if (!snapshot.chat.hasMore || snapshot.chat.loading) return
        val oldestSeq = snapshot.chat.items.mapNotNull { it.seq }.minOrNull() ?: return
        viewModelScope.launch {
            _state.update { it.copy(chat = it.chat.copy(loading = true)) }
            try {
                val result = client.request(
                    "session.page",
                    buildJsonObject {
                        put("sessionId", sessionId)
                        put("beforeSeq", oldestSeq)
                        put("maxMessages", 50)
                    },
                    15_000L,
                )
                val entries = result.objList("entries").mapIndexedNotNull { index, entry ->
                    parseEntryItems(entry, entry.lng("es"), "p$oldestSeq-$index")
                }.flatten()
                val hasMore = result.boolOr("hasMore", false)
                _state.update { st ->
                    if (st.chat.sessionId != sessionId) {
                        st
                    } else {
                        st.copy(
                            chat = st.chat.copy(
                                items = entries + st.chat.items,
                                hasMore = hasMore,
                                loading = false,
                            ),
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update {
                    it.copy(chat = it.chat.copy(loading = false), lastError = e.userMessage())
                }
            }
        }
    }

    // ==================================================================
    // 写操作
    // ==================================================================

    fun sendPrompt(text: String) {
        val snapshot = _state.value
        val sessionId = snapshot.selectedSessionId ?: return
        if (text.isBlank() || !snapshot.isReady) return
        val requestId = UUID.randomUUID().toString()
        val localKey = "local-$requestId"
        _state.update { st ->
            st.copy(
                chat = st.chat.copy(
                    items = st.chat.items + ChatItem(
                        key = localKey,
                        kind = ItemKind.USER,
                        text = text,
                        label = "发送中",
                    ),
                    sending = true,
                    running = true,
                ),
            )
        }
        viewModelScope.launch {
            try {
                client.request(
                    "session.prompt",
                    buildJsonObject {
                        put("requestId", requestId)
                        put("sessionId", sessionId)
                        put("mode", "queue")
                        putJsonArray("content") {
                            add(buildJsonObject {
                                put("type", "text")
                                put("text", text)
                            })
                        }
                    },
                    20_000L,
                )
                _state.update { st ->
                    st.copy(
                        chat = st.chat.copy(
                            sending = false,
                            items = st.chat.items.map { item ->
                                if (item.key == localKey) item.copy(label = "") else item
                            },
                        ),
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update {
                    it.copy(
                        chat = it.chat.copy(sending = false),
                        lastError = e.userMessage(),
                    )
                }
            }
        }
    }

    fun cancelTurn() {
        val sessionId = _state.value.selectedSessionId ?: return
        viewModelScope.launch {
            try {
                client.request(
                    "session.cancel",
                    buildJsonObject { put("sessionId", sessionId) },
                    15_000L,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(lastError = e.userMessage()) }
            }
        }
    }

    fun answerApproval(approval: ApprovalItem, allow: Boolean) {
        if (_state.value.answeringIds.contains(approval.id)) return
        _state.update { it.copy(answeringIds = it.answeringIds + approval.id) }
        viewModelScope.launch {
            try {
                client.request(
                    "approval.answer",
                    buildJsonObject {
                        put("requestId", UUID.randomUUID().toString())
                        put("sessionId", approval.sessionId)
                        put("callId", approval.callId)
                        put("decision", if (allow) "allow" else "deny")
                        // 兼容：部分插件实现以 ApprovalView.id 关联审批
                        put("id", approval.id)
                    },
                    20_000L,
                )
                removeApproval(approval.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val code = (e as? RemoteException)?.code
                if (code == "CONFLICT" || code == "NOT_FOUND") {
                    removeApproval(approval.id)
                    _state.update { it.copy(lastError = "该审批已在桌面端处理") }
                } else {
                    _state.update { it.copy(lastError = e.userMessage()) }
                }
            } finally {
                _state.update { it.copy(answeringIds = it.answeringIds - approval.id) }
            }
        }
    }

    private fun removeApproval(approvalId: String) {
        _state.update { st ->
            st.copy(
                approvals = st.approvals.filterNot { it.id == approvalId },
                answeringIds = st.answeringIds - approvalId,
            )
        }
    }

    // ==================================================================
    // 服务端消息
    // ==================================================================

    private fun onFrame(message: RemoteMsg) {
        when (message) {
            is RemoteMsg.ReadyMsg -> _state.update {
                it.copy(
                    role = message.info.role,
                    actions = message.info.actions,
                    serverVersion = message.info.serverVersion,
                )
            }
            is RemoteMsg.EvtMsg -> onEvent(message)
            is RemoteMsg.SnapshotMsg -> onSnapshot(message)
            is RemoteMsg.ItemMsg -> onItem(message)
            is RemoteMsg.EndMsg -> onStreamEnd(message)
            is RemoteMsg.StreamErrMsg -> onStreamError(message)
            is RemoteMsg.ClosedMsg -> {
                _state.update { it.copy(conn = if (it.conn == ConnState.READY) ConnState.RECONNECTING else it.conn) }
                if (message.code == 4401) {
                    wantConnected = false
                    profileStore.clear()
                    _state.update {
                        it.copy(
                            profile = null,
                            conn = ConnState.DISCONNECTED,
                            sessions = emptyList(),
                            selectedSessionId = null,
                            chat = ChatState(),
                            approvals = emptyList(),
                            pairing = it.pairing.copy(error = "设备认证失效（4401），请重新配对"),
                        )
                    }
                }
            }
            is RemoteMsg.FailedMsg -> if (_state.value.conn == ConnState.READY) {
                _state.update { it.copy(lastError = message.message) }
            }
        }
    }

    private fun onEvent(message: RemoteMsg.EvtMsg) {
        val data = message.d
        when (message.ev) {
            "session.summary" -> {
                val session = data.obj("session")?.let { parseSession(it) } ?: return
                if (session.id.isBlank()) return
                val op = data.str("op") ?: "upsert"
                _state.update { st ->
                    val sessions = when {
                        op == "remove" -> st.sessions.filterNot { it.id == session.id }
                        st.sessions.any { it.id == session.id } ->
                            st.sessions.map { if (it.id == session.id) session else it }
                                .sortedByDescending { it.updatedAt }
                        else -> (st.sessions + session).sortedByDescending { it.updatedAt }
                    }
                    val chat = if (st.chat.sessionId == session.id) {
                        st.chat.copy(title = session.displayTitle, running = session.running)
                    } else {
                        st.chat
                    }
                    st.copy(sessions = sessions, chat = chat)
                }
            }
            "approval.request" -> {
                val approval = parseApproval(data) ?: return
                _state.update { st ->
                    st.copy(
                        approvals = st.approvals.filterNot { it.id == approval.id } + approval,
                    )
                }
            }
            "approval.resolved" -> {
                val id = data.str("id") ?: return
                removeApproval(id)
            }
            "notice" -> {
                val text = data.str("text") ?: return
                val level = data.str("level")
                if (level == "error" || level == "warn") {
                    _state.update { it.copy(lastError = text) }
                }
            }
            "server.draining" -> {
                _state.update {
                    it.copy(conn = ConnState.RECONNECTING, lastError = "桌面正在重载，稍后自动重连")
                }
                client.close()
            }
            "device.revoked" -> {
                wantConnected = false
                profileStore.clear()
                _state.update {
                    it.copy(
                        profile = null,
                        conn = ConnState.DISCONNECTED,
                        sessions = emptyList(),
                        selectedSessionId = null,
                        chat = ChatState(),
                        approvals = emptyList(),
                        pairing = it.pairing.copy(error = "设备已被桌面撤销，请重新配对"),
                    )
                }
            }
            "question.request", "question.resolved" ->
                _state.update { it.copy(lastError = "收到提问请求（MVP 暂不支持回答）") }
            else -> Unit
        }
    }

    private fun onSnapshot(message: RemoteMsg.SnapshotMsg) {
        if (message.sid != currentSid) return
        val data = message.d
        val entries = data.objList("entries").mapIndexedNotNull { index, entry ->
            parseEntryItems(entry, entry.lng("es"), "s$index")
        }.flatten()
        val session = data.obj("session")?.let { parseSession(it) }
        val cursor = data.lng("cursor")
        val hasMore = data.boolOr("hasMore", false)
        val pendingApprovals = data.obj("pending")?.objList("approvals")
            ?.mapNotNull { parseApproval(it) } ?: emptyList()
        val streamText = extractStreamText(data.raw("assistantStream"))
        val lastSeq = entries.mapNotNull { it.seq }.maxOrNull() ?: cursor

        _state.update { st ->
            st.copy(
                sessions = session?.let { s ->
                    if (st.sessions.any { it.id == s.id }) {
                        st.sessions.map { if (it.id == s.id) s else it }
                            .sortedByDescending { it.updatedAt }
                    } else {
                        (st.sessions + s).sortedByDescending { it.updatedAt }
                    }
                } ?: st.sessions,
                chat = st.chat.copy(
                    title = session?.displayTitle ?: st.chat.title,
                    items = entries,
                    loading = false,
                    hasMore = hasMore,
                    lastSeq = lastSeq,
                    running = session?.running ?: st.chat.running,
                    streamingText = streamText.first,
                    streamingReasoning = streamText.second,
                ),
                approvals = if (pendingApprovals.isEmpty()) st.approvals else pendingApprovals,
            )
        }
    }

    private fun onItem(message: RemoteMsg.ItemMsg) {
        if (message.sid != currentSid) return
        val data = message.d
        if (data.str("kind") == "delta") {
            onDelta(data)
            return
        }
        val seq = message.seq ?: data.lng("es")
        val snapshot = _state.value.chat
        if (seq != null && snapshot.lastSeq != null && seq <= snapshot.lastSeq!!) return
        val baseKey = seq?.let { "e$it" } ?: "i${System.nanoTime()}"
        val newItems = parseEntryItems(data, seq, baseKey)
        if (newItems.isEmpty() && seq == null) return
        _state.update { st ->
            val chat = st.chat
            var items = chat.items
            val incomingUserTexts = newItems.filter { it.kind == ItemKind.USER }.map { it.text }.toSet()
            if (incomingUserTexts.isNotEmpty()) {
                items = items.filterNot { item ->
                    item.key.startsWith("local-") && item.kind == ItemKind.USER && item.text in incomingUserTexts
                }
            }
            items = items + newItems
            val type = data.str("type")
            val running = when (type) {
                "turn.start" -> true
                "turn.end" -> false
                else -> chat.running
            }
            val clearText = newItems.any { it.kind == ItemKind.ASSISTANT && it.text.isNotBlank() }
            val clearReasoning = newItems.any { it.kind == ItemKind.REASONING }
            st.copy(
                chat = chat.copy(
                    items = items,
                    lastSeq = seq ?: chat.lastSeq,
                    streamingText = if (clearText) "" else chat.streamingText,
                    streamingReasoning = if (clearReasoning) "" else chat.streamingReasoning,
                    running = running,
                ),
            )
        }
    }

    private fun onDelta(data: JsonObject) {
        when (data.str("type")) {
            "text" -> {
                val text = data.str("text") ?: return
                _state.update { st ->
                    st.copy(chat = st.chat.copy(streamingText = st.chat.streamingText + text))
                }
            }
            "reasoning" -> {
                val text = data.str("text") ?: return
                _state.update { st ->
                    st.copy(
                        chat = st.chat.copy(streamingReasoning = st.chat.streamingReasoning + text),
                    )
                }
            }
            "state" -> {
                val running = data.bool("running") ?: data.str("state")?.let { it == "running" }
                if (running != null) {
                    _state.update { st -> st.copy(chat = st.chat.copy(running = running)) }
                }
            }
            else -> Unit // tool-args / usage 仅为预览，以持久条目为准（03 §6.3）
        }
    }

    private fun onStreamEnd(message: RemoteMsg.EndMsg) {
        if (message.sid != currentSid) return
        currentSid = null
        _state.update { st ->
            val extra = buildList {
                if (st.chat.streamingText.isNotBlank()) {
                    add(
                        ChatItem(
                            key = "flush-text-${System.nanoTime()}",
                            kind = ItemKind.ASSISTANT,
                            text = st.chat.streamingText,
                            label = "stream",
                        )
                    )
                }
                if (st.chat.streamingReasoning.isNotBlank()) {
                    add(
                        ChatItem(
                            key = "flush-reasoning-${System.nanoTime()}",
                            kind = ItemKind.REASONING,
                            text = st.chat.streamingReasoning,
                            label = "stream",
                        )
                    )
                }
            }
            st.copy(
                chat = st.chat.copy(
                    items = st.chat.items + extra,
                    streamingText = "",
                    streamingReasoning = "",
                    running = false,
                    loading = false,
                ),
            )
        }
    }

    private fun onStreamError(message: RemoteMsg.StreamErrMsg) {
        val code = message.e.str("code")
        val text = message.e.str("msg") ?: "会话流异常"
        if (code == "RESYNC_REQUIRED") {
            val sessionId = _state.value.chat.sessionId
            if (sessionId != null) {
                viewModelScope.launch { openSessionInternal(sessionId, sinceSeq = null) }
            }
        } else {
            _state.update { it.copy(lastError = text, chat = it.chat.copy(loading = false)) }
        }
    }

    // ==================================================================
    // 内部：加载 / 打开
    // ==================================================================

    private suspend fun refreshSessionsInternal() {
        _state.update { it.copy(sessionsLoading = true) }
        try {
            val result = client.request(
                "session.list",
                buildJsonObject { put("limit", 50) },
                15_000L,
            )
            val sessions = result.objList("items")
                .map { parseSession(it) }
                .filter { it.id.isNotBlank() }
                .sortedByDescending { it.updatedAt }
            _state.update { it.copy(sessions = sessions, sessionsLoading = false) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(sessionsLoading = false, lastError = e.userMessage()) }
        }
    }

    private suspend fun refreshApprovalsInternal() {
        try {
            val result = client.request("approval.pending", buildJsonObject { }, 15_000L)
            val approvals = result.objList("items").mapNotNull { parseApproval(it) }
            _state.update { st ->
                st.copy(approvals = approvals.filterNot { it.id in st.answeringIds })
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // approval.pending 在部分实现中可能不可用；保留事件驱动的审批
        }
    }

    private suspend fun reopenSelectedSession() {
        val sessionId = _state.value.selectedSessionId ?: return
        val sinceSeq = _state.value.chat.lastSeq
        openSessionInternal(sessionId, sinceSeq)
    }

    private suspend fun openSessionInternal(sessionId: String, sinceSeq: Long?) {
        currentSid?.let { client.cancelStream(it) }
        currentSid = null
        val summary = _state.value.sessions.firstOrNull { it.id == sessionId }
        val previous = _state.value.chat
        _state.update { st ->
            st.copy(
                selectedSessionId = sessionId,
                chat = ChatState(
                    sessionId = sessionId,
                    title = summary?.displayTitle
                        ?: previous.title.takeIf { previous.sessionId == sessionId }
                        ?: "",
                    loading = true,
                    running = summary?.running ?: false,
                ),
            )
        }
        try {
            currentSid = client.openStream(sessionId, sinceSeq, maxMessages = 50)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update {
                it.copy(chat = it.chat.copy(loading = false), lastError = e.userMessage())
            }
        }
    }

    /** 从 snapshot.assistantStream 尽力重建进行中的文本（结构未知时安全降级为空）。 */
    private fun extractStreamText(element: kotlinx.serialization.json.JsonElement?): Pair<String, String> {
        if (element == null || element is kotlinx.serialization.json.JsonNull) return "" to ""
        val obj = element as? JsonObject ?: return "" to ""
        val stream = obj["stream"] as? kotlinx.serialization.json.JsonArray ?: return "" to ""
        val text = StringBuilder()
        val reasoning = StringBuilder()
        stream.forEach { part ->
            val item = part as? JsonObject ?: return@forEach
            val chunk = item.str("text") ?: item.str("delta") ?: return@forEach
            when (item.str("type")) {
                "reasoning" -> reasoning.append(chunk)
                "text", "assistant_text" -> text.append(chunk)
                else -> Unit
            }
        }
        return text.toString() to reasoning.toString()
    }

    // ==================================================================
    // Factory
    // ==================================================================

    class Factory(private val context: Context) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = AppViewModel(context) as T
    }
}

private fun defaultDeviceName(): String =
    runCatching { android.os.Build.MODEL }.getOrNull()?.takeIf { it.isNotBlank() }
        ?: ProfileStore.DEFAULT_DEVICE_NAME
