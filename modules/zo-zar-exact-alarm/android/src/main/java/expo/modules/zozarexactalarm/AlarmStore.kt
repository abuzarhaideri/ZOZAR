package expo.modules.zozarexactalarm

import android.content.Context
import android.content.SharedPreferences
import android.os.UserManager
import org.json.JSONArray
import org.json.JSONObject

/**
 * What this phone knows about its alarms, without the app or the network.
 *
 * Three records: every alarm and its next trigger, the rings going off right now, and the
 * confirmations and snoozes the app has not yet sent.
 *
 * They live in device-protected storage, which is readable before the first unlock after a
 * restart. In ordinary storage a phone that updated itself overnight could not see its
 * alarms until someone unlocked it, which is what the alarm was meant to make them do. It
 * also keeps them out of backups, which would otherwise restore alarms Android never set.
 */
internal object AlarmStore {
  private const val PREFS = "zo_zar_native_alarms_v1"
  private const val ALARMS = "alarms"
  private const val RINGING = "ringing"
  private const val EVENTS = "pending_events"

  @Volatile private var migrated = false

  private fun prefs(context: Context): SharedPreferences {
    if (context.isDeviceProtectedStorage) return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val protectedContext = context.createDeviceProtectedStorageContext()
    if (!migrated && context.getSystemService(UserManager::class.java)?.isUserUnlocked != false) {
      migrated = true
      protectedContext.moveSharedPreferencesFrom(context, PREFS)
    }
    return protectedContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  }

  @Synchronized fun all(context: Context): MutableMap<String, JSONObject> = readMap(context, ALARMS)

  fun get(context: Context, id: String): JSONObject? = all(context)[id]

  @Synchronized fun put(context: Context, alarm: JSONObject) {
    writeMap(context, ALARMS, all(context).apply { put(alarm.getString("alarmId"), alarm) })
  }

  @Synchronized fun remove(context: Context, id: String) {
    writeMap(context, ALARMS, all(context).apply { remove(id) })
  }

  /** Rings in progress, oldest first. Each is a snapshot taken when it went off. */
  @Synchronized fun ringing(context: Context): List<JSONObject> =
    readMap(context, RINGING).values.sortedBy { it.optLong(AlarmScheduler.RING_STARTED_AT) }

  fun ringing(context: Context, id: String): JSONObject? = ringing(context).find { it.optString("alarmId") == id }

  @Synchronized fun putRinging(context: Context, ring: JSONObject) {
    writeMap(context, RINGING, readMap(context, RINGING).apply { put(ring.getString("alarmId"), ring) })
  }

  @Synchronized fun removeRinging(context: Context, id: String) {
    writeMap(context, RINGING, readMap(context, RINGING).apply { remove(id) })
  }

  @Synchronized fun addEvent(context: Context, type: String, ring: JSONObject) {
    val now = System.currentTimeMillis()
    val alarmId = ring.optString("alarmId")
    val events = pendingEvents(context).put(
      JSONObject()
        .put("eventId", "$type-$alarmId-$now")
        .put("type", type)
        .put("alarmId", alarmId)
        .put(AlarmScheduler.RING_SCHEDULED_FOR, ring.optLong(AlarmScheduler.RING_SCHEDULED_FOR, now))
        .put("createdAtMillis", now),
    )
    prefs(context).edit().putString(EVENTS, events.toString()).commit()
  }

  @Synchronized fun pendingEvents(context: Context): JSONArray =
    runCatching { JSONArray(prefs(context).getString(EVENTS, "[]")) }.getOrElse { JSONArray() }

  @Synchronized fun acknowledgeEvent(context: Context, eventId: String) {
    val current = pendingEvents(context)
    val next = JSONArray()
    for (index in 0 until current.length()) {
      if (current.getJSONObject(index).optString("eventId") != eventId) next.put(current.getJSONObject(index))
    }
    prefs(context).edit().putString(EVENTS, next.toString()).commit()
  }

  @Synchronized fun clear(context: Context) {
    prefs(context).edit().clear().commit()
  }

  fun fromMap(payload: Map<String, Any?>): JSONObject = JSONObject().apply {
    payload.forEach { (key, value) ->
      put(key, when (value) {
        is List<*> -> JSONArray(value)
        null -> JSONObject.NULL
        else -> value
      })
    }
    if (!has("weekdays")) put("weekdays", JSONArray())
    if (!has("snoozeCount")) put("snoozeCount", 0)
  }

  fun toMap(value: JSONObject): Map<String, Any?> {
    val result = mutableMapOf<String, Any?>()
    value.keys().forEach { key ->
      result[key] = when (val item = value.get(key)) {
        is JSONArray -> (0 until item.length()).map { item.get(it) }
        JSONObject.NULL -> null
        else -> item
      }
    }
    return result
  }

  private fun readMap(context: Context, key: String): MutableMap<String, JSONObject> {
    val root = runCatching { JSONObject(prefs(context).getString(key, "{}") ?: "{}") }.getOrElse { JSONObject() }
    val result = mutableMapOf<String, JSONObject>()
    root.keys().forEach { id -> root.optJSONObject(id)?.let { result[id] = it } }
    return result
  }

  // commit, not apply: a receiver's process can be killed as soon as it returns, and an
  // alarm that was never written to disk is an alarm that does not ring.
  private fun writeMap(context: Context, key: String, values: Map<String, JSONObject>) {
    val root = JSONObject()
    values.forEach { (id, value) -> root.put(id, value) }
    prefs(context).edit().putString(key, root.toString()).commit()
  }
}
