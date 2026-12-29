package expo.modules.zozarexactalarm

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.util.Calendar
import java.util.Date

/** Its changes are synchronized: a ring arrives on the main thread while the app may be
 * restoring or changing the same alarm on another. */
internal object AlarmScheduler {
  const val EXTRA_ALARM_ID = "alarmId"

  /** When a ring was due, before any snooze. With the alarm id, this names one ring. */
  const val RING_SCHEDULED_FOR = "ringScheduledForMillis"
  const val RING_STARTED_AT = "ringStartedAtMillis"
  private const val LAST_RUNG_FOR = "lastRungForMillis"

  /** An alarm the phone slept through by less than this still rings when it comes back. */
  private const val LATE_RING_MS = 30 * 60_000L

  /** How far a clock is expected to step back on its own. Further was somebody's doing. */
  private const val CLOCK_STEP_MS = 60 * 60_000L
  private const val MISSED_CHANNEL = "zo-zar-missed-alarm-v1"

  fun canSchedule(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S || manager(context).canScheduleExactAlarms()

  /** Arms an alarm, replacing any earlier one with the same id. Everything that can fail
   * is checked first, so a refused change leaves the existing alarm armed. */
  @Synchronized fun schedule(context: Context, alarm: JSONObject) {
    if (!canSchedule(context)) throw IllegalStateException("Android precise-alarm access is not enabled.")
    val triggerAt = alarm.getLong("triggerAtMillis")
    if (triggerAt <= System.currentTimeMillis()) throw IllegalArgumentException("The alarm time must be in the future.")
    val id = alarm.getString("alarmId")
    if (!alarm.has(LAST_RUNG_FOR)) {
      AlarmStore.get(context, id)?.optLong(LAST_RUNG_FOR)?.takeIf { it > 0 }?.let { alarm.put(LAST_RUNG_FOR, it) }
    }
    AlarmStore.put(context, alarm)
    manager(context).setAlarmClock(AlarmManager.AlarmClockInfo(triggerAt, activityIntent(context, alarm)), receiverIntent(context, id))
  }

  @Synchronized fun cancel(context: Context, alarmId: String) {
    disarm(context, alarmId)
    AlarmStore.remove(context, alarmId)
    if (AlarmStore.ringing(context, alarmId) != null) stopRinging(context, alarmId)
    // Whatever went wrong before this, switching an alarm off must be able to end the sound.
    else if (AlarmStore.ringing(context).isEmpty()) ZoZarAlarmService.stop(context)
  }

  /** Signing out: no alarm, ring or unsent event may outlive the account. */
  @Synchronized fun cancelAll(context: Context) {
    AlarmStore.all(context).keys.forEach { disarm(context, it) }
    AlarmStore.clear(context)
    ZoZarAlarmService.stop(context)
  }

  /** Whether Android really holds this alarm, as opposed to it being in our own list. */
  fun isArmed(context: Context, alarm: JSONObject): Boolean =
    canSchedule(context) &&
      alarm.optLong("triggerAtMillis") > System.currentTimeMillis() &&
      findReceiverIntent(context, alarm.getString("alarmId")) != null

  /** The alarm went off. */
  @Synchronized fun ring(context: Context, alarmId: String) {
    val alarm = AlarmStore.get(context, alarmId) ?: return
    // Copied before the alarm moves on to its next day: that resets the snooze count, and
    // reading it afterwards let a repeating alarm be snoozed without end.
    val ring = JSONObject(alarm.toString())
      .put(RING_SCHEDULED_FOR, alarm.optLong(RING_SCHEDULED_FOR, alarm.getLong("triggerAtMillis")))
      .put(RING_STARTED_AT, System.currentTimeMillis())
    AlarmStore.putRinging(context, ring)
    runCatching { ZoZarAlarmService.start(context, alarmId) }
    advance(context, alarm, rung = true)
  }

  @Synchronized fun snooze(context: Context, alarmId: String, minutes: Int) {
    val ring = AlarmStore.ringing(context, alarmId) ?: throw IllegalStateException("This alarm is not ringing.")
    if (ring.optInt("snoozeCount", 0) >= 1) throw IllegalStateException("This alarm has already been snoozed.")
    // Armed before the sound stops. If Android refuses, the alarm keeps ringing.
    ringAgain(context, ring, System.currentTimeMillis() + minutes.coerceAtLeast(1) * 60_000L, 1)
    if (!ring.optBoolean("isTest")) AlarmStore.addEvent(context, "snoozed", ring)
    stopRinging(context, alarmId)
  }

  @Synchronized fun complete(context: Context, alarmId: String) {
    val stored = AlarmStore.get(context, alarmId)
    val snoozed = stored?.takeIf { it.optInt("snoozeCount", 0) >= 1 && it.optLong("triggerAtMillis") > System.currentTimeMillis() }
    val ring = AlarmStore.ringing(context, alarmId) ?: snoozed ?: return
    if (!ring.optBoolean("isTest")) AlarmStore.addEvent(context, "completed", ring)
    if (stored != null) {
      if (stored.optString("recurrence", "once") == "once") {
        // Unless it was moved to a new date while this ring was still going.
        if (snoozed != null || stored.optLong("triggerAtMillis") <= System.currentTimeMillis()) {
          disarm(context, alarmId)
          AlarmStore.remove(context, alarmId)
        }
      } else if (snoozed != null) {
        advance(context, stored, rung = true)
      }
    }
    stopRinging(context, alarmId)
  }

  /**
   * Puts every stored alarm back into Android.
   *
   * Android forgets alarms when the phone restarts, the app is force-stopped, or
   * precise-alarm access is turned off. Safe to call at any time.
   *
   * @param zoneChanged recompute from the wall-clock time, so 7:00 stays 7:00 after a flight.
   */
  @Synchronized fun restoreAll(context: Context, zoneChanged: Boolean = false) {
    recoverInterruptedRings(context)
    AlarmStore.all(context).values.forEach { alarm -> runCatching { restore(context, alarm, zoneChanged) } }
  }

  private fun restore(context: Context, alarm: JSONObject, zoneChanged: Boolean) {
    val now = System.currentTimeMillis()
    val wait = alarm.getLong("triggerAtMillis") - now
    // A snooze, or a ring about to be repeated after a restart, is minutes away and stays so
    // whatever the clock now reads. Working it out again would move it to tomorrow. One that
    // is further off than that was set under a wrong date.
    val aboutToRing = alarm.has(RING_SCHEDULED_FOR) && wait <= CLOCK_STEP_MS
    if (zoneChanged && wait > 0 && !aboutToRing) {
      nextTrigger(alarm, now)?.let {
        alarm.put("triggerAtMillis", it).put("snoozeCount", 0)
        alarm.remove(RING_SCHEDULED_FOR)
      }
    }
    val trigger = alarm.getLong("triggerAtMillis")
    if (trigger > now) { schedule(context, alarm); return }
    if (AlarmStore.ringing(context, alarm.getString("alarmId")) != null) return

    // It was due while the phone was off or the alarm was not armed.
    if (now - trigger <= LATE_RING_MS) {
      ringAgain(context, alarm, now + 5_000L, alarm.optInt("snoozeCount", 0))
      return
    }
    notifyMissed(context, alarm)
    if (alarm.optString("recurrence", "once") == "once") AlarmStore.remove(context, alarm.getString("alarmId"))
    else advance(context, alarm, rung = false)
  }

  /** Restarting the phone, or the app being killed, must not be a way out of the alarm. */
  private fun recoverInterruptedRings(context: Context) {
    if (ZoZarAlarmService.running) return
    val now = System.currentTimeMillis()
    AlarmStore.ringing(context).forEach { ring ->
      AlarmStore.removeRinging(context, ring.getString("alarmId"))
      val recent = now - ring.optLong(RING_STARTED_AT) in 0..LATE_RING_MS
      if (recent && !ring.optBoolean("isTest")) {
        runCatching { ringAgain(context, ring, now + 3_000L, ring.optInt("snoozeCount", 0)) }
      }
    }
  }

  /** Rings the same ring again later: it keeps its original due time, so it is still
   * confirmed as that morning's. Settings come from the stored alarm, which may be newer. */
  private fun ringAgain(context: Context, ring: JSONObject, at: Long, snoozeCount: Int) {
    val alarm = JSONObject((AlarmStore.get(context, ring.getString("alarmId")) ?: ring).toString())
    alarm.remove(RING_STARTED_AT)
    alarm.put(RING_SCHEDULED_FOR, ring.optLong(RING_SCHEDULED_FOR, ring.getLong("triggerAtMillis")))
    alarm.put("snoozeCount", snoozeCount)
    alarm.put("triggerAtMillis", at)
    schedule(context, alarm)
  }

  /** Moves a repeating alarm to its next day. A one-time alarm stays as it is until it is
   * completed, so an interrupted one can still be recovered. */
  private fun advance(context: Context, alarm: JSONObject, rung: Boolean) {
    if (alarm.optString("recurrence", "once") == "once") return
    // Only for a ring that happened. A missed one can be the work of someone setting the date
    // forward and back again, and must not use up the real morning.
    if (rung) alarm.put(LAST_RUNG_FOR, alarm.optLong(RING_SCHEDULED_FOR, alarm.getLong("triggerAtMillis")))
    alarm.remove(RING_SCHEDULED_FOR)
    alarm.put("snoozeCount", 0)
    alarm.put("triggerAtMillis", nextTrigger(alarm, System.currentTimeMillis()) ?: return)
    // Kept even if Android refuses it now, so restoreAll can arm it once access is back.
    runCatching { schedule(context, alarm) }.onFailure { AlarmStore.put(context, alarm) }
  }

  private fun stopRinging(context: Context, alarmId: String) {
    AlarmStore.removeRinging(context, alarmId)
    val next = AlarmStore.ringing(context).lastOrNull()
    // Two alarms can overlap. Finishing one hands the sound to the other.
    if (next != null) runCatching { ZoZarAlarmService.start(context, next.getString("alarmId")) }
    else ZoZarAlarmService.stop(context)
  }

  private fun nextTrigger(alarm: JSONObject, now: Long): Long? {
    val hour = alarm.optInt("hour", 7)
    val minute = alarm.optInt("minute", 0)
    fun at(calendar: Calendar) = calendar.apply {
      set(Calendar.HOUR_OF_DAY, hour); set(Calendar.MINUTE, minute); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
    }.timeInMillis

    if (alarm.optString("recurrence", "once") == "once") {
      val date = alarm.optString("localDate").split("-").mapNotNull { it.toIntOrNull() }
      if (date.size != 3) return null
      return at(Calendar.getInstance().apply { clear(); set(date[0], date[1] - 1, date[2]) })
    }

    // A clock that steps back a minute must not ring the same morning twice. A ring recorded
    // further ahead than that happened under a wrong date, and says nothing about this one.
    val lastRung = alarm.optLong(LAST_RUNG_FOR)
    val after = if (lastRung - now < CLOCK_STEP_MS) maxOf(now, lastRung) else now
    val weekdays = alarm.optJSONArray("weekdays")
    val selected = if (alarm.optString("recurrence") == "weekly" && weekdays != null) {
      (0 until weekdays.length()).map { weekdays.optInt(it) }.toSet()
    } else emptySet()
    for (offset in 0..8) {
      val day = Calendar.getInstance().apply { timeInMillis = now; add(Calendar.DAY_OF_YEAR, offset) }
      val trigger = at(day)
      if (trigger > after && (selected.isEmpty() || day.get(Calendar.DAY_OF_WEEK) - 1 in selected)) return trigger
    }
    return null
  }

  /** Whether Do Not Disturb is set to silence alarms too. Android then mutes the sound and the
   * vibration while everything here reports success, and no app may override it. */
  fun silencedByDoNotDisturb(context: Context): Boolean {
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    return when (manager.currentInterruptionFilter) {
      NotificationManager.INTERRUPTION_FILTER_NONE -> true
      // Alarms could not be left out of priority mode before Android 9.
      NotificationManager.INTERRUPTION_FILTER_PRIORITY -> Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && runCatching {
        val policy = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) manager.consolidatedNotificationPolicy else manager.notificationPolicy
        policy.priorityCategories and NotificationManager.Policy.PRIORITY_CATEGORY_ALARMS == 0
      }.getOrDefault(false)
      else -> false
    }
  }

  fun smallIcon(context: Context): Int =
    context.resources.getIdentifier("zozar_alarm_icon", "drawable", context.packageName).takeIf { it != 0 } ?: context.applicationInfo.icon

  private fun notifyMissed(context: Context, alarm: JSONObject) {
    if (alarm.optBoolean("isTest")) return
    val notifications = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      notifications.createNotificationChannel(
        NotificationChannel(MISSED_CHANNEL, "Alarms that could not ring", NotificationManager.IMPORTANCE_DEFAULT),
      )
    }
    val due = Date(alarm.optLong(RING_SCHEDULED_FOR, alarm.getLong("triggerAtMillis")))
    val time = android.text.format.DateFormat.getTimeFormat(context).format(due)
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
    val builder = NotificationCompat.Builder(context, MISSED_CHANNEL)
      .setSmallIcon(smallIcon(context))
      .setContentTitle("Your $time alarm did not ring")
      .setContentText("This phone may have been off at the time.")
      .setAutoCancel(true)
    if (open != null) builder.setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
    runCatching { notifications.notify(alarm.getString("alarmId").hashCode(), builder.build()) }
  }

  private fun manager(context: Context) = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

  private fun disarm(context: Context, alarmId: String) {
    findReceiverIntent(context, alarmId)?.let { manager(context).cancel(it); it.cancel() }
  }

  private fun baseIntent(context: Context, alarmId: String) = Intent(context, ZoZarAlarmReceiver::class.java).putExtra(EXTRA_ALARM_ID, alarmId)
    // Ahead of the queue of ordinary broadcasts, which is long just after a restart.
    .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
  private fun receiverIntent(context: Context, alarmId: String): PendingIntent =
    PendingIntent.getBroadcast(context, alarmId.hashCode(), baseIntent(context, alarmId), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  private fun findReceiverIntent(context: Context, alarmId: String): PendingIntent? =
    PendingIntent.getBroadcast(context, alarmId.hashCode(), baseIntent(context, alarmId), PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)

  fun ringScreen(context: Context, alarmId: String): Intent =
    Intent(context, ZoZarAlarmActivity::class.java).putExtra(EXTRA_ALARM_ID, alarmId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
  fun activityIntent(context: Context, alarm: JSONObject): PendingIntent {
    val id = alarm.getString("alarmId")
    return PendingIntent.getActivity(context, id.hashCode(), ringScreen(context, id), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
}
