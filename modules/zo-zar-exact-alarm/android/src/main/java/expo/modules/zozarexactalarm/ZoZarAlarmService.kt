package expo.modules.zozarexactalarm

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat

class ZoZarAlarmService : Service() {
  private var player: MediaPlayer? = null
  private var playingId: String? = null

  companion object {
    private const val NOTIFICATION_ID = 7107
    private const val FALLBACK_SOUND = "bright_rise"
    private val VIBRATION = longArrayOf(0, 500, 250, 500, 250, 800)

    /** Whether a ring is being played by this process. False after a crash or restart,
     * which is how an interrupted ring is recognised. */
    @Volatile var running = false
      private set

    fun start(context: Context, alarmId: String) {
      running = true
      val intent = Intent(context, ZoZarAlarmService::class.java).putExtra(AlarmScheduler.EXTRA_ALARM_ID, alarmId)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
      } catch (error: RuntimeException) {
        running = false
        throw error
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Android restarts a killed service with no intent, so fall back to whatever is ringing.
    val ring = intent?.getStringExtra(AlarmScheduler.EXTRA_ALARM_ID)?.let { AlarmStore.ringing(this, it) }
      ?: AlarmStore.ringing(this).lastOrNull()
    val channelId = "zo-zar-native-alarm-v1-${ring?.optString("soundKey", "default") ?: "default"}".replace("_", "-")
    createChannel(channelId)
    val builder = NotificationCompat.Builder(this, channelId)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(ring?.optString("title", "ZO-ZAR wake alarm") ?: "ZO-ZAR wake alarm")
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
    if (ring == null) {
      // Switched off in the instant it fired. A service started this way must still show a
      // notification once, or Android kills the app.
      runCatching { startForeground(NOTIFICATION_ID, builder.build()) }
      stopSelf()
      return START_NOT_STICKY
    }
    running = true
    builder
      .setContentText("Wake up and complete your challenge.")
      .setOngoing(true)
      .setAutoCancel(false)
      .setFullScreenIntent(AlarmScheduler.activityIntent(this, ring), true)
      .setContentIntent(AlarmScheduler.activityIntent(this, ring))
    runCatching { startForeground(NOTIFICATION_ID, builder.build()) }
    val id = ring.getString("alarmId")
    if (playingId != id) {
      playingId = id
      startSound(ring.optString("soundKey", "default"))
    }
    return START_STICKY
  }

  override fun onDestroy() {
    running = false
    playingId = null
    stopSound()
    super.onDestroy()
  }

  private fun createChannel(id: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val channel = NotificationChannel(id, "ZO-ZAR wake alarm", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "Full-screen alarms created by you in ZO-ZAR"
      setSound(null, null)
      enableVibration(true)
      vibrationPattern = VIBRATION
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
      setBypassDnd(true)
    }
    manager.createNotificationChannel(channel)
  }

  private fun startSound(soundKey: String) {
    stopSound()
    val audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    // Android can refuse a volume change in Do Not Disturb. The alarm must sound regardless.
    runCatching {
      if (audioManager.getStreamVolume(AudioManager.STREAM_ALARM) == 0) audioManager.setStreamVolume(AudioManager.STREAM_ALARM, (audioManager.getStreamMaxVolume(AudioManager.STREAM_ALARM) * 0.8).toInt(), 0)
    }
    val bundled = when (soundKey) { "bright-rise", "zo-zar" -> "bright_rise"; "steady-pulse" -> "steady_pulse"; "summit-siren" -> "summit_siren"; else -> null }
    val chosen = if (bundled != null) bundledSound(bundled) else RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
    if (!play(chosen)) playFallback()
  }

  /** The phone's own alarm tone can be set to None, deleted, or unreadable before the first
   * unlock. The bundled tone always exists; if even that fails, vibrate without stopping. */
  private fun playFallback() {
    if (!play(bundledSound(FALLBACK_SOUND))) vibrate()
  }

  private fun bundledSound(name: String): Uri? {
    val resourceId = resources.getIdentifier(name, "raw", packageName)
    return if (resourceId != 0) Uri.parse("android.resource://$packageName/$resourceId") else null
  }

  private fun play(uri: Uri?): Boolean {
    if (uri == null) return false
    val next = MediaPlayer()
    return try {
      next.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
      next.setDataSource(this, uri)
      next.isLooping = true
      next.setOnErrorListener { _, _, _ ->
        // Failed part-way through. Falling silent is the one thing it must not do.
        stopSound()
        if (uri != bundledSound(FALLBACK_SOUND)) playFallback() else vibrate()
        true
      }
      next.prepare()
      next.start()
      player = next
      true
    } catch (error: Exception) {
      next.release()
      false
    }
  }

  private fun stopSound() {
    player?.let { current -> runCatching { current.stop() }; current.release() }
    player = null
    vibrator()?.cancel()
  }

  @Suppress("DEPRECATION")
  private fun vibrator() = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator

  @Suppress("DEPRECATION")
  private fun vibrate() {
    val alarm = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) vibrator()?.vibrate(VibrationEffect.createWaveform(VIBRATION, 0), alarm)
    else vibrator()?.vibrate(VIBRATION, 0, alarm)
  }
}
