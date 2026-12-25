// What a trusted person reads about a missed alarm. Run with `npm run test:alarms`.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const load = createRequire(import.meta.url);
const built = '../node_modules/.cache/zozar-tests';
const { describeMissedWake, invitationMessage } = load(`${built}/missed-wakes.js`);
const { displayTime } = load(`${built}/time.js`);

const at = (hour, minute, day = 8) => new Date(2026, 0, day, hour, minute);
const now = at(9, 0);
const wake = (over = {}) => ({
  id: 'w1', memberId: 'm1', name: 'Asha', scheduledFor: at(7, 0).toISOString(), confirmedAt: null, answeredInTime: false, ...over,
});

test('no answer is never called asleep: the phone may only be offline', () => {
  const { title, detail } = describeMissedWake(wake(), now);
  assert.equal(title, 'Asha has not answered an alarm');
  assert.ok(detail.startsWith(`No answer to the ${displayTime('7:00')} alarm.`), detail);
  assert.match(detail, /may be asleep, or their phone may be offline/);
});

test('an alarm from the day before says so', () => {
  const { detail } = describeMissedWake(wake({ scheduledFor: at(23, 30, 7).toISOString() }), now);
  assert.ok(detail.startsWith(`No answer to yesterday’s ${displayTime('23:30')} alarm.`), detail);
});

test('getting up late, and being up in time on a phone that reported late, read differently', () => {
  const late = describeMissedWake(wake({ confirmedAt: at(7, 24).toISOString() }), now);
  assert.equal(late.title, 'Asha is up');
  assert.equal(late.detail, `Answered the ${displayTime('7:00')} alarm at ${displayTime('7:24')}.`);

  const inTime = describeMissedWake(wake({ confirmedAt: at(7, 2).toISOString(), answeredInTime: true }), now);
  assert.equal(inTime.title, 'Asha was up in time');
  assert.match(inTime.detail, /phone was late to report it/);
});

test('the invitation names the email they have to use', () => {
  assert.match(invitationMessage('asha@example.com'), /asha@example\.com/);
});
