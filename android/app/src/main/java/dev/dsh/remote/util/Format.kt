package dev.dsh.remote.util

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** 列表里的“最近更新”相对时间。 */
fun formatUpdated(updatedAt: Long): String {
    if (updatedAt <= 0L) return ""
    val diff = System.currentTimeMillis() - updatedAt
    return when {
        diff < 0 -> formatClock(updatedAt)
        diff < 60_000L -> "刚刚"
        diff < 3_600_000L -> "${diff / 60_000L} 分钟前"
        diff < 86_400_000L -> "${diff / 3_600_000L} 小时前"
        else -> SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(updatedAt))
    }
}

fun formatClock(at: Long): String =
    SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(at))

/** 审批倒计时 mm:ss。 */
fun formatCountdown(remainingMs: Long): String {
    val total = (remainingMs.coerceAtLeast(0L)) / 1000L
    return String.format(Locale.US, "%02d:%02d", total / 60L, total % 60L)
}
