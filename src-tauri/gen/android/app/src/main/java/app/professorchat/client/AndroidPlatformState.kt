package app.professorchat.client

import android.content.Context
import android.content.Intent
import app.tauri.plugin.Channel
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

internal object AndroidPlatformState {
  const val EXTRA_ROUTE_ID = "app.professorchat.client.extra.ROUTE_ID"
  const val EXTRA_SESSION_ID = "app.professorchat.client.extra.SESSION_ID"
  const val EXTRA_REPLY_ID = "app.professorchat.client.extra.REPLY_ID"
  const val EXTRA_TASK_ID = "app.professorchat.client.extra.TASK_ID"
  const val EXTRA_ROUTE_STATUS = "app.professorchat.client.extra.ROUTE_STATUS"

  private const val MAX_SEEN_IDS = 64

  private val lock = Any()
  private val shareExecutor = Executors.newSingleThreadExecutor()

  private val activeTasks = LinkedHashMap<String, GenerationTaskInfo>()
  private var pendingNotificationRoute: NotificationRoute? = null
  private val seenRouteIds = LinkedHashSet<String>()

  private val pendingActions = ArrayDeque<GenerationControlAction>()
  private val pendingShares = ArrayDeque<SharedPayload>()
  private val inFlightShares = ArrayList<Future<*>>()
  private val seenShareTokens = LinkedHashSet<String>()

  private var latestInsets = WindowInsetsSnapshot()
  private val resumedActivityHashes = HashSet<Int>()

  @Volatile
  var eventChannel: Channel? = null

  fun onActivityResumed(activityHash: Int) {
    synchronized(lock) {
      resumedActivityHashes.add(activityHash)
    }
  }

  fun onActivityPaused(activityHash: Int) {
    synchronized(lock) {
      resumedActivityHashes.remove(activityHash)
    }
  }

  fun isAppForeground(): Boolean = synchronized(lock) { resumedActivityHashes.isNotEmpty() }

  fun handleIncomingIntent(context: Context, intent: Intent?) {
    if (intent == null) {
      return
    }
    if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
      return
    }

    captureNotificationRoute(intent)
    captureShareIntent(context.applicationContext, intent)
  }

  fun upsertGenerationTask(task: GenerationTaskInfo) {
    synchronized(lock) {
      activeTasks[task.taskId] = task
    }
  }

  fun removeGenerationTask(taskId: String): GenerationTaskInfo? {
    synchronized(lock) {
      return activeTasks.remove(taskId)
    }
  }

  fun clearAllGenerationTasks(): List<GenerationTaskInfo> {
    synchronized(lock) {
      val snapshot = activeTasks.values.toList()
      activeTasks.clear()
      return snapshot
    }
  }

  fun listActiveGenerationTasks(): List<GenerationTaskInfo> =
    synchronized(lock) { activeTasks.values.toList() }

  fun enqueueGenerationAction(action: GenerationControlAction) {
    synchronized(lock) {
      pendingActions.addLast(action)
    }
    emitEvent(PlatformEventEnvelope(kind = "generationAction", generationAction = action))
  }

  fun consumeGenerationActions(): List<GenerationControlAction> {
    synchronized(lock) {
      if (pendingActions.isEmpty()) {
        return emptyList()
      }
      val drained = pendingActions.toList()
      pendingActions.clear()
      return drained
    }
  }

  fun takeNotificationRoute(): NotificationRoute? {
    synchronized(lock) {
      val current = pendingNotificationRoute
      pendingNotificationRoute = null
      return current
    }
  }

  fun consumePendingShares(): List<SharedPayload> {
    val futuresSnapshot: List<Future<*>>
    synchronized(lock) {
      futuresSnapshot = inFlightShares.toList()
    }
    for (future in futuresSnapshot) {
      try {
        future.get(30, TimeUnit.SECONDS)
      } catch (_: Exception) {
      }
    }
    synchronized(lock) {
      inFlightShares.removeAll { it.isDone }
      if (pendingShares.isEmpty()) {
        return emptyList()
      }
      val drained = pendingShares.toList()
      pendingShares.clear()
      return drained
    }
  }

  fun updateInsets(snapshot: WindowInsetsSnapshot) {
    val changed: Boolean
    synchronized(lock) {
      changed = latestInsets != snapshot
      latestInsets = snapshot
    }
    if (changed) {
      emitEvent(PlatformEventEnvelope(kind = "windowInsets", windowInsets = snapshot))
    }
  }

  fun currentInsets(): WindowInsetsSnapshot = synchronized(lock) { latestInsets }

  private fun captureNotificationRoute(intent: Intent) {
    val sessionId = intent.getStringExtra(EXTRA_SESSION_ID)?.takeIf { it.isNotBlank() } ?: return
    val replyId = intent.getStringExtra(EXTRA_REPLY_ID).orEmpty()
    val taskId = intent.getStringExtra(EXTRA_TASK_ID)?.takeIf { it.isNotBlank() }
    val status = intent.getStringExtra(EXTRA_ROUTE_STATUS)?.takeIf { it.isNotBlank() } ?: "open"
    val routeId = intent.getStringExtra(EXTRA_ROUTE_ID)?.takeIf { it.isNotBlank() }
      ?: UUID.randomUUID().toString().also { intent.putExtra(EXTRA_ROUTE_ID, it) }

    val route: NotificationRoute
    synchronized(lock) {
      if (seenRouteIds.contains(routeId)) {
        return
      }
      rememberBounded(seenRouteIds, routeId)
      route = NotificationRoute(
        routeId = routeId,
        sessionId = sessionId,
        replyId = replyId,
        taskId = taskId,
        status = status,
        receivedAtMs = System.currentTimeMillis(),
      )
      pendingNotificationRoute = route
    }
    emitEvent(PlatformEventEnvelope(kind = "notificationRoute", notificationRoute = route))
  }

  private fun captureShareIntent(appContext: Context, intent: Intent) {
    val token = ShareIntake.extractIntentToken(intent) ?: return
    synchronized(lock) {
      if (seenShareTokens.contains(token)) {
        return
      }
      rememberBounded(seenShareTokens, token)
      val future = shareExecutor.submit {
        val payload = ShareIntake.parseAndCopyIntent(appContext, intent, token)
        if (payload != null) {
          synchronized(lock) {
            pendingShares.addLast(payload)
          }
          emitEvent(PlatformEventEnvelope(kind = "share", share = payload))
        }
      }
      inFlightShares.add(future)
    }
  }

  private fun emitEvent(envelope: PlatformEventEnvelope) {
    val channel = eventChannel ?: return
    try {
      channel.sendObject(envelope)
    } catch (_: Exception) {
    }
  }

  private fun rememberBounded(set: LinkedHashSet<String>, id: String) {
    set.add(id)
    while (set.size > MAX_SEEN_IDS) {
      val iterator = set.iterator()
      if (iterator.hasNext()) {
        iterator.next()
        iterator.remove()
      }
    }
  }
}
