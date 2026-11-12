package dev.dsh.remote.util

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** 全局 JSON 编解码器：未知字段忽略（协议 03 §4：未知字段忽略、未知 t 关闭连接）。 */
val DshJson: Json = Json {
    ignoreUnknownKeys = true
    isLenient = true
    encodeDefaults = true
    explicitNulls = false
}

fun parseJsonObject(text: String): JsonObject? =
    runCatching { DshJson.parseToJsonElement(text) as? JsonObject }.getOrNull()

fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject

fun JsonObject.arr(key: String): JsonArray? = this[key] as? JsonArray

fun JsonObject.raw(key: String): JsonElement? = this[key]?.takeIf { it !is JsonNull }

fun JsonObject.str(key: String): String? {
    val e = this[key] ?: return null
    if (e is JsonNull) return null
    return (e as? JsonPrimitive)?.let { runCatching { it.content }.getOrNull() }
}

fun JsonObject.lng(key: String): Long? = str(key)?.toLongOrNull()

fun JsonObject.int(key: String): Int? = str(key)?.toIntOrNull()

fun JsonObject.bool(key: String): Boolean? = str(key)?.toBooleanStrictOrNull()

fun JsonObject.intOr(key: String, def: Int): Int = int(key) ?: def

fun JsonObject.longOr(key: String, def: Long): Long = lng(key) ?: def

fun JsonObject.boolOr(key: String, def: Boolean): Boolean = bool(key) ?: def

/** 取文本：字符串原样，对象/数组走 JSON 序列化（tool.call.args 可能不是字符串）。 */
fun JsonObject.text(key: String): String? {
    val e = raw(key) ?: return null
    return when (e) {
        is JsonPrimitive -> runCatching { e.content }.getOrNull()
        else -> e.toString()
    }
}

fun JsonObject.strList(key: String): List<String> =
    arr(key)?.mapNotNull { (it as? JsonPrimitive)?.let { p -> runCatching { p.content }.getOrNull() } } ?: emptyList()

fun JsonObject.objList(key: String): List<JsonObject> =
    arr(key)?.mapNotNull { it as? JsonObject } ?: emptyList()
