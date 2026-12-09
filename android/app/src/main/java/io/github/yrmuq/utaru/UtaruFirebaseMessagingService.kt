package io.github.yrmuq.utaru

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.Executors

class UtaruFirebaseMessagingService : FirebaseMessagingService() {
    companion object {
        private val io = Executors.newSingleThreadExecutor()

        fun syncDynamicConfig(context: Context, server: ServerEntry) {
            val cfg = server.firebaseClient
            if (!cfg.isValid) return
            try {
                val existing = FirebaseApp.getApps(context).firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }
                val options = FirebaseOptions.Builder()
                    .setProjectId(cfg.projectId)
                    .setApplicationId(cfg.appId)
                    .setApiKey(cfg.apiKey)
                    .setGcmSenderId(cfg.messagingSenderId)
                    .build()
                if (existing == null) {
                    FirebaseApp.initializeApp(context.applicationContext, options)
                } else if (existing.options.applicationId != cfg.appId || existing.options.projectId != cfg.projectId) {
                    existing.delete()
                    FirebaseApp.initializeApp(context.applicationContext, options)
                }
                FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                    if (!token.isNullOrBlank()) {
                        io.execute {
                            runCatching { UtaruApi.registerPushToken(server.baseUrl, server.deviceToken, token) }
                        }
                    }
                }
            } catch (_: Exception) {
            }
        }
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        val store = ServerStore(this)
        val activeProjectId = runCatching { FirebaseApp.getInstance().options.projectId }.getOrNull()
        val targets = store.listServers().filter { server ->
            server.deviceToken.isNotBlank() &&
                server.notificationChannel == "firebase" &&
                server.firebaseClient.isValid &&
                (activeProjectId.isNullOrBlank() || server.firebaseClient.projectId == activeProjectId)
        }
        if (targets.isEmpty()) return
        io.execute {
            for (server in targets) {
                runCatching { UtaruApi.registerPushToken(server.baseUrl, server.deviceToken, token) }
            }
        }
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        val data = remoteMessage.data
        val title = data["title"] ?: remoteMessage.notification?.title ?: "Utaru"
        val body = data["body"] ?: remoteMessage.notification?.body ?: ""
        val store = ServerStore(this)
        val servers = store.listServers()
        val fcmProjectId = data["fcmProjectId"]
        val senderId = remoteMessage.from
        val server = servers.firstOrNull { !fcmProjectId.isNullOrBlank() && it.firebaseClient.projectId == fcmProjectId }
            ?: servers.firstOrNull { !senderId.isNullOrBlank() && it.firebaseClient.messagingSenderId == senderId }
            ?: store.activeServer()
        NotificationHelper.showAlert(
            context = this,
            title = title,
            body = body,
            serverId = server?.id,
            profile = data["profile"],
            project = data["project"],
            chat = data["chat"],
        )
    }
}
