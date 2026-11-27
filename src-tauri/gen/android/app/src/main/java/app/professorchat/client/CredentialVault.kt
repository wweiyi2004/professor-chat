package app.professorchat.client

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Hardware/OS-backed AES-256-GCM vault using AndroidKeyStore.
 *
 * Ciphertext is stored in private SharedPreferences excluded from Android Auto Backup
 * and device transfers; plaintext secrets stay inside native/Rust callers only.
 */
internal object CredentialVault {
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val KEY_ALIAS = "app.professorchat.client.credentials.master"
  private const val PREFS_NAME = "professor_chat_credentials"
  private const val ENTRY_PREFIX = "cred:"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val IV_LENGTH = 12
  private const val GCM_TAG_BITS = 128

  private val lock = Any()

  fun has(context: Context, rawServiceId: String): Boolean {
    val serviceId = PlatformValidation.requireServiceId(rawServiceId)
    val prefs = prefs(context)
    synchronized(lock) {
      return !prefs.getString(entryKey(serviceId), null).isNullOrEmpty()
    }
  }

  fun set(context: Context, rawServiceId: String, secret: String) {
    val serviceId = PlatformValidation.requireServiceId(rawServiceId)
    require(secret.isNotEmpty()) { "Credential secret cannot be empty" }
    val prefs = prefs(context)
    synchronized(lock) {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
      val iv = cipher.iv
      require(iv.size == IV_LENGTH) { "Unexpected AES-GCM IV length: ${iv.size}" }
      val ciphertext = cipher.doFinal(secret.toByteArray(StandardCharsets.UTF_8))
      val packed = ByteArray(IV_LENGTH + ciphertext.size)
      System.arraycopy(iv, 0, packed, 0, IV_LENGTH)
      System.arraycopy(ciphertext, 0, packed, IV_LENGTH, ciphertext.size)
      val encoded = Base64.encodeToString(packed, Base64.NO_WRAP)
      check(prefs.edit().putString(entryKey(serviceId), encoded).commit()) {
        "Failed to persist encrypted credential"
      }
    }
  }

  fun get(context: Context, rawServiceId: String): String? {
    val serviceId = PlatformValidation.requireServiceId(rawServiceId)
    val prefs = prefs(context)
    synchronized(lock) {
      val encoded = prefs.getString(entryKey(serviceId), null) ?: return null
      val packed = Base64.decode(encoded, Base64.NO_WRAP)
      require(packed.size > IV_LENGTH) { "Corrupted encrypted credential payload" }
      val iv = packed.copyOfRange(0, IV_LENGTH)
      val ciphertext = packed.copyOfRange(IV_LENGTH, packed.size)
      val key = getOrCreateKey()
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
      val plain = cipher.doFinal(ciphertext)
      return String(plain, StandardCharsets.UTF_8)
    }
  }

  fun delete(context: Context, rawServiceId: String): Boolean {
    val serviceId = PlatformValidation.requireServiceId(rawServiceId)
    val prefs = prefs(context)
    synchronized(lock) {
      val key = entryKey(serviceId)
      if (!prefs.contains(key)) {
        return false
      }
      check(prefs.edit().remove(key).commit()) {
        "Failed to remove encrypted credential"
      }
      return true
    }
  }

  fun listIds(context: Context): List<String> {
    val prefs = prefs(context)
    synchronized(lock) {
      return prefs.all.keys
        .asSequence()
        .filter { it.startsWith(ENTRY_PREFIX) }
        .map { it.removePrefix(ENTRY_PREFIX) }
        .sorted()
        .toList()
    }
  }

  private fun entryKey(serviceId: String): String = "$ENTRY_PREFIX$serviceId"

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun getOrCreateKey(): SecretKey {
    val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
    if (existing != null) {
      return existing
    }
    val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    val spec = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    keyGenerator.init(spec)
    return keyGenerator.generateKey()
  }
}
