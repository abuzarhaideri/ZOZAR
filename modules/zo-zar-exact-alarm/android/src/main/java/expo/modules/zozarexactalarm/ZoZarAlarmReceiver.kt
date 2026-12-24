package expo.modules.zozarexactalarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class ZoZarAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val alarmId = intent.getStringExtra(AlarmScheduler.EXTRA_ALARM_ID) ?: return
    runCatching { AlarmWakeLock.hold(context, 60_000L) }
    AlarmScheduler.ring(context, alarmId)
  }
}
