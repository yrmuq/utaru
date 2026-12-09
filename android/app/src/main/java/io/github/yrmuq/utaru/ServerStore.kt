package io.github.yrmuq.utaru

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

data class FirebaseClientConfig(
    val projectId: String = "",
    val appId: String = "",
    val apiKey: String = "",
    val messagingSenderId: String = "",
) {
    val isValid: Boolean
        get() = projectId.isNotBlank() && appId.isNotBlank() && apiKey.isNotBlank() && messagingSenderId.isNotBlank()
}

data class NtfyConfig(
    val url: String = "",
    val topic: String = "",
    val authKind: String = "none",
    val token: String = "",
    val username: String = "",
    val password: String = "",
) {
    val isValid: Boolean get() = url.isNotBlank() && topic.isNotBlank()
}

data class ServerEntry(
    val id: String,
    val name: String,
    val baseUrl: String,
    val username: String,
    val deviceId: String,
    val deviceToken: String,
    val notificationChannel: String = "direct",
    val firebaseClient: FirebaseClientConfig = FirebaseClientConfig(),
    val ntfy: NtfyConfig = NtfyConfig(),
)

class ServerStore(context: Context) {
    private val prefs: SharedPreferences

    init {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        prefs = EncryptedSharedPreferences.create(
            context,
            "utaru_secure_store",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    var biometricLock: Boolean
        get() = prefs.getBoolean("biometric_lock", false)
        set(value) = prefs.edit().putBoolean("biometric_lock", value).apply()

    var backgroundAlways: Boolean
        get() = prefs.getBoolean("background_always", true)
        set(value) = prefs.edit().putBoolean("background_always", value).apply()

    var activeServerId: String?
        get() = prefs.getString("active_server_id", null)
        set(value) = prefs.edit().putString("active_server_id", value).apply()

    fun listServers(): List<ServerEntry> {
        val raw = prefs.getString("servers_json", "[]") ?: "[]"
        val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
        val result = mutableListOf<ServerEntry>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val fb = obj.optJSONObject("firebaseClient")
            val ntfy = obj.optJSONObject("ntfy")
            result.add(
                ServerEntry(
                    id = obj.optString("id"),
                    name = obj.optString("name"),
                    baseUrl = obj.optString("baseUrl"),
                    username = obj.optString("username"),
                    deviceId = obj.optString("deviceId"),
                    deviceToken = obj.optString("deviceToken"),
                    notificationChannel = obj.optString("notificationChannel", "direct"),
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
                ),
            )
        }
        return result
    }

    fun activeServer(): ServerEntry? {
        val servers = listServers()
        val id = activeServerId
        return servers.firstOrNull { it.id == id } ?: servers.firstOrNull()
    }

    fun findById(id: String?): ServerEntry? = listServers().firstOrNull { it.id == id }

    fun saveServer(entry: ServerEntry): ServerEntry {
        val servers = listServers().toMutableList()
        val finalEntry = if (entry.id.isBlank()) entry.copy(id = UUID.randomUUID().toString()) else entry
        val existingIdx = servers.indexOfFirst { it.id == finalEntry.id || it.baseUrl == finalEntry.baseUrl }
        if (existingIdx >= 0) servers[existingIdx] = finalEntry else servers.add(finalEntry)
        writeServers(servers)
        activeServerId = finalEntry.id
        return finalEntry
    }

    fun removeServer(id: String) {
        val next = listServers().filterNot { it.id == id }
        writeServers(next)
        if (activeServerId == id) activeServerId = next.firstOrNull()?.id
    }

    private fun writeServers(servers: List<ServerEntry>) {
        val arr = JSONArray()
        for (s in servers) {
            arr.put(
                JSONObject().apply {
                    put("id", s.id)
                    put("name", s.name)
                    put("baseUrl", s.baseUrl)
                    put("username", s.username)
                    put("deviceId", s.deviceId)
                    put("deviceToken", s.deviceToken)
                    put("notificationChannel", s.notificationChannel)
                    put(
                        "firebaseClient",
                        JSONObject().apply {
                            put("projectId", s.firebaseClient.projectId)
                            put("appId", s.firebaseClient.appId)
                            put("apiKey", s.firebaseClient.apiKey)
                            put("messagingSenderId", s.firebaseClient.messagingSenderId)
                        },
                    )
                    put(
                        "ntfy",
                        JSONObject().apply {
                            put("url", s.ntfy.url)
                            put("topic", s.ntfy.topic)
                            put("authKind", s.ntfy.authKind)
                            put("token", s.ntfy.token)
                            put("username", s.ntfy.username)
                            put("password", s.ntfy.password)
                        },
                    )
                },
            )
        }
        prefs.edit().putString("servers_json", arr.toString()).apply()
    }
}
