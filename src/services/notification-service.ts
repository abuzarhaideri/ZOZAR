// Channel colours below use the palette's amber accent (Colors.dark.accent). Android
// notification channels are immutable once created, so changing a colour only reaches
// devices that have not yet created the channel; bump the channel id to force it.
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { SOUND_TEST_PREFIX } from '@/lib/alarm-schedule';
import type { WakeSoundKey } from '@/types/domain';
import { cancelAlarm, getScheduledAlarms, scheduleAlarm } from '../../modules/zo-zar-exact-alarm';

export const COMMITMENT_CHANNEL_ID = 'zo-zar-commitments-v1';

export function wakeSoundLabel(soundKey: WakeSoundKey): string {
  if (soundKey === 'default') return 'Android default';
  if (soundKey === 'steady-pulse') return 'Steady Pulse';
  if (soundKey === 'summit-siren') return 'Summit Siren';
  return 'Bright Rise';
}

export type WakeNotificationInput = {
  id: string;
  fireAt?: Date;
  recurrence?:
    | { type: 'once' }
    | { type: 'daily'; hour: number; minute: number }
    | { type: 'weekly'; weekdays: number[]; hour: number; minute: number };
  title?: string;
  wakeId?: string;
  /** Marks a sound check, which must never count as a wake. */
  isTest?: boolean;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  soundKey?: WakeSoundKey;
};

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

let handlerConfigured = false;

function configureHandler() {
  if (handlerConfigured || Platform.OS === 'web') return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
      priority: Notifications.AndroidNotificationPriority.MAX,
    }),
  });
  handlerConfigured = true;
}

export async function configureNotificationChannels(): Promise<void> {
  configureHandler();
  if (Platform.OS !== 'android') return;

  // Earlier versions listed these in Android's settings. Alarms have their own channels in the
  // native module, and nothing sends the other two, so changing any of them did nothing.
  for (const unused of ['zo-zar-wake-alarms-v3-zozar', 'zo-zar-wake-alarms-v3-default', 'zo-zar-trusted-alerts', 'zo-zar-general']) {
    await Notifications.deleteNotificationChannelAsync(unused).catch(() => undefined);
  }

  await Notifications.setNotificationChannelAsync(COMMITMENT_CHANNEL_ID, {
    name: 'ZO-ZAR commitments',
    description: 'Reminders for commitments you have planned.',
    importance: Notifications.AndroidImportance.DEFAULT,
    sound: 'default',
    bypassDnd: false,
    enableVibrate: true,
    vibrationPattern: [0, 150],
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    showBadge: true,
  });
}

/**
 * Sets one alarm on this phone. An alarm already held under the same id is replaced, and is
 * not cancelled first: if Android refuses the new time, the old one has to stay armed.
 */
export async function scheduleWakeNotifications(input: WakeNotificationInput): Promise<void> {
  const recurrence = input.recurrence ?? { type: 'once' as const };
  if (recurrence.type === 'once' && (!input.fireAt || input.fireAt.getTime() <= Date.now())) {
    throw new Error('A one-time wake alarm must be scheduled in the future.');
  }
  if (recurrence.type === 'weekly' && recurrence.weekdays.length === 0) {
    throw new Error('Choose at least one weekday for a recurring wake alarm.');
  }
  if (Platform.OS !== 'android') throw new Error('Alarms can only ring in the ZO-ZAR Android app.');

  const now = new Date();
  let fireAt = input.fireAt;
  let hour = fireAt?.getHours() ?? 7;
  let minute = fireAt?.getMinutes() ?? 0;
  if (recurrence.type !== 'once') {
    hour = recurrence.hour;
    minute = recurrence.minute;
    const candidate = new Date(now);
    candidate.setHours(hour, minute, 0, 0);
    if (recurrence.type === 'daily') {
      if (candidate.getTime() <= now.getTime()) candidate.setDate(candidate.getDate() + 1);
      fireAt = candidate;
    } else {
      const selected = new Set(recurrence.weekdays);
      let found: Date | null = null;
      for (let offset = 0; offset <= 7; offset += 1) {
        const next = new Date(candidate);
        next.setDate(candidate.getDate() + offset);
        if (selected.has(next.getDay()) && next.getTime() > now.getTime()) { found = next; break; }
      }
      if (!found) throw new Error('No future weekday could be scheduled.');
      fireAt = found;
    }
  }
  if (!fireAt) throw new Error('The next alarm time could not be calculated.');
  await scheduleAlarm({
    alarmId: input.wakeId ?? input.id,
    triggerAtMillis: fireAt.getTime(),
    title: input.title ?? 'ZO-ZAR wake alarm',
    difficulty: input.difficulty ?? 'Medium',
    soundKey: input.soundKey ?? 'bright-rise',
    recurrence: recurrence.type,
    hour,
    minute,
    weekdays: recurrence.type === 'weekly' ? recurrence.weekdays : [],
    localDate: recurrence.type === 'once' ? localDateKey(fireAt) : null,
    isTest: input.isTest ?? false,
    snoozeCount: 0,
  });
}

export async function cancelWakeNotification(wakeId: string): Promise<void> {
  if (Platform.OS === 'android') await cancelAlarm(wakeId);
}

/** The plans that will really ring on this phone. */
export async function getScheduledWakePlanIds(): Promise<string[]> {
  if (Platform.OS !== 'android') return [];
  return (await getScheduledAlarms()).filter((alarm) => alarm.armed).map((alarm) => alarm.alarmId);
}

export async function scheduleCommitmentReminder(commitmentId: string, fireAt: Date, title: string): Promise<string> {
  if (fireAt.getTime() <= Date.now()) {
    throw new Error('Choose a future time for this commitment.');
  }

  // The web build is a visual/development surface. Keep commitment CRUD
  // testable without claiming that a browser notification was scheduled.
  if (Platform.OS === 'web') return `web-preview-${commitmentId}`;

  await configureNotificationChannels();
  await cancelCommitmentReminder(commitmentId);
  return Notifications.scheduleNotificationAsync({
    content: {
      title: 'Commitment reminder',
      body: title,
      sound: 'default',
      data: { type: 'commitment-reminder', commitmentId },
      priority: Notifications.AndroidNotificationPriority.DEFAULT,
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: fireAt,
      channelId: COMMITMENT_CHANNEL_ID,
    },
  });
}

/** Removes reminders for anything not in `keep`: deleted elsewhere, or another account's. */
export async function cancelOtherCommitmentReminders(keep: Set<string>): Promise<void> {
  if (Platform.OS === 'web') return;
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(
    scheduled
      .filter((request) => request.content.data?.type === 'commitment-reminder' && !keep.has(String(request.content.data.commitmentId)))
      .map((request) => Notifications.cancelScheduledNotificationAsync(request.identifier)),
  );
}

export async function cancelCommitmentReminder(commitmentId: string): Promise<void> {
  if (Platform.OS === 'web') return;
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const matching = scheduled.filter((request) =>
    request.content.data?.type === 'commitment-reminder' && request.content.data?.commitmentId === commitmentId,
  );
  await Promise.all(matching.map((request) => Notifications.cancelScheduledNotificationAsync(request.identifier)));
}

/**
 * Schedule a short, one-time sound check without touching a user's real alarm.
 * The unique test wake id keeps cancellation isolated from saved wake plans.
 */
export async function scheduleWakeSoundTest(planId: string, soundKey: WakeSoundKey = 'zo-zar'): Promise<void> {
  if (Platform.OS === 'web') {
    throw new Error('Alarm sound checks are available in the Android preview build.');
  }
  const testWakeId = `${SOUND_TEST_PREFIX}${planId}-${Date.now()}`;
  await scheduleWakeNotifications({
    id: testWakeId,
    wakeId: testWakeId,
    fireAt: new Date(Date.now() + 10_000),
    recurrence: { type: 'once' },
    title: 'ZO-ZAR alarm test',
    soundKey,
    difficulty: 'Easy',
    isTest: true,
  });
}
