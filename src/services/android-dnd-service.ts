import Constants from 'expo-constants';
import * as IntentLauncher from 'expo-intent-launcher';
import { Platform } from 'react-native';

import {
  getDoNotDisturbAccessStatus as getDoNotDisturbNativeStatus,
  getFullScreenAlarmStatus,
  getStatus as getExactAlarmNativeStatus,
  isAlarmCategoryOff as isAlarmCategoryOffNative,
} from '../../modules/zo-zar-exact-alarm';

export type SpecialAccessStatus = 'granted' | 'not-granted' | 'not-applicable' | 'unknown';

const ANDROID_PACKAGE = Constants.expoConfig?.android?.package ?? 'com.zozar.app';
const THIS_APP = { data: `package:${ANDROID_PACKAGE}` };

function androidAtLeast(apiLevel: number): boolean {
  return Platform.OS === 'android' && Number(Platform.Version) >= apiLevel;
}

/** Opens one settings page, or ZO-ZAR's own page on a phone whose maker left that one out. */
async function openSettings(action: IntentLauncher.ActivityAction, params: IntentLauncher.IntentLauncherParams = {}): Promise<void> {
  try {
    await IntentLauncher.startActivityAsync(action, params);
  } catch {
    await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.APPLICATION_DETAILS_SETTINGS, THIS_APP);
  }
}

export async function openExactAlarmSettings(): Promise<void> {
  if (androidAtLeast(31)) await openSettings(IntentLauncher.ActivityAction.REQUEST_SCHEDULE_EXACT_ALARM, THIS_APP);
}

export async function openFullScreenAlarmSettings(): Promise<void> {
  if (androidAtLeast(34)) await openSettings(IntentLauncher.ActivityAction.MANAGE_APP_USE_FULL_SCREEN_INTENT, THIS_APP);
}

export async function openDoNotDisturbAccessSettings(): Promise<void> {
  if (androidAtLeast(23)) await openSettings(IntentLauncher.ActivityAction.NOTIFICATION_POLICY_ACCESS_SETTINGS);
}

export async function openAppNotificationSettings(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await openSettings(IntentLauncher.ActivityAction.APP_NOTIFICATION_SETTINGS, {
    extra: { 'android.provider.extra.APP_PACKAGE': ANDROID_PACKAGE },
  });
}

/**
 * Asks Android through the native module.
 *
 * Tried twice: on a cold launch the first call can arrive before the module is attached.
 * After that the answer is `unknown`, never a guess.
 */
async function ask(status: () => Promise<SpecialAccessStatus>): Promise<SpecialAccessStatus> {
  try {
    return await status();
  } catch {
    await new Promise<void>((resolve) => setTimeout(resolve, 800));
    return status().catch(() => 'unknown');
  }
}

export async function getExactAlarmAccessStatus(): Promise<SpecialAccessStatus> {
  return Platform.OS === 'android' ? ask(getExactAlarmNativeStatus) : 'not-applicable';
}

/** Android 14 made opening a screen over the lock screen something a person can refuse. */
export async function getFullScreenAccessStatus(): Promise<SpecialAccessStatus> {
  return androidAtLeast(34) ? ask(getFullScreenAlarmStatus) : 'not-applicable';
}

/** Left as "not off" when Android gives no answer: a guess here would refuse a good alarm. */
export async function isAlarmCategoryOff(): Promise<boolean> {
  return androidAtLeast(26) && (await isAlarmCategoryOffNative().catch(() => false));
}

export async function getDoNotDisturbAccessStatus(): Promise<SpecialAccessStatus> {
  return androidAtLeast(23) ? ask(getDoNotDisturbNativeStatus) : 'not-applicable';
}
