package dev.dsh.remote.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.dsh.remote.AppViewModel
import dev.dsh.remote.UiState
import dev.dsh.remote.model.ConnState
import dev.dsh.remote.ui.theme.DshTheme

/** 导航目的地（SINGLE 底部导航 / 其他模式 rail 共用）。审批在会话内联处理，不再单独占页。 */
enum class AppTab(val label: String, val icon: ImageVector) {
    CHAT("会话", Icons.Filled.List),
    SETTINGS("设置", Icons.Filled.Settings),
}

/** 布局模式（10 §2.2 唯一判定入口）。 */
enum class LayoutMode { SINGLE, LIST_DETAIL, THREE_PANE }

private const val THREE_PANE_MIN_WIDTH_DP = 1100f
private const val LIST_DETAIL_MIN_WIDTH_DP = 600f
private const val THREE_PANE_MIN_HEIGHT_DP = 480f

@Composable
fun AppRoot(vm: AppViewModel) {
    val state by vm.state.collectAsStateWithLifecycle()
    DshTheme {
        Surface(
            // 只吃系统栏/刘海，不吃 IME：键盘弹出由内容区的 imePadding 处理，
            // 这样 BoxWithConstraints 的尺寸类不会因键盘而跳变（避免三栏瞬间降级）。
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
                .navigationBarsPadding(),
            color = MaterialTheme.colorScheme.background,
        ) {
            if (state.profile == null || state.showPairing) {
                PairingScreen(
                    pairing = state.pairing,
                    onPair = { host, port, nonce, code, deviceName ->
                        vm.pair(host, port, nonce, code, deviceName)
                    },
                    onScanPayload = vm::consumePairPayload,
                    onCancel = if (state.profile != null) vm::closePairing else null,
                )
            } else {
                AdaptiveRoot(state = state, vm = vm)
            }
        }
    }
}

@Composable
private fun AdaptiveRoot(state: UiState, vm: AppViewModel) {
    var tab by rememberSaveable { mutableStateOf(AppTab.CHAT) }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val mode = when {
            maxWidth < LIST_DETAIL_MIN_WIDTH_DP.dp -> LayoutMode.SINGLE
            maxWidth >= THREE_PANE_MIN_WIDTH_DP.dp && maxHeight >= THREE_PANE_MIN_HEIGHT_DP.dp ->
                LayoutMode.THREE_PANE
            else -> LayoutMode.LIST_DETAIL
        }

        Column(Modifier.fillMaxSize()) {
            ConnBanner(state.conn, state.lastError)
            if (state.conn == ConnState.READY && state.lastError != null) {
                DismissibleError(state.lastError, vm::dismissError)
            }
            Box(Modifier.weight(1f).imePadding()) {
                when (mode) {
                    LayoutMode.SINGLE -> SingleRoot(state, vm, tab) { tab = it }
                    LayoutMode.LIST_DETAIL -> ListDetailRoot(state, vm, tab) { tab = it }
                    LayoutMode.THREE_PANE -> ThreePaneRoot(state, vm, tab) { tab = it }
                }
            }
        }
    }
}

@Composable
private fun DismissibleError(message: String, onDismiss: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            Text(
                message,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onErrorContainer,
                modifier = Modifier.weight(1f).padding(vertical = 4.dp),
            )
            TextButton(onClick = onDismiss) { Text("关闭") }
        }
    }
}

// ---------------------------------------------------------------------------
// SINGLE：手机竖屏 —— 底部导航 + 单页
// ---------------------------------------------------------------------------

@Composable
private fun SingleRoot(
    state: UiState,
    vm: AppViewModel,
    tab: AppTab,
    onTab: (AppTab) -> Unit,
) {
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        bottomBar = {
            NavigationBar {
                AppTab.entries.forEach { item ->
                    NavigationBarItem(
                        selected = tab == item,
                        onClick = { onTab(item) },
                        icon = { Icon(item.icon, contentDescription = item.label) },
                        label = { Text(item.label) },
                    )
                }
            }
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            when (tab) {
                AppTab.CHAT -> {
                    if (state.selectedSessionId == null) {
                        BoardPane(
                            sessions = state.sessions,
                            selectedSessionId = state.selectedSessionId,
                            conn = state.conn,
                            loading = state.sessionsLoading,
                            onSelect = { id ->
                                vm.selectSession(id)
                                onTab(AppTab.CHAT)
                            },
                            onRefresh = vm::refreshSessions,
                        )
                    } else {
                        ChatPane(
                            chat = state.chat,
                            approvals = state.approvals,
                            answeringIds = state.answeringIds,
                            conn = state.conn,
                            onBack = { vm.clearSelection() },
                            onSend = vm::sendPrompt,
                            onStop = vm::cancelTurn,
                            onLoadOlder = vm::loadOlder,
                            onAnswerApproval = vm::answerApproval,
                        )
                    }
                }
                AppTab.SETTINGS -> SettingsPane(
                    state = state,
                    onReconnect = vm::connect,
                    onDisconnect = vm::disconnect,
                    onUnpair = vm::unpair,
                    onDismissError = vm::dismissError,
                )
            }
        }
    }
    BackHandler(enabled = tab == AppTab.CHAT && state.selectedSessionId != null) {
        vm.clearSelection()
    }
}

// ---------------------------------------------------------------------------
// LIST_DETAIL：手机横屏 / Pad2 竖屏 —— rail + 列表(320) + 详情
// ---------------------------------------------------------------------------

@Composable
private fun ListDetailRoot(
    state: UiState,
    vm: AppViewModel,
    tab: AppTab,
    onTab: (AppTab) -> Unit,
) {
    WorkspaceRoot(state, vm, tab, onTab)
}

// ---------------------------------------------------------------------------
// THREE_PANE：Pad2 横屏 —— rail + 列表(320) + 聊天（审批在会话内联）
// ---------------------------------------------------------------------------

@Composable
private fun ThreePaneRoot(
    state: UiState,
    vm: AppViewModel,
    tab: AppTab,
    onTab: (AppTab) -> Unit,
) {
    WorkspaceRoot(state, vm, tab, onTab)
}

/**
 * 会话工作区（LIST_DETAIL / THREE_PANE 共用）。
 *
 * 会话与设置是两类内容：CHAT 下才是「列表 + 聊天」；切到 SETTINGS 时设置
 * 独占内容区（仅保留导航 rail），不再把设置塞进详情栏。
 */
@Composable
private fun WorkspaceRoot(
    state: UiState,
    vm: AppViewModel,
    tab: AppTab,
    onTab: (AppTab) -> Unit,
) {
    Row(Modifier.fillMaxSize()) {
        AppNavRail(tab, onTab)
        VerticalDivider()
        when (tab) {
            AppTab.CHAT -> {
                BoardPane(
                    sessions = state.sessions,
                    selectedSessionId = state.selectedSessionId,
                    conn = state.conn,
                    loading = state.sessionsLoading,
                    onSelect = { id ->
                        vm.selectSession(id)
                        onTab(AppTab.CHAT)
                    },
                    onRefresh = vm::refreshSessions,
                    modifier = Modifier.width(320.dp),
                )
                VerticalDivider()
                ChatPane(
                    chat = state.chat,
                    approvals = state.approvals,
                    answeringIds = state.answeringIds,
                    conn = state.conn,
                    onBack = null,
                    onSend = vm::sendPrompt,
                    onStop = vm::cancelTurn,
                    onLoadOlder = vm::loadOlder,
                    onAnswerApproval = vm::answerApproval,
                    modifier = Modifier.weight(1f),
                )
            }
            AppTab.SETTINGS -> SettingsPane(
                state = state,
                onReconnect = vm::connect,
                onDisconnect = vm::disconnect,
                onUnpair = vm::unpair,
                onDismissError = vm::dismissError,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun AppNavRail(tab: AppTab, onTab: (AppTab) -> Unit) {
    NavigationRail(
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        Spacer(Modifier.height(8.dp))
        AppTab.entries.forEach { item ->
            NavigationRailItem(
                selected = tab == item,
                onClick = { onTab(item) },
                icon = { Icon(item.icon, contentDescription = item.label) },
                label = { Text(item.label) },
            )
        }
    }
}
