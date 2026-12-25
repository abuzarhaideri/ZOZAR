import { requireOptionalNativeModule } from 'expo-modules-core';

export type ExactAlarmStatus = 'granted' | 'not-granted';
export type AccessStatus = 'granted' | 'not-granted' | 'unknown';

export type NativeAlarmPayload = {
  alarmId: string;
  triggerAtMillis: number;
  title: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  soundKey: 'bright-rise' | 'steady-pulse' | 'summit-siren' | 'default' | 'zo-zar';
  recurrence: 'once' | 'daily' | 'weekly';
  hour: number;
  minute: number;
  weekdays: number[];
  /** "YYYY-MM-DD" for a one-time alarm, so it can keep its wall-clock time across zones. */
  localDate?: string | null;
  /** A sound check: it reports nothing and is never treated as a wake. */
  isTest?: boolean;
  snoozeCount?: number;
};
export type ScheduledNativeAlarm = NativeAlarmPayload & {
  /** Set while a late or snoozed ring is pending: the time it was first due. */
  ringScheduledForMillis?: number;
  /** Whether Android really holds this alarm right now. */
  armed: boolean;
};
/** Something that happened on the ringing screen and has not been sent yet. The alarm id is
 * the plan id; with the time it was due, that names one ring. Events queued by older
 * builds have no `ringScheduledForMillis`. */
export type NativeAlarmEvent = { eventId: string; type: 'snoozed' | 'completed'; alarmId: string; ringScheduledForMillis?: number; createdAtMillis: number };

type ZoZarExactAlarmNativeModule = {
  getStatus: () => Promise<ExactAlarmStatus>;
  getFullScreenAlarmStatus: () => Promise<AccessStatus>;
  getDoNotDisturbAccessStatus: () => Promise<AccessStatus>;
  isAlarmCategoryOff: () => Promise<boolean>;
  isSilencedByDoNotDisturb: () => Promise<boolean>;
  scheduleAlarm: (payload: NativeAlarmPayload) => Promise<void>;
  cancelAlarm: (alarmId: string) => Promise<void>;
  snoozeAlarm: (alarmId: string, minutes: number) => Promise<void>;
  completeAlarm: (alarmId: string) => Promise<void>;
  cancelAllAlarms: () => Promise<void>;
  restoreAlarms: () => Promise<void>;
  getScheduledAlarms: () => Promise<ScheduledNativeAlarm[]>;
  getRingingAlarmIds: () => Promise<string[]>;
  openRingingAlarm: () => Promise<boolean>;
  getPendingEvents: () => Promise<NativeAlarmEvent[]>;
  acknowledgePendingEvent: (eventId: string) => Promise<void>;
};

let nativeModule: ZoZarExactAlarmNativeModule | null = null;
try {
  nativeModule = requireOptionalNativeModule<ZoZarExactAlarmNativeModule>('ZoZarExactAlarm');
} catch {
  // The service maps an unavailable native module to the safe `unknown` status.
}

/**
 * Reads Android's exact-alarm special access status.
 *
 * The caller owns the unavailable/error fallback because this module's native
 * contract only exposes statuses returned by Android itself.
 */
export async function getStatus(): Promise<ExactAlarmStatus> {
  if (!nativeModule) {
    throw new Error('The ZoZarExactAlarm native module is unavailable.');
  }

  const status = await nativeModule.getStatus();
  if (status !== 'granted' && status !== 'not-granted') {
    throw new Error('The ZoZarExactAlarm native module returned an invalid status.');
  }
  return status;
}

function requireModule() {
  if (!nativeModule) throw new Error('The ZoZarExactAlarm native module is unavailable. Install a fresh custom Android build.');
  return nativeModule;
}

// These two are async so a missing module is a rejection the caller can handle, not a throw.
export const getFullScreenAlarmStatus = async () => requireModule().getFullScreenAlarmStatus();
/** Whether ZO-ZAR may show its alarm during Do Not Disturb. It says nothing about sound. */
export const getDoNotDisturbAccessStatus = async () => requireModule().getDoNotDisturbAccessStatus();
/** Whether the alarm's own category was turned off in Android's notification settings. */
export const isAlarmCategoryOff = async () => requireModule().isAlarmCategoryOff();
/** Whether Do Not Disturb would mute an alarm. Android lets no app override that. */
export const isSilencedByDoNotDisturb = () => requireModule().isSilencedByDoNotDisturb();
export const scheduleAlarm = (payload: NativeAlarmPayload) => requireModule().scheduleAlarm(payload);
export const cancelAlarm = (alarmId: string) => requireModule().cancelAlarm(alarmId);
export const snoozeAlarm = (alarmId: string, minutes = 5) => requireModule().snoozeAlarm(alarmId, minutes);
export const completeAlarm = (alarmId: string) => requireModule().completeAlarm(alarmId);
export const getScheduledAlarms = () => requireModule().getScheduledAlarms();
/** Stops and forgets every alarm, ring and unsent event. For signing out. */
export const cancelAllAlarms = () => requireModule().cancelAllAlarms();
/** Hands every stored alarm back to Android, which forgets them on a restart or force-stop. */
export const restoreAlarms = () => requireModule().restoreAlarms();
export const getRingingAlarmIds = () => requireModule().getRingingAlarmIds();
/** Returns to the ringing screen if an alarm is sounding. False when none is. */
export const openRingingAlarm = () => requireModule().openRingingAlarm();
export const getPendingEvents = () => requireModule().getPendingEvents();
export const acknowledgePendingEvent = (eventId: string) => requireModule().acknowledgePendingEvent(eventId);

export default { getStatus, getFullScreenAlarmStatus, getDoNotDisturbAccessStatus, isAlarmCategoryOff, isSilencedByDoNotDisturb, scheduleAlarm, cancelAlarm, snoozeAlarm, completeAlarm, cancelAllAlarms, restoreAlarms, getScheduledAlarms, getRingingAlarmIds, openRingingAlarm, getPendingEvents, acknowledgePendingEvent };
