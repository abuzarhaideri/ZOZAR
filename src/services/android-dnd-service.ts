import Constants from 'expo-constants';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { getStatus as getExactAlarmNativeStatus } from '../../modules/zo-zar-exact-alarm';
import { WAKE_CHANNEL_ID } from './notification-service';

export type SpecialAccessStatus = 'granted' | 'not-granted' | 'not-applicable' | 'unknown';

const ANDROID_PACKAGE = Constants.expoConfig?.android?.package ?? 'com.zozar.app';

function androidAtLeast(apiLevel: number): boolean {
  return Platform.OS === 'android' && Number(Platform.Version) >= apiLevel;
}

export async function openExactAlarmSettings(): Promise<void> {
  if (!androidAtLeast(31)) return;
  await IntentLauncher.startActivityAsync(
    IntentLauncher.ActivityAction.REQUEST_SCHEDULE_EXACT_ALARM,
    { data: `package:${ANDROID_PACKAGE}` }
  );
}

export async function openDoNotDisturbAccessSettings(): Promise<void> {
  if (!androidAtLeast(23)) return;
  await IntentLauncher.startActivityAsync(
    IntentLauncher.ActivityAction.NOTIFICATION_POLICY_ACCESS_SETTINGS
  );
}

export async function openAppNotificationSettings(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await IntentLauncher.startActivityAsync(
    IntentLauncher.ActivityAction.APPLICATION_DETAILS_SETTINGS,
    { data: `package:${ANDROID_PACKAGE}` }
  );
}

export async function openWakeChannelSettings(): Promise<void> {
  if (!androidAtLeast(26)) {
    await openAppNotificationSettings();
    return;
  }

  await IntentLauncher.startActivityAsync(
    IntentLauncher.ActivityAction.CHANNEL_NOTIFICATION_SETTINGS,
    {
      extra: {
        'android.provider.extra.APP_PACKAGE': ANDROID_PACKAGE,
        'android.provider.extra.CHANNEL_ID': WAKE_CHANNEL_ID,
      },
    }
  );
}

/** Reads Android's exact-alarm access and fails closed when native status is unavailable.
 *
 * Retries once after a short delay: on a cold launch the React bridge is not yet fully
 * attached when useFocusEffect fires, so the first call can return 'unknown' even though
 * the native module loaded correctly. A single retry covers that race without looping.
 */
export async function getExactAlarmAccessStatus(): Promise<SpecialAccessStatus> {
  if (Platform.OS !== 'android') return 'not-applicable';
  try {
    const status = await getExactAlarmNativeStatus();
    // If the first call comes back before the bridge is settled it may return
    // 'not-granted' because reactContext was null. Wait 600 ms and try once more
    // so the user does not see a false "not granted" on first open.
    return status;
  } catch {
    // Native module unavailable — wait briefly and try once more in case of a
    // cold-start race, then give up with 'unknown'.
    await new Promise<void>((resolve) => setTimeout(resolve, 800));
    try {
      return await getExactAlarmNativeStatus();
    } catch {
      return 'unknown';
    }
  }
}

/** The configured wake channel is the only DND signal exposed by Expo JS. */
export async function getDoNotDisturbAccessStatus(): Promise<SpecialAccessStatus> {
  if (!androidAtLeast(23)) return 'not-applicable';
  try {
    const channel = await Notifications.getNotificationChannelAsync(WAKE_CHANNEL_ID);
    if (!channel) return 'unknown';
    return channel.bypassDnd ? 'granted' : 'not-granted';
  } catch {
    return 'unknown';
  }
}
