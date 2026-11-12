package dev.dsh.remote.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.dsh.remote.model.ConnState

fun statusLabel(status: String): String = when (status) {
    "running" -> "运行中"
    "waiting_approval" -> "待审批"
    "waiting_question" -> "待回答"
    "idle" -> "空闲"
    "error" -> "错误"
    else -> status.ifBlank { "未知" }
}

fun connLabel(conn: ConnState): String = when (conn) {
    ConnState.DISCONNECTED -> "未连接"
    ConnState.CONNECTING -> "连接中"
    ConnState.AUTHENTICATING -> "认证中"
    ConnState.READY -> "已连接"
    ConnState.RECONNECTING -> "重连中"
    ConnState.ERROR -> "错误"
}

@Composable
fun statusColor(status: String): Color = when (status) {
    "running" -> Color(0xFF2E7D32)
    "waiting_approval" -> Color(0xFFEF6C00)
    "waiting_question" -> Color(0xFF6A1B9A)
    "error" -> MaterialTheme.colorScheme.error
    else -> MaterialTheme.colorScheme.outline
}

@Composable
fun StatusBadge(status: String, pending: Int = 0, modifier: Modifier = Modifier) {
    val color = statusColor(status)
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(50),
        color = color.copy(alpha = 0.14f),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Box(Modifier.size(7.dp).background(color, CircleShape))
            Text(
                text = statusLabel(status) + if (pending > 0) " · $pending" else "",
                style = MaterialTheme.typography.labelSmall,
                color = color,
                fontWeight = FontWeight.Medium,
            )
        }
    }
}

@Composable
fun ConnBadge(conn: ConnState, modifier: Modifier = Modifier) {
    val color = when (conn) {
        ConnState.READY -> Color(0xFF2E7D32)
        ConnState.CONNECTING, ConnState.AUTHENTICATING, ConnState.RECONNECTING -> Color(0xFFEF6C00)
        ConnState.ERROR -> MaterialTheme.colorScheme.error
        ConnState.DISCONNECTED -> MaterialTheme.colorScheme.outline
    }
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(Modifier.size(8.dp).background(color, CircleShape))
        Text(
            connLabel(conn),
            style = MaterialTheme.typography.labelMedium,
            color = color,
        )
    }
}

@Composable
fun EmptyState(
    title: String,
    subtitle: String,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.size(8.dp))
        Text(
            subtitle,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
fun ConnBanner(conn: ConnState, lastError: String?, modifier: Modifier = Modifier) {
    val text = when (conn) {
        ConnState.CONNECTING -> "正在连接桌面…"
        ConnState.AUTHENTICATING -> "正在验证设备身份…"
        ConnState.RECONNECTING -> lastError ?: "连接中断，正在自动重连…"
        ConnState.ERROR -> lastError ?: "连接异常，请在设置中重连或重新配对"
        else -> null
    } ?: return
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.secondaryContainer,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
            )
        }
    }
}

/** 审批倒计时进度条（剩余时间比例）。 */
@Composable
fun CountdownBar(remainingMs: Long, totalMs: Long, modifier: Modifier = Modifier) {
    val fraction = if (totalMs <= 0L) 0f else (remainingMs.toFloat() / totalMs.toFloat()).coerceIn(0f, 1f)
    val color = when {
        fraction < 0.2f -> MaterialTheme.colorScheme.error
        fraction < 0.5f -> Color(0xFFEF6C00)
        else -> MaterialTheme.colorScheme.primary
    }
    LinearProgressIndicator(
        progress = { fraction },
        modifier = modifier.fillMaxWidth(),
        color = color,
    )
}

@Composable
fun HSpacer(width: Int) {
    Spacer(Modifier.width(width.dp))
}
