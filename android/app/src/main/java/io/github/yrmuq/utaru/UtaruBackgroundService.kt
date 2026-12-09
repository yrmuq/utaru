package io.github.yrmuq.utaru

import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.util.Base64
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSource
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class UtaruBackgroundService : Service() {
    companion object {
        const val ACTION_START = "io.github.yrmuq.utaru.BG_START"
        const val ACTION_STOP = "io.github.yrmuq.utaru.BG_STOP"

        fun sync(context: Context) {
            val store = ServerStore(context)
            val server = store.activeServer()
            if (server == null || server.deviceToken.isBlank()) {
                context.stopService(Intent(context, UtaruBackgroundService::class.java))
                return
            }
            if (!store.backgroundAlways && server.notificationChannel == "firebase") {
                context.stopService(Intent(context, UtaruBackgroundService::class.java))
                return
            }
            val intent = Intent(context, UtaruBackgroundService::class.java).apply { action = ACTION_START }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }

    private val executor = Executors.newCachedThreadPool()
    private val running = AtomicBoolean(false)
    private val ntfyLock = Any()
    @Volatile private var directSocket: WebSocket? = null
    @Volatile private var ntfyCall: okhttp3.Call? = null
    @Volatile private var workerGeneration = 0
    @Volatile private var ntfyGeneration = 0
    @Volatile private var activeNtfyKey: String? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val server = ServerStore(this).activeServer()
        if (server == null || server.deviceToken.isBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(
            NotificationHelper.FOREGROUND_ID,
            NotificationHelper.buildStatusNotification(this, 0, server.name),
        )
        running.set(true)
        val gen = ++workerGeneration
        closeConnections()
        executor.execute { runLoop(gen) }
        return START_STICKY
    }

    private fun updateStatusNotification(count: Int, serverName: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(
            NotificationHelper.FOREGROUND_ID,
            NotificationHelper.buildStatusNotification(this, count, serverName),
        )
    }

    private fun closeConnections() {
        runCatching { directSocket?.close(1000, "reload") }
        directSocket = null
        synchronized(ntfyLock) {
            ntfyGeneration++
            activeNtfyKey = null
            runCatching { ntfyCall?.cancel() }
            ntfyCall = null
        }
    }

    private fun syncNtfyListener(gen: Int, server: ServerEntry) {
        synchronized(ntfyLock) {
            if (server.notificationChannel == "ntfy" && server.ntfy.isValid) {
                val ntfy = server.ntfy
                val key = "${server.id}|${ntfy.url}|${ntfy.topic}|${ntfy.authKind}|${ntfy.token}|${ntfy.username}|${ntfy.password}"
                if (key == activeNtfyKey && ntfyGeneration > 0) return
                runCatching { ntfyCall?.cancel() }
                ntfyCall = null
                val nGen = ++ntfyGeneration
                activeNtfyKey = key
                executor.execute { listenNtfyLoop(gen, nGen, server) }
            } else {
                ntfyGeneration++
                activeNtfyKey = null
                runCatching { ntfyCall?.cancel() }
                ntfyCall = null
            }
        }
    }

    private fun runLoop(gen: Int) {
        var backoffMs = 3_000L
        while (running.get() && gen == workerGeneration) {
            val store = ServerStore(this)
            val server = store.activeServer() ?: break
            try {
                val status = UtaruApi.fetchMobileStatus(server.baseUrl, server.deviceToken)
                val updated = server.copy(
                    notificationChannel = status.channel,
                    firebaseClient = status.firebaseClient,
                    ntfy = status.ntfy,
                )
                store.saveServer(updated)
                updateStatusNotification(status.activeTaskCount, updated.name)
                backoffMs = 3_000L

                if (status.channel == "firebase" && status.firebaseClient.isValid) {
                    UtaruFirebaseMessagingService.syncDynamicConfig(this, updated)
                    if (!store.backgroundAlways && status.activeTaskCount == 0) {
                        stopSelf()
                        return
                    }
                }

                syncNtfyListener(gen, updated)

                connectDirectAndWait(gen, updated)
            } catch (e: ApiFault) {
                if (e.status == 401) {
                    stopSelf()
                    return
                }
            } catch (_: Exception) {
            }
            if (!running.get() || gen != workerGeneration) break
            Thread.sleep(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
        }
    }

    private fun connectDirectAndWait(gen: Int, server: ServerEntry) {
        val wsUrl = server.baseUrl
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://") + "/ws/mobile"
        val lock = Object()
        val done = AtomicBoolean(false)
        val req = Request.Builder()
            .url(wsUrl)
            .header("Authorization", "Bearer ${server.deviceToken}")
            .build()
        val ws = UtaruApi.client.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (gen != workerGeneration) return
                    val json = runCatching { JSONObject(text) }.getOrNull() ?: return
                    when (json.optString("type")) {
                        "status" -> {
                            val count = json.optJSONArray("activeTasks")?.length() ?: 0
                            updateStatusNotification(count, server.name)
                        }
                        "notification" -> {
                            val event = json.optString("event")
                            if (event.isNotBlank() && server.notificationChannel == "direct") {
                                NotificationHelper.showAlert(
                                    context = this@UtaruBackgroundService,
                                    title = json.optString("title", "Utaru"),
                                    body = json.optString("body", ""),
                                    serverId = server.id,
                                    profile = json.optString("profile"),
                                    project = json.optString("project"),
                                    chat = json.optString("chat"),
                                )
                            }
                        }
                    }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    done.set(true)
                    synchronized(lock) { lock.notifyAll() }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    done.set(true)
                    synchronized(lock) { lock.notifyAll() }
                }
            },
        )
        directSocket = ws
        synchronized(lock) {
            while (!done.get() && running.get() && gen == workerGeneration) {
                lock.wait(5_000L)
            }
        }
        runCatching { ws.close(1000, null) }
    }

    private fun listenNtfyLoop(gen: Int, nGen: Int, server: ServerEntry) {
        val ntfy = server.ntfy
        if (!ntfy.isValid) return
        val base = ntfy.url.trimEnd('/')
        val topic = Uri.encode(ntfy.topic)
        var backoffMs = 3_000L
        while (running.get() && gen == workerGeneration && nGen == ntfyGeneration) {
            try {
                val reqBuilder = Request.Builder().url("$base/$topic/json?since=now")
                if (ntfy.authKind == "bearer" && ntfy.token.isNotBlank()) {
                    reqBuilder.header("Authorization", "Bearer ${ntfy.token}")
                } else if (ntfy.authKind == "basic" && ntfy.username.isNotBlank()) {
                    val creds = Base64.encodeToString("${ntfy.username}:${ntfy.password}".toByteArray(), Base64.NO_WRAP)
                    reqBuilder.header("Authorization", "Basic $creds")
                }
                val call = UtaruApi.client.newBuilder().readTimeout(0, java.util.concurrent.TimeUnit.MILLISECONDS).build()
                    .newCall(reqBuilder.build())
                synchronized(ntfyLock) {
                    if (gen != workerGeneration || nGen != ntfyGeneration) return
                    ntfyCall = call
                }
                call.execute().use { res ->
                    if (!res.isSuccessful) throw RuntimeException("ntfy ${res.code}")
                    backoffMs = 3_000L
                    val source: BufferedSource = res.body?.source() ?: return@use
                    while (running.get() && gen == workerGeneration && nGen == ntfyGeneration && !source.exhausted()) {
                        val line = source.readUtf8Line() ?: break
                        if (line.isBlank()) continue
                        val obj = runCatching { JSONObject(line) }.getOrNull() ?: continue
                        if (obj.optString("event") != "message") continue
                        val click = obj.optString("click")
                        val clickUri = if (click.isNotBlank()) runCatching { Uri.parse(click) }.getOrNull() else null
                        NotificationHelper.showAlert(
                            context = this,
                            title = obj.optString("title", "Utaru"),
                            body = obj.optString("message", ""),
                            serverId = server.id,
                            profile = clickUri?.getQueryParameter("profile"),
                            project = clickUri?.getQueryParameter("project"),
                            chat = clickUri?.getQueryParameter("chat"),
                        )
                    }
                }
            } catch (_: Exception) {
            }
            if (!running.get() || gen != workerGeneration || nGen != ntfyGeneration) break
            Thread.sleep(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
        }
    }

    override fun onDestroy() {
        running.set(false)
        workerGeneration++
        closeConnections()
        executor.shutdownNow()
        super.onDestroy()
    }
}
