package app.professorchat.client

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.os.Build
import android.provider.DocumentsContract
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

@InvokeArg
class SetEventChannelArgs {
  var channel: Channel? = null
}

@InvokeArg
class ServiceIdArgs {
  var serviceId: String = ""
}

@InvokeArg
class SetCredentialArgs {
  var serviceId: String = ""
  var secret: String = ""
}

@InvokeArg
class GenerationStartArgs {
  var taskId: String = ""
  var sessionId: String = ""
  var replyId: String = ""
  var title: String = ""
  var preview: String = ""
}

@InvokeArg
class GenerationUpdateArgs {
  var taskId: String = ""
  var title: String? = null
  var preview: String? = null
  var status: String? = null
}

@InvokeArg
class GenerationFinishArgs {
  var taskId: String = ""
  var status: String = "completed"
  var title: String? = null
  var preview: String? = null
  var notifyOnFinish: Boolean? = null
}

@InvokeArg
class ShareReadFileArgs {
  var localPath: String = ""
  var maxBytes: Int? = null
}

@InvokeArg
class ShareDeleteFileArgs {
  var localPath: String = ""
}

@InvokeArg
class FontInstallArgs {
  var fontId: String = ""
  var version: String = ""
  var familyName: String = ""
  var url: String = ""
  var expectedSha256: String = ""
  var maxBytes: Long? = null
}

@InvokeArg
class FontRefArgs {
  var fontId: String = ""
  var version: String = ""
}

@InvokeArg
class FontRemoveArgs {
  var fontId: String = ""
  var version: String? = null
}

@InvokeArg
class SaveDocumentArgs {
  var ticket: String = ""
  var filename: String = ""
  var mimeType: String = ""
}

@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "postNotifications"),
  ],
)
class AndroidPlatformPlugin(private val activity: Activity) : Plugin(activity) {
  companion object {
    private const val ALIAS_POST_NOTIFICATIONS = "postNotifications"
  }

  private val ioExecutor = Executors.newCachedThreadPool()
  private val savePickerOpen = AtomicBoolean(false)

  override fun load(webView: WebView) {
    super.load(webView)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    AndroidPlatformState.handleIncomingIntent(activity.applicationContext, intent)
  }

  override fun onResume(activity: AppCompatActivity) {
    super.onResume(activity)
    AndroidPlatformState.onActivityResumed(System.identityHashCode(activity))
  }

  override fun onPause(activity: AppCompatActivity) {
    AndroidPlatformState.onActivityPaused(System.identityHashCode(activity))
    super.onPause(activity)
  }

  @Command
  fun setEventChannel(invoke: Invoke) {
    val args = invoke.parseArgs(SetEventChannelArgs::class.java)
    AndroidPlatformState.eventChannel = args.channel
    invoke.resolve()
  }

  @Command
  fun credentialHas(invoke: Invoke) {
    runSafely(invoke) {
      val args = invoke.parseArgs(ServiceIdArgs::class.java)
      val exists = CredentialVault.has(activity.applicationContext, args.serviceId)
      JSObject().apply { put("value", exists) }
    }
  }

  @Command
  fun credentialSet(invoke: Invoke) {
    runSafely(invoke) {
      val args = invoke.parseArgs(SetCredentialArgs::class.java)
      CredentialVault.set(activity.applicationContext, args.serviceId, args.secret)
      JSObject().apply { put("ok", true) }
    }
  }

  @Command
  fun credentialGet(invoke: Invoke) {
    runSafely(invoke) {
      val args = invoke.parseArgs(ServiceIdArgs::class.java)
      val secret = CredentialVault.get(activity.applicationContext, args.serviceId)
      JSObject().apply { put("value", secret) }
    }
  }

  @Command
  fun credentialDelete(invoke: Invoke) {
    runSafely(invoke) {
      val args = invoke.parseArgs(ServiceIdArgs::class.java)
      val deleted = CredentialVault.delete(activity.applicationContext, args.serviceId)
      JSObject().apply { put("value", deleted) }
    }
  }

  @Command
  fun credentialListIds(invoke: Invoke) {
    runSafelyObject(invoke) {
      CredentialVault.listIds(activity.applicationContext)
    }
  }

  @Command
  fun generationStart(invoke: Invoke) {
    runSafelyObject(invoke) {
      val args = invoke.parseArgs(GenerationStartArgs::class.java)
      require(args.taskId.isNotBlank() && args.sessionId.isNotBlank()) {
        "taskId and sessionId are required"
      }
      val now = System.currentTimeMillis()
      val task = GenerationTaskInfo(
        taskId = args.taskId.trim(),
        sessionId = args.sessionId.trim(),
        replyId = args.replyId.trim(),
        title = args.title.trim(),
        preview = args.preview.trim(),
        status = "generating",
        startedAtMs = now,
        updatedAtMs = now,
      )
      GenerationForegroundService.cancelCompletionNotification(
        activity.applicationContext,
        task.sessionId,
        task.replyId,
      )
      AndroidPlatformState.upsertGenerationTask(task)
      GenerationForegroundService.syncForegroundState(activity.applicationContext)
      task
    }
  }

  @Command
  fun generationUpdate(invoke: Invoke) {
    runSafelyObject(invoke) {
      val args = invoke.parseArgs(GenerationUpdateArgs::class.java)
      val existing = AndroidPlatformState.listActiveGenerationTasks()
        .firstOrNull { it.taskId == args.taskId.trim() }
        ?: throw IllegalArgumentException("Unknown active generation task: ${args.taskId}")
      val updated = existing.copy(
        title = args.title?.trim() ?: existing.title,
        preview = args.preview?.trim() ?: existing.preview,
        status = args.status?.trim()?.takeIf { it.isNotEmpty() } ?: existing.status,
        updatedAtMs = System.currentTimeMillis(),
      )
      AndroidPlatformState.upsertGenerationTask(updated)
      GenerationForegroundService.syncForegroundState(activity.applicationContext)
      updated
    }
  }

  @Command
  fun generationFinish(invoke: Invoke) {
    runSafelyObject(invoke) {
      val args = invoke.parseArgs(GenerationFinishArgs::class.java)
      val removed = AndroidPlatformState.removeGenerationTask(args.taskId.trim())
      val status = args.status.trim().ifEmpty { "completed" }
      val finalTask = removed?.copy(
        title = args.title?.trim() ?: removed.title,
        preview = args.preview?.trim() ?: removed.preview,
        status = status,
        updatedAtMs = System.currentTimeMillis(),
      )
      GenerationForegroundService.syncForegroundState(activity.applicationContext)
      if (finalTask != null && status != "cancelled") {
        GenerationForegroundService.postTerminalNotificationIfNeeded(
          context = activity.applicationContext,
          task = finalTask,
          status = status,
          notifyEvenIfForeground = args.notifyOnFinish == true,
        )
      }
      finalTask
    }
  }

  @Command
  fun generationListActive(invoke: Invoke) {
    runSafelyObject(invoke) {
      AndroidPlatformState.listActiveGenerationTasks()
    }
  }

  @Command
  fun generationConsumeActions(invoke: Invoke) {
    runSafelyObject(invoke) {
      AndroidPlatformState.consumeGenerationActions()
    }
  }

  @Command
  fun notificationRouteTake(invoke: Invoke) {
    runSafelyObject(invoke) {
      AndroidPlatformState.takeNotificationRoute()
    }
  }

  @Command
  fun notificationCheckPermission(invoke: Invoke) {
    runSafelyObject(invoke) {
      currentNotificationPermissionStatus()
    }
  }

  @Command
  fun notificationRequestPermission(invoke: Invoke) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      invoke.resolveObject(currentNotificationPermissionStatus())
      return
    }
    if (getPermissionState(ALIAS_POST_NOTIFICATIONS) == PermissionState.GRANTED) {
      invoke.resolveObject(currentNotificationPermissionStatus())
      return
    }
    requestPermissionForAlias(ALIAS_POST_NOTIFICATIONS, invoke, "onNotificationPermissionResult")
  }

  @PermissionCallback
  fun onNotificationPermissionResult(invoke: Invoke) {
    invoke.resolveObject(currentNotificationPermissionStatus())
  }

  @Command
  fun shareConsumePending(invoke: Invoke) {
    runAsyncObject(invoke) {
      AndroidPlatformState.consumePendingShares()
    }
  }

  @Command
  fun shareReadFileBase64(invoke: Invoke) {
    runAsyncObject(invoke) {
      val args = invoke.parseArgs(ShareReadFileArgs::class.java)
      ShareIntake.readSharedFileBase64(activity.applicationContext, args.localPath, args.maxBytes)
    }
  }

  @Command
  fun shareDeleteFile(invoke: Invoke) {
    runSafely(invoke) {
      val args = invoke.parseArgs(ShareDeleteFileArgs::class.java)
      val deleted = ShareIntake.deleteSharedFile(activity.applicationContext, args.localPath)
      JSObject().apply { put("value", deleted) }
    }
  }

  @Command
  fun insetsGet(invoke: Invoke) {
    runSafelyObject(invoke) {
      AndroidPlatformState.currentInsets()
    }
  }

  @Command
  fun fontInstall(invoke: Invoke) {
    runAsyncObject(invoke) {
      val args = invoke.parseArgs(FontInstallArgs::class.java)
      FontCacheManager.install(
        context = activity.applicationContext,
        rawFontId = args.fontId,
        rawVersion = args.version,
        rawFamilyName = args.familyName,
        rawUrl = args.url,
        rawExpectedSha256 = args.expectedSha256,
        maxBytes = args.maxBytes,
      )
    }
  }

  @Command
  fun fontList(invoke: Invoke) {
    runAsyncObject(invoke) {
      FontCacheManager.list(activity.applicationContext)
    }
  }

  @Command
  fun fontRemove(invoke: Invoke) {
    runSafely(invoke) {
      val args = invoke.parseArgs(FontRemoveArgs::class.java)
      val removed = FontCacheManager.remove(activity.applicationContext, args.fontId, args.version)
      JSObject().apply { put("value", removed) }
    }
  }

  @Command
  fun fontReadBase64(invoke: Invoke) {
    runAsyncObject(invoke) {
      val args = invoke.parseArgs(FontRefArgs::class.java)
      FontCacheManager.readBase64(activity.applicationContext, args.fontId, args.version)
    }
  }

  @Command
  fun saveStagedDocument(invoke: Invoke) {
    if (!savePickerOpen.compareAndSet(false, true)) {
      invoke.reject("A save location is already being selected")
      return
    }
    try {
      val args = invoke.parseArgs(SaveDocumentArgs::class.java)
      require(stagedDocument(args.ticket).isFile) { "The staged document is unavailable" }
      val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        type = args.mimeType.takeIf { it.matches(Regex("[\\w.+-]+/[\\w.+-]+")) }
          ?: "application/octet-stream"
        putExtra(Intent.EXTRA_TITLE, args.filename)
      }
      startActivityForResult(invoke, intent, "documentLocationChosen")
    } catch (error: Exception) {
      savePickerOpen.set(false)
      invoke.reject(error.message ?: "Could not choose a document location")
    }
  }

  @ActivityCallback
  private fun documentLocationChosen(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode != Activity.RESULT_OK) {
      savePickerOpen.set(false)
      invoke.resolve(JSObject().apply { put("saved", false) })
      return
    }
    ioExecutor.execute {
      val uri = result.data?.data
      val resolver = activity.contentResolver
      try {
        require(uri?.scheme == "content") { "The selected document location is unavailable" }
        val args = invoke.parseArgs(SaveDocumentArgs::class.java)
        val output = resolver.openOutputStream(uri!!, "wt")
          ?: throw IllegalStateException("Could not write to the selected document")
        output.use { target ->
          stagedDocument(args.ticket).inputStream().use { source ->
            source.copyTo(target)
          }
        }
        savePickerOpen.set(false)
        invoke.resolve(JSObject().apply { put("saved", true) })
      } catch (error: Exception) {
        if (uri != null && DocumentsContract.isDocumentUri(activity, uri)) {
          runCatching { DocumentsContract.deleteDocument(resolver, uri) }
        }
        savePickerOpen.set(false)
        invoke.reject(error.message ?: "Could not save the selected document")
      }
    }
  }

  private fun stagedDocument(ticket: String): File {
    require(ticket.matches(Regex("save-[0-9a-f]+-[0-9a-f]+"))) { "Invalid document ticket" }
    return File(File(activity.cacheDir, "document-exports"), ticket)
  }

  private fun currentNotificationPermissionStatus(): NotificationPermissionStatus {
    val sdkInt = Build.VERSION.SDK_INT
    if (sdkInt < Build.VERSION_CODES.TIRAMISU) {
      return NotificationPermissionStatus(granted = true, canPrompt = false, sdkInt = sdkInt)
    }
    val state = getPermissionState(ALIAS_POST_NOTIFICATIONS)
    val granted = state == PermissionState.GRANTED
    return NotificationPermissionStatus(
      granted = granted,
      canPrompt = !granted,
      sdkInt = sdkInt,
    )
  }

  private inline fun runSafely(invoke: Invoke, block: () -> JSObject) {
    try {
      invoke.resolve(block())
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.toString())
    }
  }

  private inline fun runSafelyObject(invoke: Invoke, block: () -> Any?) {
    try {
      val result = block()
      if (result == null) {
        invoke.resolve()
      } else {
        invoke.resolveObject(result)
      }
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.toString())
    }
  }

  private fun runAsyncObject(invoke: Invoke, block: () -> Any?) {
    ioExecutor.execute {
      try {
        val result = block()
        if (result == null) {
          invoke.resolve()
        } else {
          invoke.resolveObject(result)
        }
      } catch (e: Exception) {
        invoke.reject(e.message ?: e.toString())
      }
    }
  }
}
