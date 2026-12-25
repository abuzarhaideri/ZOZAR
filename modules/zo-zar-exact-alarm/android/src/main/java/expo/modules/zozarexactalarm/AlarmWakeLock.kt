package expo.modules.zozarexactalarm

import android.content.Context
import android.os.PowerManager

/**
 * Keeps the processor awake from the moment an alarm fires until it is sounding.
 *
 * Android only holds the phone awake while the receiver runs. Between that and the service
 * starting it may go back to sleep, and the alarm with it.
 */
internal object AlarmWakeLock {
  private var lock: PowerManager.WakeLock? = null

  @Synchronized fun hold(context: Context, milliseconds: Long) {
    val held = lock ?: (context.applicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zozar:alarm")
      .apply { setReferenceCounted(false) }
      .also { lock = it }
    held.acquire(milliseconds)
  }

  @Synchronized fun release() {
    lock?.let { if (it.isHeld) it.release() }
  }
}
