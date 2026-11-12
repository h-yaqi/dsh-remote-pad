package dev.dsh.remote.net

import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient

/**
 * TLS：桌面用自签证书，App 通过 SPKI（SubjectPublicKeyInfo）SHA-256 固定身份（03 §2/§5）。
 * - pinned != null：只信任 SPKI 摘要完全一致的叶子证书（指纹固定 / 防中间人）。
 * - pinned == null：首次配对（TOFU）模式，把握手时观察到的 SPKI 记录下来；
 *   随后必须与 /v1/health 的 tls.sha256 比对一致才落 pin。
 * 主机名不参与校验（自签证书常不含 IP SAN），身份完全由 SPKI 承载。
 */
class SpkiTrustManager(
    private val pinned: ByteArray?,
    private val onObserved: ((ByteArray) -> Unit)? = null,
) : X509TrustManager {

    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        if (chain.isEmpty()) throw CertificateException("证书链为空")
        val leaf = chain[0]
        val pin = Net.sha256(leaf.publicKey.encoded)
        if (pinned != null) {
            if (!MessageDigest.isEqual(pin, pinned)) {
                throw CertificateException("证书指纹与已配对时不一致（可能是中间人）")
            }
        } else {
            onObserved?.invoke(pin)
        }
    }

    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = Unit

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

object Net {

    fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    fun b64Url(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun b64UrlDecode(value: String): ByteArray? =
        runCatching { Base64.getUrlDecoder().decode(normalizeB64(value)) }.getOrNull()

    /** 归一化 base64url：去空白、去填充、+ / 换成 - _。 */
    fun normalizeB64(value: String): String =
        value.trim()
            .replace('+', '-')
            .replace('/', '_')
            .replace("=", "")

    fun pinBytes(spkiB64: String): ByteArray? =
        b64UrlDecode(spkiB64)?.takeIf { it.size == 32 }

    fun sslContext(trustManager: X509TrustManager): SSLContext {
        val ctx = SSLContext.getInstance("TLS")
        ctx.init(null, arrayOf(trustManager), SecureRandom())
        return ctx
    }

    /**
     * @param pinned 已固定的 SPKI SHA-256；null 表示首次配对（TOFU 观察模式）。
     * @param onObserved 观察模式下握手拿到的 SPKI 摘要（32 字节）。
     * @param webSocket 长连接需要 pingInterval，忽略读超时。
     */
    fun client(
        pinned: ByteArray?,
        onObserved: ((ByteArray) -> Unit)? = null,
        webSocket: Boolean = false,
    ): OkHttpClient {
        val tm = SpkiTrustManager(pinned, onObserved)
        val builder = OkHttpClient.Builder()
            .sslSocketFactory(sslContext(tm).socketFactory, tm)
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(12, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false)
        if (webSocket) {
            builder.readTimeout(0, TimeUnit.MILLISECONDS)
            builder.pingInterval(20, TimeUnit.SECONDS)
        } else {
            builder.readTimeout(30, TimeUnit.SECONDS)
        }
        return builder.build()
    }

    /** 释放一个临时 client（配对/健康检查用）。 */
    fun shutdown(client: OkHttpClient) {
        runCatching { client.connectionPool.evictAll() }
        runCatching { client.dispatcher.executorService.shutdown() }
    }
}
