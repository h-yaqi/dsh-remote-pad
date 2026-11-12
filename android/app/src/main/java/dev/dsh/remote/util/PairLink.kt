package dev.dsh.remote.util

import android.net.Uri

/**
 * 配对二维码 / 深链载荷：
 * `dshremote://pair?v=1&host=<ip>&port=<52490>&nonce=<b64url>&code=<6digits>&fp=<spki-sha256-b64url>&exp=<unix-ms>`
 *
 * 深链（系统相机扫码）与 App 内扫码共用这一个解析入口。
 */
data class PairLink(
    val host: String,
    val port: Int,
    val nonce: String,
    val code: String,
    val fingerprint: String?,
    val expiresAt: Long?,
)

sealed interface PairLinkResult {
    data class Ok(val link: PairLink) : PairLinkResult
    data class Invalid(val message: String) : PairLinkResult
    data class Expired(val link: PairLink) : PairLinkResult
}

object PairLinks {

    const val SCHEME = "dshremote"
    const val AUTHORITY = "pair"
    private val CODE_PATTERN = Regex("\\d{6}")

    /** 扫描帧里快速判断是否可能是配对载荷（避免把普通二维码当配对码处理）。 */
    fun looksLikePairPayload(text: String): Boolean {
        val value = text.trim()
        if (value.isEmpty()) return false
        return value.startsWith("$SCHEME://$AUTHORITY", ignoreCase = true) ||
            value.startsWith("$SCHEME:$AUTHORITY", ignoreCase = true) ||
            (value.contains("nonce=") && value.contains("code="))
    }

    fun parse(raw: String, now: Long = System.currentTimeMillis()): PairLinkResult {
        val value = raw.trim()
        if (value.isEmpty()) return PairLinkResult.Invalid("二维码内容为空")

        val uri = runCatching { Uri.parse(value) }.getOrNull()
            ?: return PairLinkResult.Invalid("无法识别的二维码内容")

        val scheme = uri.scheme
        if (!scheme.equals(SCHEME, ignoreCase = true)) {
            return PairLinkResult.Invalid("不是 DSH 配对二维码")
        }
        val authorityMatches = uri.host.equals(AUTHORITY, ignoreCase = true) ||
            uri.authority.equals(AUTHORITY, ignoreCase = true) ||
            uri.path?.trim('/').equals(AUTHORITY, ignoreCase = true)
        if (!authorityMatches) return PairLinkResult.Invalid("不是 DSH 配对二维码")

        val version = uri.getQueryParameter("v")?.trim() ?: "1"
        if (version != "1") {
            return PairLinkResult.Invalid("二维码协议版本不支持（v=$version），请升级应用或桌面插件")
        }

        val host = uri.getQueryParameter("host")?.trim()?.takeIf { it.isNotBlank() }
            ?: return PairLinkResult.Invalid("二维码缺少桌面地址（host）")
        val portRaw = uri.getQueryParameter("port")?.trim()?.takeIf { it.isNotBlank() }
            ?: return PairLinkResult.Invalid("二维码缺少端口（port）")
        val port = portRaw.toIntOrNull()
            ?: return PairLinkResult.Invalid("二维码端口无效：$portRaw")
        if (port !in 1..65535) return PairLinkResult.Invalid("二维码端口无效：$port")

        val nonce = uri.getQueryParameter("nonce")?.trim()?.takeIf { it.isNotBlank() }
            ?: return PairLinkResult.Invalid("二维码缺少配对串（nonce）")
        val code = uri.getQueryParameter("code")?.trim() ?: ""
        if (!CODE_PATTERN.matches(code)) {
            return PairLinkResult.Invalid("二维码校验码无效（应为 6 位数字）")
        }
        val fingerprint = uri.getQueryParameter("fp")?.trim()?.takeIf { it.isNotBlank() }
        // 插件按文档输出 unix **秒**（buildPairContent: Math.floor(expiresAt/1000)）；
        // 兼容手工/旧链接的毫秒值：小于 1e11 视为秒。
        val rawExp = uri.getQueryParameter("exp")?.trim()?.toLongOrNull()
        val expiresAt = rawExp?.let { if (it in 1..100_000_000_000L) it * 1000 else it }

        val link = PairLink(
            host = host,
            port = port,
            nonce = nonce,
            code = code,
            fingerprint = fingerprint,
            expiresAt = expiresAt,
        )
        if (expiresAt != null && expiresAt in 1..now) {
            return PairLinkResult.Expired(link)
        }
        return PairLinkResult.Ok(link)
    }
}
