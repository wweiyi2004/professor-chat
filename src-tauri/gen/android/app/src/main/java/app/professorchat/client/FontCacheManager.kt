package app.professorchat.client

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

/**
 * Manages cached font packages under appData/files/fonts/<fontId>/<version>/.
 *
 * Downloads stream to staging files, verify file magic headers and SHA-256,
 * and promote atomically so failed or interrupted downloads leave existing fonts intact.
 */
internal object FontCacheManager {
  private const val FONTS_DIR = "fonts"
  private const val STAGING_DIR = ".staging"
  private const val MANIFEST_FILE = "manifest.json"
  private const val DEFAULT_MAX_BYTES = 50L * 1024L * 1024L
  private const val CONNECT_TIMEOUT_MS = 15_000
  private const val READ_TIMEOUT_MS = 30_000
  private const val MAX_REDIRECTS = 5
  private const val BUFFER_SIZE = 65_536

  private val installLock = Any()

  private data class FontFormatInfo(val ext: String, val mimeType: String)

  fun install(
    context: Context,
    rawFontId: String,
    rawVersion: String,
    rawFamilyName: String,
    rawUrl: String,
    rawExpectedSha256: String,
    maxBytes: Long?,
  ): InstalledFont {
    val fontId = PlatformValidation.requireSafeSegment(rawFontId, "fontId")
    val version = PlatformValidation.requireSafeSegment(rawVersion, "version")
    val familyName = rawFamilyName.trim().ifEmpty { fontId }
    val expectedSha256 = PlatformValidation.normalizeSha256(rawExpectedSha256)
    val byteLimit = (maxBytes ?: DEFAULT_MAX_BYTES).coerceIn(1024L, DEFAULT_MAX_BYTES)
    val parsedUrl = validateDownloadUrl(rawUrl)

    val root = fontsRoot(context)
    val stagingRoot = File(root, STAGING_DIR).apply { mkdirs() }
    val stagePart = File(stagingRoot, "${fontId}_${version}_${UUID.randomUUID()}.part")
    val stageDir = File(stagingRoot, "${fontId}_${version}_${UUID.randomUUID()}_pkg")

    try {
      val (sizeBytes, actualSha256) = downloadToFile(parsedUrl, stagePart, byteLimit)
      require(actualSha256 == expectedSha256) {
        "SHA-256 mismatch: expected $expectedSha256, got $actualSha256"
      }
      val format = detectFontFormat(stagePart)
      val fileName = "font.${format.ext}"
      check(stageDir.mkdirs()) { "Unable to allocate font staging directory" }
      val stagedFontFile = File(stageDir, fileName)
      if (!stagePart.renameTo(stagedFontFile)) {
        stagePart.copyTo(stagedFontFile, overwrite = true)
        stagePart.delete()
      }

      val nowMs = System.currentTimeMillis()
      val fontParent = File(root, fontId).apply { mkdirs() }
      val targetDir = File(fontParent, version)
      val finalFontFile = File(targetDir, fileName)

      synchronized(installLock) {
        val backupDir = File(stagingRoot, "${fontId}_${version}_${UUID.randomUUID()}_bak")
        var movedExisting = false
        try {
          if (targetDir.exists()) {
            check(targetDir.renameTo(backupDir)) { "Could not prepare existing font directory replacement" }
            movedExisting = true
          }
          val manifest = InstalledFont(
            fontId = fontId,
            version = version,
            familyName = familyName,
            fileName = fileName,
            mimeType = format.mimeType,
            sha256 = actualSha256,
            sizeBytes = sizeBytes,
            localPath = finalFontFile.canonicalPath,
            installedAtMs = nowMs,
          )
          writeManifest(File(stageDir, MANIFEST_FILE), manifest)
          if (!stageDir.renameTo(targetDir)) {
            stageDir.copyRecursively(targetDir, overwrite = true)
            stageDir.deleteRecursively()
          }
          if (movedExisting) {
            backupDir.deleteRecursively()
          }
          return manifest.copy(localPath = File(targetDir, fileName).canonicalPath)
        } catch (t: Throwable) {
          targetDir.deleteRecursively()
          if (movedExisting && backupDir.exists()) {
            backupDir.renameTo(targetDir)
          }
          throw t
        }
      }
    } finally {
      stagePart.delete()
      if (stageDir.exists()) {
        stageDir.deleteRecursively()
      }
    }
  }

  fun list(context: Context): List<InstalledFont> {
    val root = fontsRoot(context)
    val result = ArrayList<InstalledFont>()
    val fontDirs = root.listFiles() ?: return emptyList()
    for (fontDir in fontDirs) {
      if (!fontDir.isDirectory || fontDir.name == STAGING_DIR) {
        continue
      }
      val versionDirs = fontDir.listFiles() ?: continue
      for (versionDir in versionDirs) {
        if (!versionDir.isDirectory) {
          continue
        }
        readValidManifest(versionDir)?.let { result.add(it) }
      }
    }
    return result.sortedWith(compareBy({ it.fontId }, { it.version }))
  }

  fun readBase64(context: Context, rawFontId: String, rawVersion: String): FontBinaryData {
    val fontId = PlatformValidation.requireSafeSegment(rawFontId, "fontId")
    val version = PlatformValidation.requireSafeSegment(rawVersion, "version")
    val versionDir = File(File(fontsRoot(context), fontId), version)
    val manifest = readValidManifest(versionDir)
      ?: throw IllegalArgumentException("Font $fontId@$version is not installed")
    val fontFile = File(versionDir, manifest.fileName)
    val bytes = fontFile.readBytes()
    return FontBinaryData(
      fontId = manifest.fontId,
      version = manifest.version,
      mimeType = manifest.mimeType,
      sha256 = manifest.sha256,
      sizeBytes = bytes.size.toLong(),
      base64 = Base64.encodeToString(bytes, Base64.NO_WRAP),
    )
  }

  fun remove(context: Context, rawFontId: String, rawVersion: String?): Boolean {
    val fontId = PlatformValidation.requireSafeSegment(rawFontId, "fontId")
    val fontDir = File(fontsRoot(context), fontId)
    synchronized(installLock) {
      if (!fontDir.exists()) {
        return false
      }
      if (rawVersion.isNullOrBlank()) {
        return fontDir.deleteRecursively()
      }
      val version = PlatformValidation.requireSafeSegment(rawVersion, "version")
      val versionDir = File(fontDir, version)
      if (!versionDir.exists()) {
        return false
      }
      val deleted = versionDir.deleteRecursively()
      val remaining = fontDir.listFiles()?.any { it.isDirectory } ?: false
      if (!remaining) {
        fontDir.deleteRecursively()
      }
      return deleted
    }
  }

  private fun fontsRoot(context: Context): File =
    File(context.applicationContext.filesDir, FONTS_DIR).apply { mkdirs() }

  private fun validateDownloadUrl(rawUrl: String): URL {
    val url = URL(rawUrl.trim())
    val scheme = url.protocol.lowercase(Locale.ROOT)
    val host = url.host.lowercase(Locale.ROOT)
    val isLoopback = host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "[::1]" || host == "10.0.2.2"
    require(scheme == "https" || (scheme == "http" && isLoopback)) {
      "Font URL must use HTTPS (or local loopback HTTP for testing)"
    }
    return url
  }

  private fun downloadToFile(startUrl: URL, output: File, maxBytes: Long): Pair<Long, String> {
    var currentUrl = startUrl
    var redirects = 0
    while (true) {
      val conn = (currentUrl.openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        connectTimeout = CONNECT_TIMEOUT_MS
        readTimeout = READ_TIMEOUT_MS
        requestMethod = "GET"
      }
      try {
        val status = conn.responseCode
        if (status in listOf(301, 302, 303, 307, 308)) {
          val location = conn.getHeaderField("Location")
            ?: throw IllegalStateException("Redirect missing Location header")
          redirects += 1
          require(redirects <= MAX_REDIRECTS) { "Too many font download redirects" }
          currentUrl = validateDownloadUrl(URL(currentUrl, location).toString())
          continue
        }
        require(status in 200..299) { "Font download failed with HTTP $status" }

        val contentLen = conn.contentLengthLong
        require(contentLen <= maxBytes) {
          "Font download size $contentLen exceeds maxBytes $maxBytes"
        }

        val digest = MessageDigest.getInstance("SHA-256")
        var total = 0L
        conn.inputStream.use { input ->
          FileOutputStream(output).use { fos ->
            val buf = ByteArray(BUFFER_SIZE)
            while (true) {
              val n = input.read(buf)
              if (n < 0) {
                break
              }
              total += n
              require(total <= maxBytes) {
                "Font download exceeded maxBytes $maxBytes"
              }
              digest.update(buf, 0, n)
              fos.write(buf, 0, n)
            }
            fos.fd.sync()
          }
        }
        require(total > 4L) { "Downloaded font file is empty or truncated" }
        return total to PlatformValidation.toHex(digest)
      } finally {
        conn.disconnect()
      }
    }
  }

  private fun detectFontFormat(file: File): FontFormatInfo {
    val header = ByteArray(4)
    FileInputStream(file).use { fis ->
      val read = fis.read(header)
      require(read == 4) { "Unable to read font header bytes" }
    }
    val b0 = header[0].toInt() and 0xff
    val b1 = header[1].toInt() and 0xff
    val b2 = header[2].toInt() and 0xff
    val b3 = header[3].toInt() and 0xff
    val tag = String(header, StandardCharsets.US_ASCII)

    return when {
      b0 == 0x00 && b1 == 0x01 && b2 == 0x00 && b3 == 0x00 -> FontFormatInfo("ttf", "font/ttf")
      tag == "true" -> FontFormatInfo("ttf", "font/ttf")
      tag == "OTTO" -> FontFormatInfo("otf", "font/otf")
      tag == "ttcf" -> FontFormatInfo("ttc", "font/collection")
      tag == "wOFF" -> FontFormatInfo("woff", "font/woff")
      tag == "wOF2" -> FontFormatInfo("woff2", "font/woff2")
      else -> throw IllegalArgumentException("Unrecognized font file header signature")
    }
  }

  private fun writeManifest(file: File, info: InstalledFont) {
    val json = JSONObject().apply {
      put("fontId", info.fontId)
      put("version", info.version)
      put("familyName", info.familyName)
      put("fileName", info.fileName)
      put("mimeType", info.mimeType)
      put("sha256", info.sha256)
      put("sizeBytes", info.sizeBytes)
      put("localPath", info.localPath)
      put("installedAtMs", info.installedAtMs)
    }
    file.writeText(json.toString(), StandardCharsets.UTF_8)
  }

  private fun readValidManifest(versionDir: File): InstalledFont? {
    val manifestFile = File(versionDir, MANIFEST_FILE)
    if (!manifestFile.exists()) {
      return null
    }
    return try {
      val json = JSONObject(manifestFile.readText(StandardCharsets.UTF_8))
      val fileName = PlatformValidation.requireSafeSegment(json.getString("fileName"), "fileName")
      val fontFile = File(versionDir, fileName)
      if (!fontFile.exists() || !fontFile.isFile) {
        return null
      }
      InstalledFont(
        fontId = PlatformValidation.requireSafeSegment(json.getString("fontId"), "fontId"),
        version = PlatformValidation.requireSafeSegment(json.getString("version"), "version"),
        familyName = json.optString("familyName", json.getString("fontId")),
        fileName = fileName,
        mimeType = json.getString("mimeType"),
        sha256 = PlatformValidation.normalizeSha256(json.getString("sha256")),
        sizeBytes = json.getLong("sizeBytes"),
        localPath = fontFile.canonicalPath,
        installedAtMs = json.optLong("installedAtMs", fontFile.lastModified()),
      )
    } catch (_: Exception) {
      null
    }
  }
}
