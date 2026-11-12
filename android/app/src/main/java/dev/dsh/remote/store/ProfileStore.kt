package dev.dsh.remote.store

import android.content.Context

/** 已配对桌面的本地配置（MVP 用 SharedPreferences；未来换 EncryptedSharedPreferences/Room）。 */
data class Profile(
    val host: String,
    val port: Int,
    val deviceId: String,
    val role: String,
    val spkiSha256: String,
    val deviceName: String,
) {
    val address: String get() = "$host:$port"

    /** 指纹短码，供人类核对（前 8 个十六进制字符）。 */
    val fingerprintShort: String
        get() {
            val hex = runCatching {
                java.util.Base64.getUrlDecoder().decode(spkiSha256)
            }.getOrNull()?.joinToString("") { b -> "%02X".format(b) } ?: spkiSha256
            return hex.take(8).chunked(2).joinToString(" ")
        }
}

class ProfileStore(context: Context) {

    private val prefs = context.applicationContext
        .getSharedPreferences("dsh_remote_profile", Context.MODE_PRIVATE)

    fun save(profile: Profile) {
        prefs.edit()
            .putString(KEY_HOST, profile.host)
            .putInt(KEY_PORT, profile.port)
            .putString(KEY_DEVICE_ID, profile.deviceId)
            .putString(KEY_ROLE, profile.role)
            .putString(KEY_SPKI, profile.spkiSha256)
            .putString(KEY_DEVICE_NAME, profile.deviceName)
            .apply()
    }

    fun load(): Profile? {
        val host = prefs.getString(KEY_HOST, null)?.takeIf { it.isNotBlank() } ?: return null
        val deviceId = prefs.getString(KEY_DEVICE_ID, null)?.takeIf { it.isNotBlank() } ?: return null
        val spki = prefs.getString(KEY_SPKI, null)?.takeIf { it.isNotBlank() } ?: return null
        return Profile(
            host = host,
            port = prefs.getInt(KEY_PORT, DEFAULT_PORT),
            deviceId = deviceId,
            role = prefs.getString(KEY_ROLE, null) ?: "approver",
            spkiSha256 = spki,
            deviceName = prefs.getString(KEY_DEVICE_NAME, null) ?: DEFAULT_DEVICE_NAME,
        )
    }

    fun clear() {
        prefs.edit().clear().apply()
    }

    companion object {
        const val DEFAULT_PORT = 52490
        const val DEFAULT_HOST = "192.168.3.30"
        const val DEFAULT_DEVICE_NAME = "vivo Pad2"
        private const val KEY_HOST = "host"
        private const val KEY_PORT = "port"
        private const val KEY_DEVICE_ID = "deviceId"
        private const val KEY_ROLE = "role"
        private const val KEY_SPKI = "spkiSha256"
        private const val KEY_DEVICE_NAME = "deviceName"
    }
}
