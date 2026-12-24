package expo.modules.zozarexactalarm

import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ZoZarExactAlarmModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ZoZarExactAlarm")

    AsyncFunction("getStatus") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        return@AsyncFunction "granted"
      }
      // reactContext can be null during early bridge initialisation. Rather than throwing
      // (which causes the JS side to report "unknown" and permanently block the Continue
      // button), return "not-granted" so the permissions screen shows the settings button
      // and re-checks when the user returns from Settings.
      val context = appContext.reactContext
        ?: return@AsyncFunction "not-granted"
      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        ?: return@AsyncFunction "not-granted"
      if (alarmManager.canScheduleExactAlarms()) "granted" else "not-granted"
    }

    AsyncFunction("getFullScreenAlarmStatus") {
      val context = appContext.reactContext ?: return@AsyncFunction "unknown"
      if (Build.VERSION.SDK_INT < 34) return@AsyncFunction "granted"
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return@AsyncFunction "unknown"
      if (manager.canUseFullScreenIntent()) "granted" else "not-granted"
    }

    // Asked of Android itself. Reading it off a notification channel goes wrong for good once
    // someone has changed that channel in Android's settings.
    AsyncFunction("getDoNotDisturbAccessStatus") {
      val context = appContext.reactContext ?: return@AsyncFunction "unknown"
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return@AsyncFunction "unknown"
      if (manager.isNotificationPolicyAccessGranted) "granted" else "not-granted"
    }

    AsyncFunction("isAlarmCategoryOff") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      ZoZarAlarmService.categoryOff(context)
    }

    AsyncFunction("isSilencedByDoNotDisturb") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      AlarmScheduler.silencedByDoNotDisturb(context)
    }

    AsyncFunction("scheduleAlarm") { payload: Map<String, Any?> ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      AlarmScheduler.schedule(context, AlarmStore.fromMap(payload))
    }

    AsyncFunction("cancelAlarm") { alarmId: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      AlarmScheduler.cancel(context, alarmId)
    }

    AsyncFunction("snoozeAlarm") { alarmId: String, minutes: Int ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      AlarmScheduler.snooze(context, alarmId, minutes)
    }

    AsyncFunction("completeAlarm") { alarmId: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      AlarmScheduler.complete(context, alarmId)
    }

    AsyncFunction("getScheduledAlarms") {
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      // `armed` comes from Android, not from our own list, which can outlive the real alarm.
      AlarmStore.all(context).values.map { AlarmStore.toMap(it) + ("armed" to AlarmScheduler.isArmed(context, it)) }
    }

    AsyncFunction("cancelAllAlarms") {
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      AlarmScheduler.cancelAll(context)
    }

    AsyncFunction("restoreAlarms") {
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      AlarmScheduler.restoreAll(context)
    }

    AsyncFunction("getRingingAlarmIds") {
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      AlarmStore.ringing(context).map { it.getString("alarmId") }
    }

    // The ring screen is not in Recents and its notification can be swiped away, so opening
    // the app has to lead back to an alarm that is still sounding.
    AsyncFunction("openRingingAlarm") {
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      val ring = AlarmStore.ringing(context).lastOrNull()
      if (ring == null || !ZoZarAlarmService.running) return@AsyncFunction false
      context.startActivity(AlarmScheduler.ringScreen(context, ring.getString("alarmId")))
      true
    }

    AsyncFunction("getPendingEvents") {
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      val events = AlarmStore.pendingEvents(context)
      (0 until events.length()).map { AlarmStore.toMap(events.getJSONObject(it)) }
    }

    AsyncFunction("acknowledgePendingEvent") { eventId: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context is unavailable.")
      AlarmStore.acknowledgeEvent(context, eventId)
    }
  }
}
