package dev.dsh.remote.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PublicKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/**
 * 设备身份：Android Keystore 内的 P-256 密钥对（协议 03 §3.1）。
 * - 私钥永不导出，只在 Keystore 内做 SHA256withECDSA 签名；
 * - 公钥 DER → base64url 无填充，配对时上传给桌面；
 * - 签名结果为 DER 编码（协议明确要求 DER，不是 raw r||s）。
 */
class DeviceKey(private val alias: String = "dsh-pad-p256") {

    private val keyStore: KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    @Synchronized
    fun ensureKeyPair(): PublicKey {
        if (keyStore.containsAlias(alias)) {
            keyStore.getCertificate(alias)?.publicKey?.let { return it }
        }
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(false) // 断线重连/通知动作需要无人值守签名
            .build()
        KeyPairGenerator.getInstance("EC", ANDROID_KEYSTORE).apply { initialize(spec) }.generateKeyPair()
        return keyStore.getCertificate(alias).publicKey
    }

    /** 公钥 DER 的 base64url（无填充），用于 POST /v1/pair。 */
    fun publicKeyDerB64Url(): String = b64Url(ensureKeyPair().encoded)

    /** 对 UTF-8 数据做 ECDSA-P-256-SHA256 签名，返回 DER 字节。 */
    fun sign(data: ByteArray): ByteArray {
        ensureKeyPair()
        val entry = keyStore.getEntry(alias, null) as? KeyStore.PrivateKeyEntry
            ?: error("设备私钥不可用，请重新配对")
        return Signature.getInstance("SHA256withECDSA").run {
            initSign(entry.privateKey)
            update(data)
            sign()
        }
    }

    /** 取消配对时销毁密钥。 */
    @Synchronized
    fun delete() {
        runCatching { if (keyStore.containsAlias(alias)) keyStore.deleteEntry(alias) }
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"

        fun b64Url(bytes: ByteArray): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
