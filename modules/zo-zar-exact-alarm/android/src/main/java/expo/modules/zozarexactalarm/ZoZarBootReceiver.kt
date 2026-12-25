package expo.modules.zozarexactalarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Every moment at which Android may have dropped this phone's alarms, or their times moved. */
class ZoZarBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      Intent.ACTION_TIMEZONE_CHANGED, Intent.ACTION_TIME_CHANGED -> AlarmScheduler.restoreAll(context, zoneChanged = true)
      // Before the first unlock, so a phone that restarted overnight still rings.
      Intent.ACTION_LOCKED_BOOT_COMPLETED,
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" -> AlarmScheduler.restoreAll(context)
    }
  }
}
