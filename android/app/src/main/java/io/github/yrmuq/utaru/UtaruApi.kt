package io.github.yrmuq.utaru

import android.net.Uri
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class AuthStatusResult(
    val setupRequired: Boolean,
    val authenticated: Boolean,
)

data class DeviceLoginResult(
    val username: String,
    val deviceId: String,
    val deviceToken: String,
)

data class MobileStatusResult(
    val activeTaskCount: Int,
    val activeWaitingCount: Int,
    val channel: String,
    val firebaseClient: FirebaseClientConfig,
    val ntfy: NtfyConfig,
)

class ApiFault(val code: String, override val message: String, val status: Int) : Exception(message)

object UtaruApi {
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    fun normalizeUrl(raw: String): String {
        val trimmed = raw.trim().trimEnd('/')
        val withScheme = if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            trimmed
        } else {
            "https://$trimmed"
        }
        val uri = Uri.parse(withScheme)
        val host = uri.host ?: throw IllegalArgumentException("Некорректный адрес сервера")
        val scheme = uri.scheme?.lowercase() ?: "https"
        if (scheme == "http" && host !in setOf("localhost", "127.0.0.1", "10.0.2.2")) {
            throw IllegalArgumentException("Для внешних адресов и доменов используйте https://")
        }
        return withScheme
    }

    fun checkAuthStatus(baseUrl: String): AuthStatusResult {
        val req = Request.Builder().url("$baseUrl/api/auth/status").get().build()
        client.newCall(req).execute().use { res ->
            val body = res.body?.string() ?: "{}"
            val json = JSONObject(body)
            if (!res.isSuccessful) throw ApiFault(json.optString("code"), json.optString("message", "HTTP ${res.code}"), res.code)
            return AuthStatusResult(
                setupRequired = json.optBoolean("setupRequired", false),
                authenticated = json.optBoolean("authenticated", false),
            )
        }
    }

    fun loginDevice(baseUrl: String, username: String, password: String, totpCode: String?, deviceName: String): DeviceLoginResult {
        val payload = JSONObject().apply {
            put("username", username)
            put("password", password)
            put("mode", "device")
            put("deviceName", deviceName)
            put("platform", "android")
            if (!totpCode.isNullOrBlank()) put("code", totpCode.trim())
        }
        val req = Request.Builder()
            .url("$baseUrl/api/auth/login")
            .post(payload.toString().toRequestBody(jsonMedia))
            .build()
        client.newCall(req).execute().use { res ->
            val json = JSONObject(res.body?.string() ?: "{}")
            if (!res.isSuccessful) {
                throw ApiFault(json.optString("code", "UTR-009"), json.optString("message", "Ошибка входа"), res.code)
            }
            val device = json.getJSONObject("device")
            return DeviceLoginResult(
                username = json.optString("username", username),
                deviceId = device.getString("id"),
                deviceToken = device.getString("token"),
            )
        }
    }

    fun createWebViewCookie(baseUrl: String, deviceToken: String): String {
        val req = Request.Builder()
            .url("$baseUrl/api/auth/device-session")
            .header("Authorization", "Bearer $deviceToken")
            .post("{}".toRequestBody(jsonMedia))
            .build()
        client.newCall(req).execute().use { res ->
            if (!res.isSuccessful) {
                val json = runCatching { JSONObject(res.body?.string() ?: "{}") }.getOrNull()
                throw ApiFault(json?.optString("code") ?: "UTR-006", json?.optString("message") ?: "Ошибка сессии", res.code)
            }
            val cookies = res.headers("Set-Cookie")
            return cookies.firstOrNull { it.startsWith("utaru_session=") }
                ?: throw ApiFault("UTR-006", "Сервер не выдал cookie сессии", 401)
        }
    }

    fun fetchMobileStatus(baseUrl: String, deviceToken: String): MobileStatusResult {
        val req = Request.Builder()
            .url("$baseUrl/api/mobile/status")
            .header("Authorization", "Bearer $deviceToken")
            .get()
            .build()
        client.newCall(req).execute().use { res ->
            val json = JSONObject(res.body?.string() ?: "{}")
            if (!res.isSuccessful) {
                throw ApiFault(json.optString("code", "UTR-009"), json.optString("message", "Ошибка статуса"), res.code)
            }
            val tasks = json.optJSONArray("activeTasks")
            var working = 0
            var waiting = 0
            if (tasks != null) {
                for (i in 0 until tasks.length()) {
                    val t = tasks.optJSONObject(i) ?: continue
                    if (t.optString("status") == "waiting") waiting++ else working++
                }
            }
            val notif = json.optJSONObject("notifications") ?: JSONObject()
            val fb = notif.optJSONObject("firebase")?.optJSONObject("client")
            val ntfy = notif.optJSONObject("ntfy")
            return MobileStatusResult(
                activeTaskCount = working + waiting,
                activeWaitingCount = waiting,
                channel = notif.optString("channel", "direct"),
                firebaseClient = FirebaseClientConfig(
                    projectId = fb?.optString("projectId") ?: "",
                    appId = fb?.optString("appId") ?: "",
                    apiKey = fb?.optString("apiKey") ?: "",
                    messagingSenderId = fb?.optString("messagingSenderId") ?: "",
                ),
                ntfy = NtfyConfig(
                    url = ntfy?.optString("url") ?: "",
                    topic = ntfy?.optString("topic") ?: "",
                    authKind = ntfy?.optString("authKind") ?: "none",
                    token = ntfy?.optString("token") ?: "",
                    username = ntfy?.optString("username") ?: "",
                    password = ntfy?.optString("password") ?: "",
                ),
            )
        }
    }

    fun registerPushToken(baseUrl: String, deviceToken: String, fcmToken: String) {
        val payload = JSONObject().apply { put("fcmToken", fcmToken) }
        val req = Request.Builder()
            .url("$baseUrl/api/auth/devices/push-token")
            .header("Authorization", "Bearer $deviceToken")
            .post(payload.toString().toRequestBody(jsonMedia))
            .build()
        client.newCall(req).execute().close()
    }

    fun revokeDevice(baseUrl: String, deviceToken: String, deviceId: String) {
        val payload = JSONObject().apply { put("id", deviceId) }
        val req = Request.Builder()
            .url("$baseUrl/api/auth/devices/revoke")
            .header("Authorization", "Bearer $deviceToken")
            .post(payload.toString().toRequestBody(jsonMedia))
            .build()
        client.newCall(req).execute().close()
    }
}
