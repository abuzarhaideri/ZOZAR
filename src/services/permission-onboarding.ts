import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import {
  getDoNotDisturbAccessStatus,
  getExactAlarmAccessStatus,
  getFullScreenAccessStatus,
  isAlarmCategoryOff,
  openAppNotificationSettings,
  openDoNotDisturbAccessSettings,
  openExactAlarmSettings,
  openFullScreenAlarmSettings,
  type SpecialAccessStatus,
} from './android-dnd-service';
import { configureNotificationChannels } from './notification-service';

/** `blocked` means Android will not show its question again, so only its settings can help. */
export type NotificationAccess = 'granted' | 'can-ask' | 'blocked' | 'not-applicable';

export type WakePermissionStatus = {
  notifications: NotificationAccess;
  /** Notifications are allowed, but not the alarm's own category of them. */
  alarmCategoryOff: boolean;
  exactAlarm: SpecialAccessStatus;
  fullScreen: SpecialAccessStatus;
  doNotDisturb: SpecialAccessStatus;
  /**
   * Whether an alarm can do its job: ring on time, and put something on the screen that
   * stops it. The other two make it easier to reach and are not worth refusing one over.
   */
  readyForWake: boolean;
};

export type WakePermissionStep = 'notifications' | 'exact-alarm' | 'full-screen' | 'do-not-disturb';

export function isAllowed(status: NotificationAccess | SpecialAccessStatus): boolean {
  return status === 'granted' || status === 'not-applicable';
}

async function getNotificationAccess(): Promise<NotificationAccess> {
  if (Platform.OS === 'web') return 'not-applicable';
  // `status`, not `granted`: the second stays true when notifications are switched off for
  // the whole app in Android's settings.
  const { status, granted, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status === 'granted') return 'granted';
  return canAskAgain && !granted ? 'can-ask' : 'blocked';
}

export async function getWakePermissionStatus(): Promise<WakePermissionStatus> {
  await configureNotificationChannels();
  const [notifications, alarmCategoryOff, exactAlarm, fullScreen, doNotDisturb] = await Promise.all([
    getNotificationAccess(),
    isAlarmCategoryOff(),
    getExactAlarmAccessStatus(),
    getFullScreenAccessStatus(),
    getDoNotDisturbAccessStatus(),
  ]);
  return {
    notifications,
    alarmCategoryOff,
    exactAlarm,
    fullScreen,
    doNotDisturb,
    readyForWake: isAllowed(notifications) && !alarmCategoryOff && isAllowed(exactAlarm),
  };
}

/** Asks for, or opens the settings of, exactly one permission. The caller checks again after. */
export async function requestWakePermissionStep(step: WakePermissionStep): Promise<void> {
  if (step === 'exact-alarm') return openExactAlarmSettings();
  if (step === 'full-screen') return openFullScreenAlarmSettings();
  if (step === 'do-not-disturb') return openDoNotDisturbAccessSettings();
  // Android shows its question twice at most. After that, asking does nothing at all.
  // Once allowed, only a category that was turned off is left to fix, also in settings.
  if ((await getNotificationAccess()) !== 'can-ask') return openAppNotificationSettings();
  await Notifications.requestPermissionsAsync();
}
