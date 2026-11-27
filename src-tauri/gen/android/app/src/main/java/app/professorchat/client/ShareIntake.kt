package app.professorchat.client

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.core.content.IntentCompat
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

internal object ShareIntake {
  private const val SHARE_DIR_NAME = "shared_imports"
  private const val EXTRA_CAPTURED_TOKEN = "app.professorchat.client.extra.SHARE_CAPTURED_TOKEN"
  private const val MAX_FILE_BYTES = 128L * 1024L * 1024L
  private const val MAX_READ_BASE64_BYTES = 24 * 1024 * 1024
  private const val MAX_FILES_PER_SHARE = 20
  private const val BUFFER_SIZE = 65_536

  private val URL_REGEX = Regex("""https?://[^\s<>"'\]\u3002\uff0c]+""", RegexOption.IGNORE_CASE)

  fun extractIntentToken(intent: Intent?): String? {
    if (intent == null) {
      return null
    }
    if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
      return null
    }
    val action = intent.action ?: return null
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) {
      return null
    }
    val existing = intent.getStringExtra(EXTRA_CAPTURED_TOKEN)
    if (!existing.isNullOrEmpty()) {
      return existing
    }
    val token = UUID.randomUUID().toString()
    intent.putExtra(EXTRA_CAPTURED_TOKEN, token)
    return token
  }

  fun parseAndCopyIntent(context: Context, intent: Intent, shareId: String): SharedPayload? {
    val action = intent.action ?: return null
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) {
      return null
    }

    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.takeIf { it.isNotBlank() }
    val rawText = collectText(intent)
    val urls = extractUrls(rawText)
    val uris = collectStreamUris(intent)
    val files = copySharedUris(context.applicationContext, shareId, uris)

    if (subject == null && rawText == null && urls.isEmpty() && files.isEmpty()) {
      return null
    }

    return SharedPayload(
      id = shareId,
      receivedAtMs = System.currentTimeMillis(),
      action = action,
      mimeType = intent.type,
      subject = subject,
      text = rawText,
      urls = urls,
      files = files,
    )
  }

  fun readSharedFileBase64(context: Context, localPath: String, maxBytes: Int?): SharedFileData {
    val file = resolveSafeSharedFile(context, localPath)
    require(file.exists() && file.isFile) { "Shared file no longer exists" }
    val limit = (maxBytes ?: MAX_READ_BASE64_BYTES).coerceIn(1, MAX_READ_BASE64_BYTES)
    val length = file.length()
    require(length <= limit) {
      "Shared file size $length exceeds read limit $limit"
    }
    val bytes = file.readBytes()
    val digest = MessageDigest.getInstance("SHA-256")
    digest.update(bytes)
    return SharedFileData(
      localPath = file.canonicalPath,
      sizeBytes = bytes.size.toLong(),
      sha256 = PlatformValidation.toHex(digest),
      base64 = Base64.encodeToString(bytes, Base64.NO_WRAP),
    )
  }

  fun deleteSharedFile(context: Context, localPath: String): Boolean {
    val file = resolveSafeSharedFile(context, localPath)
    if (!file.exists()) {
      return false
    }
    return file.delete()
  }

  private fun resolveSafeSharedFile(context: Context, localPath: String): File {
    val root = shareRoot(context).canonicalFile
    val candidate = File(localPath).canonicalFile
    require(candidate.toPath().startsWith(root.toPath()) && candidate != root) {
      "Access denied outside shared_imports directory"
    }
    return candidate
  }

  private fun shareRoot(context: Context): File =
    File(context.applicationContext.filesDir, SHARE_DIR_NAME).apply { mkdirs() }

  private fun collectText(intent: Intent): String? {
    val explicit = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
    if (!explicit.isNullOrBlank()) {
      return explicit
    }
    val htmlText = intent.getStringExtra(Intent.EXTRA_HTML_TEXT)
    if (!htmlText.isNullOrBlank()) {
      return htmlText
    }
    val clip: ClipData = intent.clipData ?: return null
    val pieces = ArrayList<String>()
    for (i in 0 until clip.itemCount) {
      val txt = clip.getItemAt(i)?.text?.toString()
      if (!txt.isNullOrBlank()) {
        pieces.add(txt)
      }
    }
    return if (pieces.isEmpty()) null else pieces.joinToString("\n")
  }

  private fun extractUrls(text: String?): List<String> {
    if (text.isNullOrBlank()) {
      return emptyList()
    }
    val seen = LinkedHashSet<String>()
    for (match in URL_REGEX.findAll(text)) {
      val trimmed = match.value.trimEnd('.', ',', ';', ':', ')', ']', '!', '?')
      if (trimmed.isNotEmpty()) {
        seen.add(trimmed)
      }
    }
    return seen.toList()
  }

  private fun collectStreamUris(intent: Intent): List<Uri> {
    val seen = LinkedHashMap<String, Uri>()
    if (intent.action == Intent.ACTION_SEND) {
      IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let { uri ->
        seen[uri.toString()] = uri
      }
    } else if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
      IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.forEach { uri ->
        seen[uri.toString()] = uri
      }
    }
    val clip: ClipData? = intent.clipData
    if (clip != null) {
      for (i in 0 until clip.itemCount) {
        clip.getItemAt(i)?.uri?.let { uri ->
          seen.putIfAbsent(uri.toString(), uri)
        }
      }
    }
    return seen.values.take(MAX_FILES_PER_SHARE)
  }

  private fun copySharedUris(
    context: Context,
    shareId: String,
    uris: List<Uri>,
  ): List<SharedFileItem> {
    if (uris.isEmpty()) {
      return emptyList()
    }
    val resolver = context.contentResolver
    val root = shareRoot(context)
    val copied = ArrayList<SharedFileItem>()

    uris.forEachIndexed { index, uri ->
      if (uri.scheme != "content") {
        return@forEachIndexed
      }
      val mimeType = resolver.getType(uri) ?: "application/octet-stream"
      val displayName = queryDisplayName(context, uri, mimeType, index)
      val fileName = "${shareId}_${index}_${displayName}"
      val target = File(root, fileName)
      val digest = MessageDigest.getInstance("SHA-256")
      var totalBytes = 0L

      val ok = try {
        resolver.openInputStream(uri)?.use { input ->
          FileOutputStream(target).use { output ->
            val buf = ByteArray(BUFFER_SIZE)
            while (true) {
              val read = input.read(buf)
              if (read < 0) {
                break
              }
              totalBytes += read
              if (totalBytes > MAX_FILE_BYTES) {
                throw IllegalStateException("Shared file exceeds 128 MiB limit")
              }
              digest.update(buf, 0, read)
              output.write(buf, 0, read)
            }
            output.fd.sync()
          }
          true
        } ?: false
      } catch (_: Exception) {
        target.delete()
        false
      }

      if (ok && totalBytes > 0L) {
        copied.add(
          SharedFileItem(
            id = "${shareId}_$index",
            name = displayName,
            mimeType = mimeType,
            sizeBytes = totalBytes,
            sha256 = PlatformValidation.toHex(digest),
            localPath = target.canonicalPath,
            sourceUri = uri.toString(),
          ),
        )
      } else {
        target.delete()
      }
    }

    return copied
  }

  private fun queryDisplayName(context: Context, uri: Uri, mimeType: String, index: Int): String {
    var queried: String? = null
    try {
      context.contentResolver.query(
        uri,
        arrayOf(OpenableColumns.DISPLAY_NAME),
        null,
        null,
        null,
      )?.use { cursor ->
        if (cursor.moveToFirst()) {
          val col = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (col >= 0) {
            queried = cursor.getString(col)
          }
        }
      }
    } catch (_: Exception) {
    }

    val raw = queried ?: uri.lastPathSegment
    val base = PlatformValidation.sanitizeFileName(raw, "shared_${index + 1}")
    if (base.contains('.')) {
      return base
    }
    val ext = MimeTypeMap.getSingleton()
      .getExtensionFromMimeType(mimeType.lowercase(Locale.ROOT))
      ?.takeIf { it.isNotBlank() }
    return if (ext != null) "$base.$ext" else base
  }
}
