package sh.elti.app

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.pm.PackageManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.net.Uri
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class Bytes {
  lateinit var data: String
}

@InvokeArg
class DocumentUri {
  lateinit var uri: String
}

@InvokeArg
class Notice {
  lateinit var title: String
  lateinit var text: String
  lateinit var channel: String
  lateinit var channelText: String
}

@InvokeArg
class KeepAlive {
  var notice: Notice? = null
}

@InvokeArg
class Ask {
  lateinit var title: String
  lateinit var reason: String
}

@InvokeArg
class Watch {
  lateinit var channel: Channel
}

/**
 * Elti's own native half on Android, called from Rust
 * (src-tauri/src/mobile/android.rs), never from the page:
 *
 * - `seal` / `open`: the vault's master key, sealed with an AES-256-GCM key
 *   that the Android Keystore makes once and never hands out (in secure
 *   hardware where the phone has it). The sealed bytes are kept by Rust,
 *   beside the vault.
 * - `askPasscode`: the phone's PIN, pattern or password alone, without the
 *   fingerprint, for when the person turned unlocking with it off. (With it
 *   on, Rust asks through the biometric plugin.)
 * - `keepAlive`: starts, updates or stops [SessionService], the foreground
 *   service that keeps sessions and tunnels open while Elti is out of sight.
 * - `watchLifecycle`: tells Rust when the activity leaves the screen and when
 *   it comes back, for locking the vault and reconnecting.
 * - `toBackground`: the task to the back, for the system's Back from the
 *   first screen.
 */
@TauriPlugin
class EltiPlugin(private val activity: Activity) : Plugin(activity) {
  private var lifecycle: Channel? = null
  private var stopped = false
  private var askedForNotifications = false

  @Command
  fun documentName(invoke: Invoke) {
    val uri = Uri.parse(invoke.parseArgs(DocumentUri::class.java).uri)
    Thread {
      try {
        val name = activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
          if (cursor.moveToFirst()) cursor.getString(0) else null
        }
        if (name.isNullOrEmpty()) invoke.reject("The document provider did not return a name")
        else invoke.resolve(JSObject().apply { put("name", name) })
      } catch (error: Exception) {
        invoke.reject(error.message ?: "The document could not be opened")
      }
    }.start()
  }

  companion object {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "elti-vault-master-key"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TAG_BITS = 128
    /** The first byte of what `seal` gives: the format, should it change. */
    private const val FORMAT: Byte = 1
    private const val NOTIFICATIONS_REQUEST = 7301
  }

  // ---- the master key -------------------------------------------------------

  private fun sealingKey(): SecretKey {
    val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    val spec = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setRandomizedEncryptionRequired(true)
      .build()
    generator.init(spec)
    return generator.generateKey()
  }

  @Command
  fun seal(invoke: Invoke) {
    try {
      val plain = Base64.decode(invoke.parseArgs(Bytes::class.java).data, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, sealingKey())
      val body = cipher.doFinal(plain)
      plain.fill(0)
      val iv = cipher.iv
      val sealed = byteArrayOf(FORMAT, iv.size.toByte()) + iv + body
      invoke.resolve(JSObject().put("data", Base64.encodeToString(sealed, Base64.NO_WRAP)))
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.javaClass.simpleName)
    }
  }

  @Command
  fun open(invoke: Invoke) {
    try {
      val sealed = Base64.decode(invoke.parseArgs(Bytes::class.java).data, Base64.NO_WRAP)
      if (sealed.size < 2 || sealed[0] != FORMAT) {
        invoke.reject("the sealed master key is of an unknown format")
        return
      }
      val ivLength = sealed[1].toInt()
      val iv = sealed.copyOfRange(2, 2 + ivLength)
      val body = sealed.copyOfRange(2 + ivLength, sealed.size)
      val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
      val key = store.getKey(KEY_ALIAS, null) as? SecretKey
      if (key == null) {
        invoke.reject("the Android Keystore no longer has the key that sealed the vault's master key")
        return
      }
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
      val plain = cipher.doFinal(body)
      invoke.resolve(JSObject().put("data", Base64.encodeToString(plain, Base64.NO_WRAP)))
      plain.fill(0)
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.javaClass.simpleName)
    }
  }

  // ---- the screen lock alone ------------------------------------------------

  @Command
  fun askPasscode(invoke: Invoke) {
    val args = invoke.parseArgs(Ask::class.java)
    val keyguard = activity.getSystemService(KeyguardManager::class.java)
    if (keyguard == null || !keyguard.isDeviceSecure) {
      invoke.reject("this phone has no screen lock", "passcodeNotSet")
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      // The system's prompt, told to take the screen lock only.
      val prompt = BiometricPrompt.Builder(activity)
        .setTitle(args.title)
        .setSubtitle(args.reason)
        .setAllowedAuthenticators(BiometricManager.Authenticators.DEVICE_CREDENTIAL)
        .build()
      activity.runOnUiThread {
        prompt.authenticate(
          CancellationSignal(),
          activity.mainExecutor,
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              invoke.resolve()
            }

            override fun onAuthenticationError(code: Int, message: CharSequence) {
              invoke.reject(message.toString(), passcodeError(code))
            }
          }
        )
      }
    } else {
      // Android 8 to 10: the screen lock's own confirmation screen.
      @Suppress("DEPRECATION")
      val intent = keyguard.createConfirmDeviceCredentialIntent(args.title, args.reason)
      if (intent == null) {
        invoke.reject("this phone has no screen lock", "passcodeNotSet")
        return
      }
      startActivityForResult(invoke, intent, "passcodeAnswered")
    }
  }

  @ActivityCallback
  private fun passcodeAnswered(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode == Activity.RESULT_OK) {
      invoke.resolve()
    } else {
      invoke.reject("the screen lock was not confirmed", "userCancel")
    }
  }

  /** The prompt's errors in the words the biometric plugin uses, which Rust reads. */
  private fun passcodeError(code: Int): String = when (code) {
    BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED -> "userCancel"
    BiometricPrompt.BIOMETRIC_ERROR_CANCELED,
    BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT -> "systemCancel"
    BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL -> "passcodeNotSet"
    else -> "unknown"
  }

  // ---- connections in the background ---------------------------------------

  @Command
  fun keepAlive(invoke: Invoke) {
    val notice = invoke.parseArgs(KeepAlive::class.java).notice
    try {
      if (notice == null) {
        SessionService.stop(activity)
      } else {
        askForNotifications()
        SessionService.show(activity, notice.title, notice.text, notice.channel, notice.channelText)
      }
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.javaClass.simpleName)
    }
  }

  /**
   * The notification is how the service shows; from Android 13 it needs the
   * person's yes, asked once, when the first connection opens. Without it the
   * service still runs, and is listed in the system's running apps.
   */
  private fun askForNotifications() {
    if (askedForNotifications || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    askedForNotifications = true
    val permission = Manifest.permission.POST_NOTIFICATIONS
    if (ContextCompat.checkSelfPermission(activity, permission) != PackageManager.PERMISSION_GRANTED) {
      ActivityCompat.requestPermissions(activity, arrayOf(permission), NOTIFICATIONS_REQUEST)
    }
  }

  // ---- the screen -----------------------------------------------------------

  /**
   * Back from Elti's first screen (the page decides, src/lib/back.ts): the
   * task to the back, still running, as Android's own Back does there since
   * Android 12, instead of finishing the activity.
   */
  @Command
  fun toBackground(invoke: Invoke) {
    activity.runOnUiThread {
      activity.moveTaskToBack(true)
      invoke.resolve()
    }
  }

  @Command
  fun watchLifecycle(invoke: Invoke) {
    lifecycle = invoke.parseArgs(Watch::class.java).channel
    invoke.resolve()
  }

  override fun onStop(activity: AppCompatActivity) {
    // A dialog over Elti (the fingerprint prompt, a permission) pauses the
    // activity but does not stop it: only leaving the screen does.
    stopped = true
    lifecycle?.send(JSObject().put("state", "background"))
  }

  override fun onResume(activity: AppCompatActivity) {
    if (!stopped) return
    stopped = false
    lifecycle?.send(JSObject().put("state", "foreground"))
  }
}
