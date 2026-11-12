package dev.dsh.remote.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.dsh.remote.UiState
import dev.dsh.remote.net.RemoteClient

/** 设置/连接信息：桌面地址、角色、设备 ID、证书指纹；重连/断开/取消配对。 */
@Composable
fun SettingsPane(
    state: UiState,
    onReconnect: () -> Unit,
    onDisconnect: () -> Unit,
    onUnpair: () -> Unit,
    onDismissError: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var confirmUnpair by remember { mutableStateOf(false) }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("设置", style = MaterialTheme.typography.headlineSmall)
        ConnBadge(state.conn)

        state.lastError?.let { error ->
            Card(
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(12.dp)) {
                    Text(
                        error,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                    TextButton(onClick = onDismissError) { Text("知道了") }
                }
            }
        }

        Card(
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("桌面连接", style = MaterialTheme.typography.titleSmall)
                HorizontalDivider()
                state.profile?.let { profile ->
                    InfoRow("地址", profile.address)
                    InfoRow("设备名称", profile.deviceName)
                    InfoRow(
                        "角色",
                        when (profile.role) {
                            "approver" -> "approver（可操作 + 审批）"
                            "operator" -> "operator（可操作）"
                            "viewer" -> "viewer（只读）"
                            "admin" -> "admin"
                            else -> profile.role
                        },
                    )
                    InfoRow("deviceId", profile.deviceId)
                    InfoRow("证书指纹", profile.fingerprintShort)
                    if (state.role.isNotBlank() && state.role != profile.role) {
                        InfoRow("服务端确认角色", state.role)
                    }
                    if (state.serverVersion.isNotBlank()) {
                        InfoRow("桌面版本", state.serverVersion)
                    }
                } ?: InfoRow("状态", "未配对")
            }
        }

        Card(
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("操作", style = MaterialTheme.typography.titleSmall)
                HorizontalDivider()
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onReconnect, modifier = Modifier.weight(1f)) {
                        Text("重新连接")
                    }
                    OutlinedButton(onClick = onDisconnect, modifier = Modifier.weight(1f)) {
                        Text("断开")
                    }
                }
                OutlinedButton(
                    onClick = { confirmUnpair = true },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("取消配对并清除设备密钥", color = MaterialTheme.colorScheme.error)
                }
                Text(
                    "取消配对会删除本机 Keystore 中的设备密钥，并清除本地连接配置；" +
                        "如需再次连接，请在桌面面板重新生成配对串。",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        Card(
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("关于", style = MaterialTheme.typography.titleSmall)
                HorizontalDivider()
                InfoRow("应用", "DSH 遥控器（Android）")
                InfoRow("版本", RemoteClient.APP_VERSION)
                InfoRow("协议", "proto 1 · TLS/WSS · SPKI 固定")
                Text(
                    "MVP 说明：会话缓存在内存中，重启应用后从桌面重新拉取；" +
                        "暂不支持图片/文件上传与提问回答。",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }

    if (confirmUnpair) {
        AlertDialog(
            onDismissRequest = { confirmUnpair = false },
            title = { Text("取消配对？") },
            text = { Text("将删除本机设备密钥与连接配置，需要重新配对才能继续使用。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmUnpair = false
                    onUnpair()
                }) { Text("取消配对", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmUnpair = false }) { Text("返回") }
            },
        )
    }
}

@Composable
private fun InfoRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.width(96.dp),
        )
        Text(
            value,
            style = MaterialTheme.typography.bodySmall,
            fontFamily = FontFamily.Monospace,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
    }
    Spacer(Modifier.height(0.dp))
}
