package dev.dsh.remote.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.dsh.remote.model.ApprovalItem
import dev.dsh.remote.util.formatCountdown
import kotlinx.coroutines.delay

/**
 * 审批面板（05 §9.3）：
 * - 展示工具名、原因、context.command/cwd/path、沙箱策略；
 * - 倒计时条 + 剩余 mm:ss；
 * - enriched=false 时必须勾选“我已核对”才能允许；
 * - THREE_PANE 常驻右栏；SINGLE/LIST_DETAIL 用 ModalBottomSheet 呈现同一张卡片。
 */
@Composable
fun ApprovalsPane(
    approvals: List<ApprovalItem>,
    answeringIds: Set<String>,
    onAnswer: (ApprovalItem, Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp, 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("审批", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            if (approvals.isNotEmpty()) {
                Text(
                    "${approvals.size} 条待处理",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
        if (approvals.isEmpty()) {
            EmptyState(
                title = "没有待审批请求",
                subtitle = "Agent 请求危险操作时会在这里出现，需在倒计时结束前处理",
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(approvals, key = { it.id }) { approval ->
                    ApprovalCard(
                        approval = approval,
                        answering = answeringIds.contains(approval.id),
                        onAnswer = onAnswer,
                    )
                }
            }
        }
    }
}

@Composable
fun ApprovalCard(
    approval: ApprovalItem,
    answering: Boolean,
    onAnswer: (ApprovalItem, Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    var now by remember(approval.id) { mutableLongStateOf(System.currentTimeMillis()) }
    var verified by remember(approval.id) { mutableStateOf(false) }
    LaunchedEffect(approval.id) {
        while (true) {
            now = System.currentTimeMillis()
            delay(1_000L)
        }
    }
    val total = approval.expiresInMs.coerceAtLeast(1L)
    val remaining = (approval.receivedAt + total - now).coerceAtLeast(0L)
    val canAllow = approval.context.enriched || verified
    val urgent = remaining < 15_000L

    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Filled.Warning,
                    contentDescription = null,
                    tint = if (urgent) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    approval.toolName,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    if (remaining > 0) formatCountdown(remaining) else "已超时",
                    style = MaterialTheme.typography.labelLarge,
                    fontFamily = FontFamily.Monospace,
                    color = if (urgent) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            approval.titleReason?.takeIf { it.isNotBlank() }?.let { reason ->
                Text(
                    "原因：$reason",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 6.dp),
                )
            }

            approval.context.command?.takeIf { it.isNotBlank() }?.let { command ->
                Text(
                    text = "$ $command",
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 10.dp)
                        .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp))
                        .padding(10.dp),
                )
            }

            val meta = buildList {
                approval.context.sandboxMode?.let { add("沙箱：$it") }
                approval.context.approvalPolicy?.let { add("策略：$it") }
                approval.context.cwd?.let { add("cwd：$it") }
                approval.context.path?.let { add("路径：$it") }
                approval.context.url?.let { add("URL：$it") }
            }
            if (meta.isNotEmpty()) {
                Text(
                    text = meta.joinToString("  ·  "),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
            approval.context.argsPreview?.takeIf { it.isNotBlank() }?.let { preview ->
                Text(
                    text = preview,
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 6.dp),
                )
            }

            if (!approval.context.enriched) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(top = 8.dp),
                ) {
                    Checkbox(checked = verified, onCheckedChange = { verified = it })
                    Text(
                        "信息不完整：我已在电脑端核对命令内容",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }

            CountdownBar(remaining, total, Modifier.padding(top = 10.dp))

            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (approval.mode == "observe") {
                    Text(
                        "观察模式",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                OutlinedButton(
                    onClick = { onAnswer(approval, false) },
                    enabled = !answering,
                ) { Text("拒绝") }
                Spacer(Modifier.width(10.dp))
                Button(
                    onClick = { onAnswer(approval, true) },
                    enabled = !answering && canAllow && remaining > 0,
                ) { Text(if (answering) "提交中…" else "允许") }
            }
        }
    }
}
