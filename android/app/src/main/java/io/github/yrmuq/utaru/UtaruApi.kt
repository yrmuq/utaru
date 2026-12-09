package io.github.yrmuq.utaru

import android.net.Uri
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.net.InetAddress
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
        .addNetworkInterceptor { chain ->
            val request = chain.request()
            if (!request.url.isHttps && !isLocalHost(request.url.host)) {
                throw IOException("Cleartext HTTP is allowed only for local or VPN addresses")
            }
            chain.proceed(request)
        }
        .build()

    private val ipv4Regex = Regex("""^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$""")
    private val ipv6CharsRegex = Regex("""^[0-9a-f:]+$""")
    private val singleLabelRegex = Regex("""^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$""")

    fun isLocalHost(rawHost: String): Boolean {
        val clean = rawHost.trim().removeSurrounding("[", "]").substringBefore('%').lowercase()
        if (clean.isEmpty()) return false
        if (clean == "localhost" || clean.endsWith(".localhost") || clean.endsWith(".local")) return true
        val ipv4 = ipv4Regex.matchEntire(clean)
        if (ipv4 != null) {
            val parts = ipv4.groupValues.drop(1).mapNotNull { it.toIntOrNull() }
            if (parts.size != 4 || parts.any { it !in 0..255 }) return false
            val (a, b, _, _) = parts
            return a == 127 ||
                a == 10 ||
                (a == 192 && b == 168) ||
                (a == 172 && b in 16..31) ||
                (a == 100 && b in 64..127) ||
                (a == 169 && b == 254)
        }
        if (clean.contains(':')) {
            if (!ipv6CharsRegex.matches(clean)) return false
            val addr = runCatching { InetAddress.getByName(clean) }.getOrNull() ?: return false
            val bytes = addr.address
            val isUla = bytes.size == 16 && (bytes[0].toInt() and 0xfe) == 0xfc
            return addr.isLoopbackAddress || addr.isLinkLocalAddress || addr.isSiteLocalAddress || isUla
        }
        return !clean.contains('.') && singleLabelRegex.matches(clean)
    }

    fun normalizeUrl(raw: String): String {
        val trimmed = raw.trim().trimEnd('/')
        if (trimmed.isEmpty()) throw IllegalArgumentException("Укажите адрес сервера")
        val hasExplicitScheme = Regex("""^[a-zA-Z][a-zA-Z0-9+.-]*://""").containsMatchIn(trimmed)
        val withScheme = if (hasExplicitScheme) {
            val idx = trimmed.indexOf("://")
            val scheme = trimmed.substring(0, idx).lowercase()
            if (scheme !in setOf("http", "https")) throw IllegalArgumentException("Поддерживаются только http:// и https://")
            "$scheme${trimmed.substring(idx)}"
        } else {
            val probeHost = Uri.parse("https://$trimmed").host
            if (probeHost != null && isLocalHost(probeHost)) "http://$trimmed" else "https://$trimmed"
        }
        val uri = Uri.parse(withScheme)
        val host = uri.host ?: throw IllegalArgumentException("Некорректный адрес сервера")
        val scheme = uri.scheme?.lowercase() ?: "https"
        if (scheme == "http" && !isLocalHost(host)) {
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
