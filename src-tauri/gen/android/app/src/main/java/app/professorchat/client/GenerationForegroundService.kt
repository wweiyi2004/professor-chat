package app.professorchat.client

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.UUID
import kotlin.math.abs

/**
 * Foreground service keeping streaming generation alive across backgrounding and screen lock.
 *
 * Uses Android's `dataSync` foreground service type, exposes notification actions to stop
 * generation or return to the target `(sessionId, replyId)`, and emits an interruption notice
 * if Android enforces foreground service timeouts (`onTimeout`) or removes the task.
 */
class GenerationForegroundService : Service() {
  companion object {
    const val CHANNEL_ONGOING_ID = "professor_chat_generation_ongoing"
    const val CHANNEL_COMPLETE_ID = "professor_chat_generation_complete"
    const val ONGOING_NOTIFICATION_ID = 1001

    private const val ACTION_SYNC = "app.professorchat.client.action.GENERATION_SYNC"
    private const val ACTION_STOP_FROM_NOTIFICATION = "app.professorchat.client.action.GENERATION_STOP"
    private const val EXTRA_STOP_TASK_ID = "stopTaskId"

    @Volatile
    private var running = false

    fun syncForegroundState(context: Context) {
      val appContext = context.applicationContext
      ensureChannels(appContext)
      val active = AndroidPlatformState.listActiveGenerationTasks()
      if (active.isEmpty()) {
        if (running) {
          appContext.stopService(Intent(appContext, GenerationForegroundService::class.java))
        }
        NotificationManagerCompat.from(appContext).cancel(ONGOING_NOTIFICATION_ID)
        return
      }
      val intent = Intent(appContext, GenerationForegroundService::class.java).apply {
        action = ACTION_SYNC
      }
      ContextCompat.startForegroundService(appContext, intent)
    }

    fun cancelCompletionNotification(context: Context, sessionId: String, replyId: String) {
      NotificationManagerCompat.from(context.applicationContext)
        .cancel(completionNotificationId(sessionId, replyId))
    }

    fun postTerminalNotificationIfNeeded(
      context: Context,
      task: GenerationTaskInfo,
      status: String,
      notifyEvenIfForeground: Boolean = false,
    ) {
      val appContext = context.applicationContext
      ensureChannels(appContext)
      if (!notifyEvenIfForeground && AndroidPlatformState.isAppForeground()) {
        return
      }
      val title = task.title.takeIf { it.isNotBlank() } ?: when (status) {
        "interrupted", "timeout" -> appContext.getString(R.string.generation_default_interrupted_title)
        else -> appContext.getString(R.string.generation_default_completed_title)
      }
      val body = task.preview.takeIf { it.isNotBlank() }
        ?: if (status == "interrupted" || status == "timeout") {
          appContext.getString(R.string.generation_default_interrupted_body)
        } else {
          appContext.getString(R.string.app_name)
        }

      val openIntent = buildOpenSessionPendingIntent(
        context = appContext,
        sessionId = task.sessionId,
        replyId = task.replyId,
        taskId = task.taskId,
        status = status,
        requestCode = completionNotificationId(task.sessionId, task.replyId),
      )

      val notification = NotificationCompat.Builder(appContext, CHANNEL_COMPLETE_ID)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setContentIntent(openIntent)
        .setAutoCancel(true)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .build()

      try {
        NotificationManagerCompat.from(appContext)
          .notify(completionNotificationId(task.sessionId, task.replyId), notification)
      } catch (_: SecurityException) {
      }
    }

    private fun ensureChannels(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return
      }
      val manager = context.getSystemService(NotificationManager::class.java) ?: return
      if (manager.getNotificationChannel(CHANNEL_ONGOING_ID) == null) {
        val ongoing = NotificationChannel(
          CHANNEL_ONGOING_ID,
          context.getString(R.string.generation_channel_ongoing_name),
          NotificationManager.IMPORTANCE_LOW,
        ).apply {
          description = context.getString(R.string.generation_channel_ongoing_desc)
          setShowBadge(false)
        }
        manager.createNotificationChannel(ongoing)
      }
      if (manager.getNotificationChannel(CHANNEL_COMPLETE_ID) == null) {
        val complete = NotificationChannel(
          CHANNEL_COMPLETE_ID,
          context.getString(R.string.generation_channel_complete_name),
          NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
          description = context.getString(R.string.generation_channel_complete_desc)
        }
        manager.createNotificationChannel(complete)
      }
    }

    private fun completionNotificationId(sessionId: String, replyId: String): Int =
      2000 + (abs("$sessionId:$replyId".hashCode()) % 10000)

    private fun buildOpenSessionPendingIntent(
      context: Context,
      sessionId: String,
      replyId: String,
      taskId: String?,
      status: String,
      requestCode: Int,
    ): PendingIntent {
      val launchIntent = Intent(context, MainActivity::class.java).apply {
        action = "app.professorchat.client.action.OPEN_SESSION"
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
          Intent.FLAG_ACTIVITY_CLEAR_TOP or
          Intent.FLAG_ACTIVITY_NEW_TASK
        putExtra(AndroidPlatformState.EXTRA_ROUTE_ID, UUID.randomUUID().toString())
        putExtra(AndroidPlatformState.EXTRA_SESSION_ID, sessionId)
        putExtra(AndroidPlatformState.EXTRA_REPLY_ID, replyId)
        putExtra(AndroidPlatformState.EXTRA_TASK_ID, taskId)
        putExtra(AndroidPlatformState.EXTRA_ROUTE_STATUS, status)
      }
      return PendingIntent.getActivity(
        context,
        requestCode,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    running = true
    ensureChannels(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP_FROM_NOTIFICATION) {
      handleNotificationStop(intent.getStringExtra(EXTRA_STOP_TASK_ID))
    }

    val active = AndroidPlatformState.listActiveGenerationTasks()
    val notification = buildOngoingNotification(active)
    val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
    } else {
      0
    }
    ServiceCompat.startForeground(this, ONGOING_NOTIFICATION_ID, notification, fgsType)

    if (active.isEmpty()) {
      stopForegroundAndSelf(startId)
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int) {
    handleSystemTimeout(startId, "foreground_service_timeout")
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    handleSystemTimeout(startId, "foreground_service_timeout_$fgsType")
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    val active = AndroidPlatformState.listActiveGenerationTasks()
    for (task in active) {
      AndroidPlatformState.enqueueGenerationAction(
        GenerationControlAction(
          action = "task_removed",
          taskId = task.taskId,
          sessionId = task.sessionId,
          replyId = task.replyId,
          reason = "recents_task_removed",
          atMs = System.currentTimeMillis(),
        ),
      )
      postTerminalNotificationIfNeeded(
        context = this,
        task = task,
        status = "interrupted",
        notifyEvenIfForeground = true,
      )
    }
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    running = false
    super.onDestroy()
  }

  private fun handleNotificationStop(requestedTaskId: String?) {
    val active = AndroidPlatformState.listActiveGenerationTasks()
    val targets = if (!requestedTaskId.isNullOrBlank()) {
      active.filter { it.taskId == requestedTaskId }
    } else {
      active
    }
    val now = System.currentTimeMillis()
    for (task in targets) {
      AndroidPlatformState.removeGenerationTask(task.taskId)
      AndroidPlatformState.enqueueGenerationAction(
        GenerationControlAction(
          action = "stop",
          taskId = task.taskId,
          sessionId = task.sessionId,
          replyId = task.replyId,
          reason = "notification_action",
          atMs = now,
        ),
      )
    }
  }

  private fun handleSystemTimeout(startId: Int, reason: String) {
    val remaining = AndroidPlatformState.clearAllGenerationTasks()
    val now = System.currentTimeMillis()
    for (task in remaining) {
      AndroidPlatformState.enqueueGenerationAction(
        GenerationControlAction(
          action = "timeout",
          taskId = task.taskId,
          sessionId = task.sessionId,
          replyId = task.replyId,
          reason = reason,
          atMs = now,
        ),
      )
      postTerminalNotificationIfNeeded(
        context = this,
        task = task,
        status = "timeout",
        notifyEvenIfForeground = true,
      )
    }
    stopForegroundAndSelf(startId)
  }

  private fun stopForegroundAndSelf(startId: Int? = null) {
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    running = false
    if (startId != null) {
      stopSelf(startId)
    } else {
      stopSelf()
    }
  }

  private fun buildOngoingNotification(active: List<GenerationTaskInfo>): Notification {
    val primary = active.lastOrNull()
    val baseTitle = primary?.title?.takeIf { it.isNotBlank() }
      ?: getString(R.string.generation_default_title)
    val title = if (active.size > 1) "$baseTitle (+${active.size - 1})" else baseTitle
    val preview = primary?.preview?.takeIf { it.isNotBlank() }
      ?: getString(R.string.app_name)

    val builder = NotificationCompat.Builder(this, CHANNEL_ONGOING_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(preview)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setProgress(0, 0, true)

    if (primary != null) {
      builder.setContentIntent(
        buildOpenSessionPendingIntent(
          context = this,
          sessionId = primary.sessionId,
          replyId = primary.replyId,
          taskId = primary.taskId,
          status = primary.status,
          requestCode = ONGOING_NOTIFICATION_ID,
        ),
      )

      val stopIntent = Intent(this, GenerationForegroundService::class.java).apply {
        action = ACTION_STOP_FROM_NOTIFICATION
        putExtra(EXTRA_STOP_TASK_ID, primary.taskId)
      }
      val stopPendingIntent = PendingIntent.getService(
        this,
        ONGOING_NOTIFICATION_ID + 1,
        stopIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      builder.addAction(
        android.R.drawable.ic_media_pause,
        getString(R.string.generation_action_stop),
        stopPendingIntent,
      )
    }

    return builder.build()
  }
}
