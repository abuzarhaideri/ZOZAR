// The rules that decide which alarms this phone holds. Run with `npm run test:alarms`.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const load = createRequire(import.meta.url);
const built = '../node_modules/.cache/zozar-tests';
const { alarmChanges, isPermissionProblem, nextRing, stillToRingHere } = load(`${built}/alarm-schedule.js`);
const { minutesOf } = load(`${built}/time.js`);

const now = new Date(2026, 0, 7, 22, 0); // a Wednesday evening
const plan = (over = {}) => ({
  id: 'p1', time: '7:00 AM', status: 'Active', scheduleType: 'daily', scheduledDate: null, weekdays: [],
  difficulty: 'Medium', soundKey: 'bright-rise', ...over,
});
const alarm = (over = {}) => ({
  alarmId: 'p1', recurrence: 'daily', hour: 7, minute: 0, weekdays: [], localDate: null,
  difficulty: 'Medium', soundKey: 'bright-rise', snoozeCount: 0, isTest: false, armed: true,
  triggerAtMillis: new Date(2026, 0, 8, over.hour ?? 7, over.minute ?? 0).getTime(), ...over,
});
const only = (key, ids) => ({ arm: [], cancel: [], ready: [], past: [], [key]: ids });

test('reads the server and editor forms of a time', () => {
  assert.equal(minutesOf('2:30 PM'), 870);
  assert.equal(minutesOf('14:30'), 870);
  assert.equal(minutesOf('12:05 AM'), 5);
  assert.equal(minutesOf('12:05 PM'), 725);
  assert.equal(minutesOf('7:00 am'), 420);
  assert.equal(minutesOf('nonsense'), 0);
});

test('finds the next ring', () => {
  assert.deepEqual(nextRing(plan(), now), new Date(2026, 0, 8, 7, 0));
  assert.deepEqual(nextRing(plan({ time: '11:00 PM' }), now), new Date(2026, 0, 7, 23, 0));
  assert.deepEqual(nextRing(plan({ scheduleType: 'weekly', weekdays: [1] }), now), new Date(2026, 0, 12, 7, 0));
  // Only today's weekday, and today's time has gone: a week from now, not never.
  assert.deepEqual(nextRing(plan({ scheduleType: 'weekly', weekdays: [3] }), now), new Date(2026, 0, 14, 7, 0));
  assert.deepEqual(nextRing(plan({ scheduleType: 'once', scheduledDate: '2026-01-09' }), now), new Date(2026, 0, 9, 7, 0));
  assert.equal(nextRing(plan({ scheduleType: 'once', scheduledDate: '2026-01-07' }), now), null);
  assert.equal(nextRing(plan({ scheduleType: 'weekly', weekdays: [] }), now), null);
});

test('arms what Android does not hold', () => {
  assert.deepEqual(alarmChanges([plan()], [], [], now), only('arm', ['p1']));
  // In our list but dropped by Android, as after a force-stop.
  assert.deepEqual(alarmChanges([plan()], [alarm({ armed: false })], [], now), only('arm', ['p1']));
});

test('leaves a correct alarm alone and replaces an outdated one', () => {
  assert.deepEqual(alarmChanges([plan()], [alarm()], [], now), only('ready', ['p1']));
  for (const old of [{ hour: 19 }, { minute: 5 }, { difficulty: 'Easy' }, { soundKey: 'default' }, { recurrence: 'weekly', weekdays: [1] }]) {
    assert.deepEqual(alarmChanges([plan()], [alarm(old)], [], now), only('arm', ['p1']));
  }
  const weekly = plan({ scheduleType: 'weekly', weekdays: [5, 1] });
  assert.deepEqual(alarmChanges([weekly], [alarm({ recurrence: 'weekly', weekdays: [1, 5] })], [], now), only('ready', ['p1']));
  const once = plan({ scheduleType: 'once', scheduledDate: '2026-01-09' });
  assert.deepEqual(alarmChanges([once], [alarm({ recurrence: 'once', localDate: '2026-01-08' })], [], now), only('arm', ['p1']));
});

test('replaces an alarm still set for the last time zone', () => {
  const elsewhere = new Date(2026, 0, 8, 10, 0).getTime();
  assert.deepEqual(alarmChanges([plan()], [alarm({ triggerAtMillis: elsewhere })], [], now), only('arm', ['p1']));
  // Left a year ahead by a date that was set forward and back.
  assert.deepEqual(alarmChanges([plan()], [alarm({ triggerAtMillis: new Date(2027, 0, 8, 7, 0).getTime() })], [], now), only('arm', ['p1']));
  // Rang a moment ago, then the clock stepped back a minute: tomorrow is right.
  const justRang = new Date(2026, 0, 8, 6, 59);
  assert.deepEqual(alarmChanges([plan()], [alarm({ triggerAtMillis: new Date(2026, 0, 9, 7, 0).getTime() })], [], justRang), only('ready', ['p1']));
  // A late ring is off the hour on purpose.
  assert.deepEqual(alarmChanges([plan()], [alarm({ triggerAtMillis: elsewhere, ringScheduledForMillis: 1 })], [], now), only('ready', ['p1']));
});

test('removes alarms no active plan asks for', () => {
  assert.deepEqual(alarmChanges([], [alarm()], [], now), only('cancel', ['p1']));
  assert.deepEqual(alarmChanges([plan({ status: 'Paused' })], [alarm()], [], now), only('cancel', ['p1']));
});

test('never touches an alarm that is ringing or snoozed', () => {
  for (const plans of [[], [plan({ time: '9:00 AM' })]]) {
    const ready = plans.map((item) => item.id);
    assert.deepEqual(alarmChanges(plans, [alarm()], ['p1'], now), only('ready', ready));
    assert.deepEqual(alarmChanges(plans, [alarm({ snoozeCount: 1 })], [], now), only('ready', ready));
  }
});

test('leaves sound checks alone', () => {
  assert.deepEqual(alarmChanges([], [alarm({ alarmId: 'x', isTest: true }), alarm({ alarmId: 'wake-sound-test-p1-1' })], [], now), only('cancel', []));
});

test('reports a one-time alarm whose date has gone', () => {
  const past = plan({ scheduleType: 'once', scheduledDate: '2026-01-06' });
  assert.deepEqual(alarmChanges([past], [], [], now), only('past', ['p1']));
});

test('offers permissions only for permission problems', () => {
  assert.ok(isPermissionProblem('Review Android wake permissions before turning this alarm on.'));
  assert.ok(isPermissionProblem('Android precise-alarm access is not enabled.'));
  assert.ok(!isPermissionProblem('Could not reach ZO-ZAR. Check your connection.'));
  assert.ok(!isPermissionProblem(null));
});

test('a one-time alarm the server gave up on in another zone still rings here', () => {
  const once = { scheduleType: 'once', scheduledDate: '2026-01-08', status: 'Paused' };
  const held = alarm({ recurrence: 'once', localDate: '2026-01-08' });
  assert.equal(stillToRingHere(plan(once), [held], now), true);
  // Switched off on this phone, moved elsewhere, already over, or not a one-time alarm.
  assert.equal(stillToRingHere(plan(once), [], now), false);
  assert.equal(stillToRingHere(plan(once), [{ ...held, armed: false }], now), false);
  assert.equal(stillToRingHere(plan({ ...once, scheduledDate: '2026-01-09' }), [held], now), false);
  assert.equal(stillToRingHere(plan(once), [held], new Date(2026, 0, 8, 7, 1)), false);
  assert.equal(stillToRingHere(plan({ status: 'Paused' }), [alarm()], now), false);
});
