package sh.elti.app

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
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps Elti's process in the foreground while sessions or tunnels are open,
 * so that Android does not end them when Elti leaves the screen. It holds no
 * connection itself: the connections live in Rust, in the same process, and
 * this service only tells the system the process is busy for the person, with
 * a notification that says with what. EltiPlugin starts it when the first
 * session or tunnel opens, updates it as they change, and stops it when the
 * last one closes.
 */
class SessionService : Service() {
  companion object {
    private const val TAG = "Elti"
    private const val CHANNEL = "connections"
    private const val NOTIFICATION = 1
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_TEXT = "text"
    private const val EXTRA_CHANNEL = "channel"
    private const val EXTRA_CHANNEL_TEXT = "channelText"

    @Volatile
    private var running = false

    /** Starts the service with these words, or puts them in its notification. */
    fun show(context: Context, title: String, text: String, channel: String, channelText: String) {
      ensureChannel(context, channel, channelText)
      if (running) {
        // Already in the foreground: only the words change. Starting it again
        // from the background is not allowed on Android 12 and later.
        context.getSystemService(NotificationManager::class.java)
          .notify(NOTIFICATION, notification(context, title, text))
        return
      }
      val intent = Intent(context, SessionService::class.java)
        .putExtra(EXTRA_TITLE, title)
        .putExtra(EXTRA_TEXT, text)
        .putExtra(EXTRA_CHANNEL, channel)
        .putExtra(EXTRA_CHANNEL_TEXT, channelText)
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (e: Exception) {
        // Android 12+ refuses a start from the background
        // (ForegroundServiceStartNotAllowedException): the connections then
        // last as long as the system lets the process live.
        Log.w(TAG, "the background service could not start", e)
      }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, SessionService::class.java))
    }

    private fun ensureChannel(context: Context, name: String, description: String) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      // Quiet: it is there to be seen, not heard. Made again, it takes the
      // name in the language now spoken and keeps what the person changed.
      val channel = NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_LOW)
      channel.description = description
      channel.setShowBadge(false)
      context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun notification(context: Context, title: String, text: String): Notification {
      val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
        ?.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val tap = open?.let {
        PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      }
      return NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_elti)
        .setContentTitle(title)
        .setContentText(text)
        .setContentIntent(tap)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .build()
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Elti"
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
    } else {
      0
    }
    ServiceCompat.startForeground(this, NOTIFICATION, notification(this, title, text), type)
    running = true
    // Not started again by the system: if the process is gone, so are the
    // connections, and an empty service would only mislead.
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    // Android 15 limits some kinds of service; special use is not one of
    // them, but should the system ask, the service goes as it must.
    stopSelf()
  }

  override fun onDestroy() {
    running = false
    super.onDestroy()
  }
}
