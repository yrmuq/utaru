package io.github.yrmuq.utaru

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import java.util.concurrent.atomic.AtomicInteger

object NotificationHelper {
    const val CHANNEL_STATUS = "utaru_status"
    const val CHANNEL_ALERTS = "utaru_alerts"
    const val FOREGROUND_ID = 1001
    private val alertSeq = AtomicInteger(2000)

    fun ensureChannels(context: Context) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_STATUS) == null) {
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_STATUS,
                    context.getString(R.string.notif_channel_status),
                    NotificationManager.IMPORTANCE_LOW,
                ),
            )
        }
        if (nm.getNotificationChannel(CHANNEL_ALERTS) == null) {
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ALERTS,
                    context.getString(R.string.notif_channel_alerts),
                    NotificationManager.IMPORTANCE_HIGH,
                ),
            )
        }
    }

    fun buildStatusNotification(context: Context, activeCount: Int, serverName: String): Notification {
        ensureChannels(context)
        val text = if (activeCount > 0) {
            context.getString(R.string.notif_bg_working, activeCount)
        } else {
            context.getString(R.string.notif_bg_idle)
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(context, CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_utaru_logo)
            .setContentTitle(if (serverName.isNotBlank()) "Utaru · $serverName" else "Utaru")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .build()
    }

    fun showAlert(
        context: Context,
        title: String,
        body: String,
        serverId: String? = null,
        profile: String? = null,
        project: String? = null,
        chat: String? = null,
    ) {
        ensureChannels(context)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (!serverId.isNullOrBlank()) putExtra(MainActivity.EXTRA_SERVER_ID, serverId)
            if (!profile.isNullOrBlank()) putExtra(MainActivity.EXTRA_PROFILE, profile)
            if (!project.isNullOrBlank()) putExtra(MainActivity.EXTRA_PROJECT, project)
            if (!chat.isNullOrBlank()) putExtra(MainActivity.EXTRA_CHAT, chat)
        }
        val id = alertSeq.incrementAndGet()
        val pi = PendingIntent.getActivity(context, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_utaru_logo)
            .setContentTitle(title.ifBlank { "Utaru" })
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pi)
            .build()
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(id, notification)
    }
}
