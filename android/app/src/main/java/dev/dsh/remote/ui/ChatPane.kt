package dev.dsh.remote.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.dsh.remote.ChatState
import dev.dsh.remote.model.ApprovalItem
import dev.dsh.remote.model.ChatItem
import dev.dsh.remote.model.ConnState
import dev.dsh.remote.model.ItemKind

/**
 * 聊天详情：转录（用户/助手/思考/工具卡）+ 流式文本 + composer。
 * 平板 THREE_PANE 时正文最大 840dp 居中；手机/竖屏占满详情栏。
 */
@Composable
fun ChatPane(
    chat: ChatState,
    approvals: List<ApprovalItem>,
    answeringIds: Set<String>,
    conn: ConnState,
    onBack: (() -> Unit)?,
    onSend: (String) -> Unit,
    onStop: () -> Unit,
    onLoadOlder: () -> Unit,
    onAnswerApproval: (ApprovalItem, Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    var input by rememberSaveable { mutableStateOf("") }
    val pendingForSession = approvals.count { it.sessionId == chat.sessionId }

    Column(modifier.fillMaxSize()) {
        // ---- 顶部栏 ----
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 6.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onBack != null) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回会话列表")
                }
            }
            Column(Modifier.weight(1f).padding(horizontal = 6.dp)) {
                Text(
                    chat.title.ifBlank { "会话" },
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        when {
                            chat.loading -> "加载中…"
                            chat.running -> "运行中"
                            else -> "空闲"
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (pendingForSession > 0) {
                        Surface(
                            shape = RoundedCornerShape(50),
                            color = MaterialTheme.colorScheme.errorContainer,
                        ) {
                            Text(
                                "待审批 $pendingForSession",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                            )
                        }
                    }
                }
            }
            if (chat.running) {
                OutlinedButton(onClick = onStop) {
                    Icon(Icons.Filled.Close, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("停止")
                }
            }
        }
        HorizontalDivider()

        if (chat.sessionId == null) {
            EmptyState(
                title = "选择一个会话",
                subtitle = "从左侧/会话列表选择 DSH 会话查看转录并发送消息",
                modifier = Modifier.fillMaxSize(),
            )
            return@Column
        }

        // ---- 转录 ----
        Box(Modifier.weight(1f).fillMaxWidth()) {
            // 每个会话独立滚动状态，切换会话时从底部开始
            val listState = remember(chat.sessionId) { LazyListState() }
            val streamingVisible = chat.streamingText.isNotBlank() || chat.streamingReasoning.isNotBlank()
            val itemCount = chat.items.size + if (streamingVisible) 1 else 0

            // 用户主动上滑后不再强制跟随；回到底部按钮可恢复
            var autoFollow by remember(chat.sessionId) { mutableStateOf(true) }
            LaunchedEffect(listState) {
                // 只观察“滚动停止”，避免加载过程中的中间布局误判成用户上滑
                snapshotFlow { listState.isScrollInProgress }.collect { scrolling ->
                    if (scrolling) return@collect
                    val info = listState.layoutInfo
                    if (info.totalItemsCount == 0) {
                        autoFollow = true
                        return@collect
                    }
                    val last = info.visibleItemsInfo.lastOrNull() ?: return@collect
                    val atBottom = last.index >= info.totalItemsCount - 1 &&
                        last.offset + last.size <= info.viewportEndOffset + 8
                    autoFollow = atBottom
                }
            }
            LaunchedEffect(itemCount, chat.streamingText.length, chat.streamingReasoning.length, autoFollow) {
                if (itemCount <= 0 || !autoFollow) return@LaunchedEffect
                // 等两帧让新增条目（含流式文本）完成测量，再贴底
                withFrameNanos {}
                withFrameNanos {}
                val total = listState.layoutInfo.totalItemsCount
                if (total > 0) listState.scrollToItem(total - 1)   // 末尾锚点 → 内容底部
            }

            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (chat.hasMore) {
                    item(key = "load-older") {
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            TextButton(onClick = onLoadOlder, enabled = !chat.loading) {
                                if (chat.loading) {
                                    CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                                    Spacer(Modifier.width(8.dp))
                                }
                                Text("加载更早消息")
                            }
                        }
                    }
                }
                if (chat.loading && chat.items.isEmpty()) {
                    item(key = "loading") {
                        Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
                        }
                    }
                }
                if (!chat.loading && chat.items.isEmpty()) {
                    item(key = "empty") {
                        EmptyState(
                            title = "空会话",
                            subtitle = "在下方输入消息开始对话",
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
                items(chat.items, key = { it.key }) { item ->
                    ChatItemRow(
                        item = item,
                        approvals = if (item.callId.isNullOrBlank()) {
                            emptyList()
                        } else {
                            approvals.filter { it.callId == item.callId }
                        },
                        answeringIds = answeringIds,
                        onAnswerApproval = onAnswerApproval,
                    )
                }
                if (streamingVisible) {
                    item(key = "streaming") {
                        StreamingBlock(chat)
                    }
                }
                item(key = "tail-anchor") { Spacer(Modifier.height(1.dp)) }
            }
            if (!autoFollow) {
                SmallFloatingActionButton(
                    onClick = { autoFollow = true },
                    modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp),
                ) {
                    Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "回到底部")
                }
            }
        }

        // ---- 输入区 ----
        HorizontalDivider()
        Row(
            modifier = Modifier.fillMaxWidth().padding(12.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            OutlinedTextField(
                value = input,
                onValueChange = { input = it },
                placeholder = { Text("输入消息…") },
                modifier = Modifier.weight(1f),
                maxLines = 5,
                enabled = conn == ConnState.READY,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(
                    onSend = {
                        val text = input.trim()
                        if (text.isNotEmpty()) {
                            onSend(text)
                            input = ""
                        }
                    },
                ),
            )
            Spacer(Modifier.width(8.dp))
            FilledIconButton(
                onClick = {
                    val text = input.trim()
                    if (text.isNotEmpty()) {
                        onSend(text)
                        input = ""
                    }
                },
                enabled = conn == ConnState.READY && input.isNotBlank() && !chat.sending,
                modifier = Modifier.size(48.dp),
            ) {
                if (chat.sending) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                } else {
                    Icon(Icons.Filled.Send, contentDescription = "发送")
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 转录条目渲染
// ---------------------------------------------------------------------------

@Composable
private fun ChatItemRow(
    item: ChatItem,
    approvals: List<ApprovalItem>,
    answeringIds: Set<String>,
    onAnswerApproval: (ApprovalItem, Boolean) -> Unit,
) {
    when (item.kind) {
        ItemKind.USER -> Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
        ) {
            Surface(
                shape = RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp),
                color = MaterialTheme.colorScheme.primaryContainer,
                modifier = Modifier.widthIn(max = 560.dp),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                    Text(item.text, style = MaterialTheme.typography.bodyMedium)
                    if (item.label.isNotBlank()) {
                        Text(
                            item.label,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.7f),
                        )
                    }
                }
            }
        }

        ItemKind.ASSISTANT -> Surface(
            shape = RoundedCornerShape(4.dp, 16.dp, 16.dp, 16.dp),
            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                item.text,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            )
        }

        ItemKind.REASONING -> ReasoningCard(text = item.text, itemKey = item.key)

        ItemKind.TOOL_CALL -> ToolCallCard(item = item, approvals = approvals, answeringIds = answeringIds, onAnswer = onAnswerApproval)

        ItemKind.TOOL_RESULT -> ToolResultCard(item = item)

        ItemKind.STATUS, ItemKind.NOTICE -> Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
            horizontalArrangement = Arrangement.Center,
        ) {
            Text(
                item.text,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun StreamingBlock(chat: ChatState) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (chat.streamingReasoning.isNotBlank()) {
            ReasoningCard(text = chat.streamingReasoning, itemKey = "streaming-reasoning")
        }
        if (chat.streamingText.isNotBlank()) {
            Surface(
                shape = RoundedCornerShape(4.dp, 16.dp, 16.dp, 16.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    chat.streamingText + " ▍",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                )
            }
        }
    }
}

@Composable
private fun ReasoningCard(text: String, itemKey: String) {
    var expanded by remember(itemKey) { mutableStateOf(false) }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
        ),
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "思考过程 · ${text.length} 字",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { expanded = !expanded }) {
                    Icon(
                        if (expanded) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
                        contentDescription = if (expanded) "折叠思考过程" else "展开思考过程",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (expanded) {
                Text(
                    text,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 6.dp),
                )
            }
        }
    }
}

@Composable
private fun ToolCallCard(
    item: ChatItem,
    approvals: List<ApprovalItem>,
    answeringIds: Set<String>,
    onAnswer: (ApprovalItem, Boolean) -> Unit,
) {
    val pending = approvals.firstOrNull()
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
    ) {
        Column(Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Filled.Build,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = MaterialTheme.colorScheme.primary,
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    item.name ?: item.label,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    if (pending != null) "等待审批" else "调用",
                    style = MaterialTheme.typography.labelSmall,
                    color = if (pending != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (item.args.isNotBlank()) {
                Text(
                    item.args,
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 6,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 8.dp)
                        .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp))
                        .padding(8.dp),
                )
            }
            if (pending != null) {
                pending.context.command?.takeIf { it.isNotBlank() }?.let { command ->
                    Text(
                        "命令：$command",
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 6.dp)
                            .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp))
                            .padding(8.dp),
                    )
                }
                (pending.context.path ?: pending.context.cwd)?.takeIf { it.isNotBlank() }?.let { path ->
                    Text(
                        "路径：$path",
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
                pending.titleReason?.takeIf { it.isNotBlank() }?.let { reason ->
                    Text(
                        "原因：$reason",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
                if (!pending.context.enriched) {
                    Text(
                        "信息不完整：请先在桌面核对命令/路径再允许",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                    horizontalArrangement = Arrangement.End,
                ) {
                    OutlinedButton(
                        onClick = { onAnswer(pending, false) },
                        enabled = !answeringIds.contains(pending.id),
                    ) { Text("拒绝") }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = { onAnswer(pending, true) },
                        enabled = !answeringIds.contains(pending.id) && (pending.context.enriched || pending.context.sandboxMode != "danger-full-access"),
                    ) { Text("允许") }
                }
            }
        }
    }
}

@Composable
private fun ToolResultCard(item: ChatItem) {
    val ok = item.ok != false
    val accent = if (ok) Color(0xFF2E7D32) else MaterialTheme.colorScheme.error
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (ok) {
                MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f)
            } else {
                MaterialTheme.colorScheme.errorContainer
            },
        ),
    ) {
        Column(Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    if (ok) Icons.Filled.Check else Icons.Filled.Warning,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = accent,
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    if (ok) "工具结果" else "工具失败",
                    style = MaterialTheme.typography.labelMedium,
                    color = accent,
                )
            }
            if (item.text.isNotBlank()) {
                Text(
                    item.text,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 8,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 6.dp).heightIn(max = 220.dp),
                )
            }
        }
    }
}
