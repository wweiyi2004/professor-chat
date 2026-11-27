package app.professorchat.client

import app.tauri.annotation.InvokeArg
import java.security.MessageDigest
import java.util.Locale

internal object PlatformValidation {
  private val SERVICE_ID_REGEX = Regex("^[A-Za-z0-9._:-]{1,128}$")
  private val SEGMENT_REGEX = Regex("^[A-Za-z0-9._-]{1,64}$")
  private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")

  fun requireServiceId(raw: String): String {
    val trimmed = raw.trim()
    require(SERVICE_ID_REGEX.matches(trimmed)) {
      "Invalid serviceId: must match [A-Za-z0-9._:-]{1,128}"
    }
    return trimmed
  }

  fun requireSafeSegment(raw: String, fieldName: String): String {
    val trimmed = raw.trim()
    require(trimmed != "." && trimmed != ".." && SEGMENT_REGEX.matches(trimmed)) {
      "Invalid $fieldName: must be a safe path segment"
    }
    return trimmed
  }

  fun normalizeSha256(raw: String): String {
    val normalized = raw.trim().lowercase(Locale.ROOT)
    require(SHA256_REGEX.matches(normalized)) {
      "Invalid sha256: expected 64 hexadecimal characters"
    }
    return normalized
  }

  fun sanitizeFileName(raw: String?, fallback: String = "shared-file"): String {
    val base = (raw ?: "").substringAfterLast('/').substringAfterLast('\\').trim()
    if (base.isEmpty() || base == "." || base == "..") {
      return fallback
    }
    val cleaned = base
      .replace(Regex("[^A-Za-z0-9._\\-\\u4E00-\\u9FFF ]"), "_")
      .trim()
      .take(96)
    return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") fallback else cleaned
  }

  fun toHex(digest: MessageDigest): String {
    val bytes = digest.digest()
    val sb = StringBuilder(bytes.size * 2)
    for (b in bytes) {
      val v = b.toInt() and 0xff
      if (v < 0x10) {
        sb.append('0')
      }
      sb.append(Integer.toHexString(v))
    }
    return sb.toString()
  }
}

@InvokeArg
data class GenerationTaskInfo(
  val taskId: String,
  val sessionId: String,
  val replyId: String,
  val title: String,
  val preview: String,
  val status: String,
  val startedAtMs: Long,
  val updatedAtMs: Long,
)

@InvokeArg
data class GenerationControlAction(
  val action: String,
  val taskId: String,
  val sessionId: String,
  val replyId: String,
  val reason: String,
  val atMs: Long,
)

@InvokeArg
data class NotificationRoute(
  val routeId: String,
  val sessionId: String,
  val replyId: String,
  val taskId: String?,
  val status: String,
  val receivedAtMs: Long,
)

@InvokeArg
data class SharedFileItem(
  val id: String,
  val name: String,
  val mimeType: String,
  val sizeBytes: Long,
  val sha256: String,
  val localPath: String,
  val sourceUri: String,
)

@InvokeArg
data class SharedPayload(
  val id: String,
  val receivedAtMs: Long,
  val action: String,
  val mimeType: String?,
  val subject: String?,
  val text: String?,
  val urls: List<String>,
  val files: List<SharedFileItem>,
)

@InvokeArg
data class SharedFileData(
  val localPath: String,
  val sizeBytes: Long,
  val sha256: String,
  val base64: String,
)

@InvokeArg
data class WindowInsetsSnapshot(
  val top: Int = 0,
  val bottom: Int = 0,
  val left: Int = 0,
  val right: Int = 0,
  val imeBottom: Int = 0,
  val imeVisible: Boolean = false,
  val density: Float = 1f,
)

@InvokeArg
data class InstalledFont(
  val fontId: String,
  val version: String,
  val familyName: String,
  val fileName: String,
  val mimeType: String,
  val sha256: String,
  val sizeBytes: Long,
  val localPath: String,
  val installedAtMs: Long,
)

@InvokeArg
data class FontBinaryData(
  val fontId: String,
  val version: String,
  val mimeType: String,
  val sha256: String,
  val sizeBytes: Long,
  val base64: String,
)

@InvokeArg
data class NotificationPermissionStatus(
  val granted: Boolean,
  val canPrompt: Boolean,
  val sdkInt: Int,
)

@InvokeArg
data class PlatformEventEnvelope(
  val kind: String,
  val share: SharedPayload? = null,
  val notificationRoute: NotificationRoute? = null,
  val generationAction: GenerationControlAction? = null,
  val windowInsets: WindowInsetsSnapshot? = null,
)
