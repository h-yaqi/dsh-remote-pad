package dev.dsh.remote.model

import dev.dsh.remote.util.bool
import dev.dsh.remote.util.intOr
import dev.dsh.remote.util.lng
import dev.dsh.remote.util.longOr
import dev.dsh.remote.util.obj
import dev.dsh.remote.util.objList
import dev.dsh.remote.util.raw
import dev.dsh.remote.util.str
import dev.dsh.remote.util.strList
import dev.dsh.remote.util.text
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// ---------------------------------------------------------------------------
// 连接状态（05 §3.2）
// ---------------------------------------------------------------------------

enum class ConnState { DISCONNECTED, CONNECTING, AUTHENTICATING, READY, RECONNECTING, ERROR }

val ConnState.isReady: Boolean get() = this == ConnState.READY

// ---------------------------------------------------------------------------
// /v1/health 与配对结果
// ---------------------------------------------------------------------------

data class HealthInfo(
    val proto: Int,
    val serverName: String,
    val version: String,
    val dshVersion: String,
    val hostName: String,
    val tlsSha256: String?,
    val pairingOpen: Boolean,
    val insecure: Boolean,
    val degraded: Boolean,
)

fun parseHealth(o: JsonObject): HealthInfo {
    val server = o.obj("server")
    val tls = o.obj("tls")
    return HealthInfo(
        proto = o.intOr("proto", 0),
        serverName = server?.str("name") ?: "dsh-remote",
        version = server?.str("version") ?: "",
        dshVersion = server?.str("dshVersion") ?: "",
        hostName = server?.str("hostName") ?: "",
        tlsSha256 = tls?.str("sha256"),
        pairingOpen = o.bool("pairingOpen") ?: false,
        insecure = o.bool("insecure") ?: false,
        degraded = o.bool("degraded") ?: false,
    )
}

data class PairResult(
    val deviceId: String,
    val role: String,
    val spkiSha256: String,
)

// ---------------------------------------------------------------------------
// ready 帧
// ---------------------------------------------------------------------------

data class ReadyInfo(
    val deviceId: String,
    val deviceName: String,
    val role: String,
    val actions: List<String>,
    val serverName: String,
    val serverVersion: String,
    val dshVersion: String,
    val proto: Int,
    val caps: List<String>,
    val maxStreams: Int,
    val maxFrameBytes: Int,
    val reqPerMinute: Int,
) {
    fun hasAction(action: String): Boolean = actions.isEmpty() || actions.contains(action)
}

fun parseReady(o: JsonObject): ReadyInfo {
    val device = o.obj("device")
    val server = o.obj("server")
    val limits = o.obj("limits")
    return ReadyInfo(
        deviceId = device?.str("id") ?: "",
        deviceName = device?.str("name") ?: "",
        role = device?.str("role") ?: "viewer",
        actions = device?.strList("actions") ?: emptyList(),
        serverName = server?.str("version") ?: "",
        serverVersion = server?.str("version") ?: "",
        dshVersion = server?.str("dshVersion") ?: "",
        proto = server?.intOr("proto", 1) ?: 1,
        caps = server?.strList("caps") ?: emptyList(),
        maxStreams = limits?.intOr("maxStreams", 4) ?: 4,
        maxFrameBytes = limits?.intOr("maxFrameBytes", 1_048_576) ?: 1_048_576,
        reqPerMinute = limits?.intOr("reqPerMinute", 120) ?: 120,
    )
}

// ---------------------------------------------------------------------------
// 会话摘要（03 §5.2）
// ---------------------------------------------------------------------------

data class SessionSummary(
    val id: String,
    val title: String,
    val workspaceId: String?,
    val cwd: String?,
    val running: Boolean,
    val status: String,
    val agentAvailable: Boolean,
    val blank: Boolean,
    val preset: String?,
    val model: String?,
    val updatedAt: Long,
    val lastPromptAt: Long,
    val pendingApprovals: Int,
    val pendingQuestions: Int,
    val unreadHint: Boolean,
) {
    val displayTitle: String get() = title.ifBlank { "未命名会话" }

    val hasPending: Boolean get() = pendingApprovals > 0 || pendingQuestions > 0
}

fun parseSession(o: JsonObject): SessionSummary {
    val modelObj = o.obj("model")
    return SessionSummary(
        id = o.str("id") ?: "",
        title = o.str("title") ?: "",
        workspaceId = o.str("workspaceId"),
        cwd = o.str("cwd"),
        running = o.bool("running") ?: false,
        status = o.str("status") ?: if (o.bool("running") == true) "running" else "idle",
        agentAvailable = o.bool("agentAvailable") ?: true,
        blank = o.bool("blank") ?: false,
        preset = o.str("preset"),
        model = modelObj?.str("model"),
        updatedAt = o.longOr("updatedAt", 0L),
        lastPromptAt = o.longOr("lastPromptAt", 0L),
        pendingApprovals = o.intOr("pendingApprovals", 0),
        pendingQuestions = o.intOr("pendingQuestions", 0),
        unreadHint = o.bool("unreadHint") ?: false,
    )
}

// ---------------------------------------------------------------------------
// 转录条目（03 §6.2 → 移动端渲染单元）
// ---------------------------------------------------------------------------

enum class ItemKind { USER, ASSISTANT, REASONING, TOOL_CALL, TOOL_RESULT, STATUS, NOTICE }

data class ChatItem(
    val key: String,
    val kind: ItemKind,
    val text: String = "",
    val label: String = "",
    val callId: String? = null,
    val name: String? = null,
    val args: String = "",
    val ok: Boolean? = null,
    val seq: Long? = null,
)

/**
 * 把一条 SessionEntry 归一化为若干渲染单元。
 * 兼容两种形态：d 内直接带 SessionEntry 字段 / d 带 kind:"entry" 再包一层。
 */
fun parseEntryItems(entry: JsonObject, seq: Long?, baseKey: String): List<ChatItem> {
    val type = entry.str("type") ?: "unknown"
    val es = seq ?: entry.lng("es")
    val itemKey = baseKey
    fun seqOrNull(): Long? = es

    return when (type) {
        "user", "assistant" -> {
            val blocks = entry.objList("blocks")
            if (blocks.isEmpty()) {
                val fallback = entry.text("text")
                if (fallback.isNullOrBlank()) emptyList()
                else listOf(
                    ChatItem(
                        key = "$itemKey-0",
                        kind = if (type == "user") ItemKind.USER else ItemKind.ASSISTANT,
                        text = fallback,
                        seq = seqOrNull(),
                    )
                )
            } else {
                blocks.mapIndexedNotNull { index, block -> parseBlock(block, type, "$itemKey-$index", seqOrNull()) }
            }
        }
        "tool.call" -> listOf(
            ChatItem(
                key = itemKey,
                kind = ItemKind.TOOL_CALL,
                label = entry.str("name") ?: "tool",
                name = entry.str("name"),
                callId = entry.str("callId"),
                args = entry.text("args") ?: "",
                seq = seqOrNull(),
            )
        )
        "tool.result" -> {
            val resultText = entry.objList("blocks")
                .firstOrNull { it.str("type") == "text" }
                ?.str("text")
                ?: entry.str("error")
                ?: ""
            listOf(
                ChatItem(
                    key = itemKey,
                    kind = ItemKind.TOOL_RESULT,
                    callId = entry.str("callId"),
                    ok = entry.bool("ok") ?: true,
                    text = resultText,
                    seq = seqOrNull(),
                )
            )
        }
        "status" -> {
            val running = entry.bool("running") ?: false
            val waiting = entry.str("waiting")
            val label = when {
                waiting == "approval" || waiting == "waiting_approval" -> "等待审批"
                waiting == "question" || waiting == "waiting_question" -> "等待回答"
                running -> "运行中"
                else -> "空闲"
            }
            listOf(ChatItem(key = itemKey, kind = ItemKind.STATUS, text = label, seq = seqOrNull()))
        }
        "notice" -> listOf(
            ChatItem(
                key = itemKey,
                kind = ItemKind.NOTICE,
                text = (entry.str("level")?.let { "[$it] " } ?: "") + (entry.str("text") ?: ""),
                seq = seqOrNull(),
            )
        )
        "title" -> listOf(
            ChatItem(
                key = itemKey,
                kind = ItemKind.STATUS,
                text = "会话标题：${entry.str("title") ?: ""}",
                seq = seqOrNull(),
            )
        )
        "model" -> listOf(
            ChatItem(
                key = itemKey,
                kind = ItemKind.STATUS,
                text = "模型：${entry.str("provider") ?: ""}/${entry.str("model") ?: ""}",
                seq = seqOrNull(),
            )
        )
        "turn.start" -> emptyList()
        "turn.end" -> emptyList()
        "compaction" -> listOf(
            ChatItem(
                key = itemKey,
                kind = ItemKind.NOTICE,
                text = "上下文压缩（${entry.str("kind") ?: "compaction"}）",
                seq = seqOrNull(),
            )
        )
        "approval.asked" -> listOf(
            ChatItem(
                key = itemKey,
                kind = ItemKind.NOTICE,
                text = "审批请求：${entry.str("toolName") ?: ""}",
                seq = seqOrNull(),
            )
        )
        "approval.decided" -> listOf(
            ChatItem(
                key = itemKey,
                kind = ItemKind.NOTICE,
                text = "审批结果：${entry.str("outcome") ?: entry.str("decision") ?: ""}",
                seq = seqOrNull(),
            )
        )
        "question.asked" -> listOf(
            ChatItem(key = itemKey, kind = ItemKind.NOTICE, text = "Agent 提问", seq = seqOrNull())
        )
        "question.answered" -> listOf(
            ChatItem(key = itemKey, kind = ItemKind.NOTICE, text = "提问已回答", seq = seqOrNull())
        )
        else -> emptyList() // 未知类型丢弃（03 §6.2：不得让 App 崩溃）
    }
}

private fun parseBlock(
    block: JsonObject,
    parentType: String,
    key: String,
    seq: Long?,
): ChatItem? {
    return when (block.str("type")) {
        "text" -> {
            val text = block.str("text") ?: return null
            if (text.isBlank()) return null
            ChatItem(
                key = key,
                kind = if (parentType == "user") ItemKind.USER else ItemKind.ASSISTANT,
                text = text,
                seq = seq,
            )
        }
        "reasoning" -> {
            val text = block.str("text") ?: return null
            if (text.isBlank()) return null
            ChatItem(key = key, kind = ItemKind.REASONING, text = text, seq = seq)
        }
        "tool-call" -> ChatItem(
            key = key,
            kind = ItemKind.TOOL_CALL,
            label = block.str("name") ?: "tool",
            name = block.str("name"),
            callId = block.str("callId"),
            args = block.text("arguments") ?: "",
            seq = seq,
        )
        "tool-result" -> ChatItem(
            key = key,
            kind = ItemKind.TOOL_RESULT,
            callId = block.str("callId"),
            ok = block.bool("ok") ?: true,
            text = block.str("error") ?: block.str("text") ?: "",
            seq = seq,
        )
        "image" -> ChatItem(
            key = key,
            kind = ItemKind.NOTICE,
            text = "[图片] ${block.str("name") ?: block.str("mediaType") ?: ""}",
            seq = seq,
        )
        "file" -> ChatItem(
            key = key,
            kind = ItemKind.NOTICE,
            text = "[文件] ${block.str("name") ?: ""}",
            seq = seq,
        )
        else -> null
    }
}

// ---------------------------------------------------------------------------
// 审批（03 §6.4 / §6.5）
// ---------------------------------------------------------------------------

data class ApprovalContext(
    val enriched: Boolean,
    val command: String?,
    val cwd: String?,
    val path: String?,
    val url: String?,
    val argsPreview: String?,
    val sandboxMode: String?,
    val approvalPolicy: String?,
)

data class ApprovalItem(
    val id: String,
    val sessionId: String,
    val callId: String,
    val toolName: String,
    val reason: String?,
    val displayReason: String?,
    val context: ApprovalContext,
    val expiresInMs: Long,
    val mode: String?,
    val receivedAt: Long,
) {
    val titleReason: String? get() = displayReason ?: reason
    val riskLevel: Boolean get() = context.sandboxMode == "danger-full-access"
}

fun parseApproval(o: JsonObject, now: Long = System.currentTimeMillis()): ApprovalItem? {
    val id = o.str("id") ?: return null
    val ctx = o.obj("context")
    return ApprovalItem(
        id = id,
        sessionId = o.str("sessionId") ?: "",
        callId = o.str("callId") ?: "",
        toolName = o.str("toolName") ?: "tool",
        reason = o.str("reason"),
        displayReason = o.str("displayReason"),
        context = ApprovalContext(
            enriched = ctx?.bool("enriched") ?: false,
            command = ctx?.str("command"),
            cwd = ctx?.str("cwd"),
            path = ctx?.str("path"),
            url = ctx?.str("url"),
            argsPreview = ctx?.str("argsPreview"),
            sandboxMode = ctx?.str("sandboxMode"),
            approvalPolicy = ctx?.str("approvalPolicy"),
        ),
        expiresInMs = o.longOr("expiresInMs", 120_000L),
        mode = o.str("mode"),
        receivedAt = now,
    )
}

// ---------------------------------------------------------------------------
// 协议错误
// ---------------------------------------------------------------------------

class RemoteException(
    val messageText: String,
    val code: String = "INTERNAL",
    val retryable: Boolean = false,
    val details: JsonObject? = null,
) : Exception(messageText)

fun Throwable.userMessage(): String = when (this) {
    is RemoteException -> if (code == "INTERNAL") messageText else "$messageText（$code）"
    else -> message ?: "未知错误"
}
