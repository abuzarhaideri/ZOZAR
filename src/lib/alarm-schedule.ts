/**
 * What this phone's alarms should be, given the saved plans.
 *
 * Pure decisions, no Android and no network, so the rules that decide whether someone is
 * woken can be tested without a device: see tests/alarm-schedule.test.mjs.
 */
import { minutesOf } from './time';

type Difficulty = 'Easy' | 'Medium' | 'Hard';

export type SchedulablePlan = {
  id: string;
  time: string;
  status: string;
  scheduleType: 'once' | 'daily' | 'weekly';
  scheduledDate: string | null;
  weekdays: number[];
  difficulty: Difficulty;
  soundKey: string;
};

/** The parts of an alarm held by Android that these decisions need. */
export type ArmedAlarm = {
  alarmId: string;
  recurrence: string;
  hour: number;
  minute: number;
  weekdays: number[];
  localDate?: string | null;
  difficulty: string;
  soundKey: string;
  triggerAtMillis: number;
  /** Set while a late or snoozed ring is pending: the time it was first due. */
  ringScheduledForMillis?: number;
  snoozeCount?: number;
  isTest?: boolean;
  /** Whether Android really holds it, rather than it only being in the module's list. */
  armed: boolean;
};

export const SOUND_TEST_PREFIX = 'wake-sound-test-';

/** The next moment a plan rings, or null if it never will again. */
export function nextRing(plan: Pick<SchedulablePlan, 'scheduleType' | 'scheduledDate' | 'time' | 'weekdays'>, now = new Date()): Date | null {
  const minutes = minutesOf(plan.time);
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;

  if (plan.scheduleType === 'once') {
    const [year, month, day] = (plan.scheduledDate ?? '').split('-').map(Number);
    if (!year || !month || !day) return null;
    const at = new Date(year, month - 1, day, hour, minute, 0, 0);
    return at.getTime() > now.getTime() ? at : null;
  }

  for (let offset = 0; offset <= 7; offset += 1) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, minute, 0, 0);
    if (at.getTime() <= now.getTime()) continue;
    if (plan.scheduleType === 'daily' || plan.weekdays.includes(at.getDay())) return at;
  }
  return null;
}

function sameDays(left: number[], right: number[]) {
  return [...left].sort().join() === [...right].sort().join();
}

/**
 * Whether Android will ring at the right instant, not only with the right settings.
 *
 * It will not if the time zone or the date changed while the app could not hear about it:
 * the alarm then reads as another hour on this phone's clock, or is a day or a year late.
 */
function onTime(alarm: ArmedAlarm, plan: SchedulablePlan, now: Date) {
  if (alarm.ringScheduledForMillis) return true;
  const at = new Date(alarm.triggerAtMillis);
  if (at.getHours() !== alarm.hour || at.getMinutes() !== alarm.minute) return false;
  const next = nextRing(plan, now)?.getTime() ?? 0;
  // A ring due within the hour that Android has already moved past is one that just rang,
  // on a clock that then stepped back. Setting it again would ring twice.
  return at.getTime() <= next || next - now.getTime() < 60 * 60_000;
}

function matches(alarm: ArmedAlarm, plan: SchedulablePlan, now: Date) {
  return (
    onTime(alarm, plan, now) &&
    alarm.recurrence === plan.scheduleType &&
    alarm.hour * 60 + alarm.minute === minutesOf(plan.time) &&
    (plan.scheduleType !== 'weekly' || sameDays(alarm.weekdays ?? [], plan.weekdays)) &&
    (plan.scheduleType !== 'once' || alarm.localDate === plan.scheduledDate) &&
    alarm.difficulty === plan.difficulty &&
    alarm.soundKey === plan.soundKey
  );
}

/**
 * Whether the server switched off a one-time alarm that this phone has still to ring.
 *
 * After a flight west, 7:00 passes in the zone the server knows hours before it comes
 * round on this phone. Switching an alarm off here takes it out of Android, so one Android
 * still holds, unchanged, was not switched off by anyone holding this phone.
 */
export function stillToRingHere(plan: SchedulablePlan, alarms: ArmedAlarm[], now = new Date()): boolean {
  if (plan.status === 'Active' || plan.scheduleType !== 'once' || !nextRing(plan, now)) return false;
  const held = alarms.find((alarm) => alarm.alarmId === plan.id);
  return Boolean(held?.armed && matches(held, plan, now));
}

export type AlarmChanges = {
  /** Plans to hand to Android, because it does not hold them or holds an older version. */
  arm: string[];
  /** Alarms Android holds that no active plan asks for. */
  cancel: string[];
  /** Active plans already right on this phone. */
  ready: string[];
  /** Active one-time plans whose date has gone by. */
  past: string[];
};

/** Compares the saved plans with what Android holds and says what has to change. */
export function alarmChanges(
  plans: SchedulablePlan[],
  alarms: ArmedAlarm[],
  ringingIds: string[],
  now = new Date(),
): AlarmChanges {
  const changes: AlarmChanges = { arm: [], cancel: [], ready: [], past: [] };
  const ringing = new Set(ringingIds);
  const active = plans.filter((plan) => plan.status === 'Active');
  const activeIds = new Set(active.map((plan) => plan.id));
  // A snooze is a promise to ring again in a few minutes. Replacing it with tomorrow's
  // alarm, or dropping it, would let the person sleep through.
  const snoozed = new Set(alarms.filter((alarm) => alarm.armed && (alarm.snoozeCount ?? 0) > 0).map((alarm) => alarm.alarmId));

  for (const alarm of alarms) {
    if (alarm.isTest || alarm.alarmId.startsWith(SOUND_TEST_PREFIX)) continue;
    if (activeIds.has(alarm.alarmId) || ringing.has(alarm.alarmId) || snoozed.has(alarm.alarmId)) continue;
    changes.cancel.push(alarm.alarmId);
  }

  for (const plan of active) {
    const held = alarms.find((alarm) => alarm.alarmId === plan.id);
    if (ringing.has(plan.id) || snoozed.has(plan.id) || (held?.armed && matches(held, plan, now))) changes.ready.push(plan.id);
    else if (nextRing(plan, now)) changes.arm.push(plan.id);
    else changes.past.push(plan.id);
  }
  return changes;
}

/** Whether a message is about something Android has to allow, so "Review permissions" helps. */
export function isPermissionProblem(message: string | null | undefined): boolean {
  return /permission|exact-alarm|precise-alarm/i.test(message ?? '');
}
