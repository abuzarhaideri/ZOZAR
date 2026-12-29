import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';

import { createApp } from '@/app';
import { resetSigningKeyCache } from '@/auth/tokens';
import { closeDatabase, getDatabase, schema } from '@/db/client';
import { answerDeadline } from '@/domain/schedule';
import { escalateMissedWakes } from '@/worker/tasks';

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const MINUTE = 60_000;

describe('answering in time', () => {
  const scheduledFor = new Date('2026-12-25T07:00:00Z');

  it('allows the grace period after the ring', () => {
    expect(answerDeadline({ scheduledFor, triggeredAt: null, graceMinutes: 10 })).toEqual(new Date('2026-12-25T07:10:00Z'));
  });

  it('starts the grace period again after a snooze', () => {
    const triggeredAt = new Date('2026-12-25T07:02:00Z');
    expect(answerDeadline({ scheduledFor, triggeredAt, graceMinutes: 10 })).toEqual(new Date('2026-12-25T07:17:00Z'));
  });
});

suite('missed wakes', () => {
  const app = createApp();

  async function request(path: string, token?: string, method = 'GET', body?: unknown) {
    const response = await app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  async function signUp(name: string) {
    const { body } = await request('/auth/sign-up', undefined, 'POST', {
      email: `${name}@example.com`,
      password: 'a-sufficiently-long-password',
      displayName: name,
      timezone: 'UTC',
    });
    return body.accessToken as string;
  }

  /** `from` invites `to`, who accepts. */
  async function connect(from: string, to: string, toName: string) {
    const { body } = await request('/v1/connections', from, 'POST', { email: `${toName}@example.com` });
    await request(`/v1/connections/${body.connection.id}/respond`, to, 'POST', { accept: true });
    return body.connection.id as string;
  }

  const plan = (token: string, connectionId: string | null) =>
    request('/v1/wake-plans', token, 'POST', { scheduleType: 'daily', localTime: '06:30', timezone: 'UTC', connectionId });

  /** An alarm that rang `minutesAgo` minutes ago, unanswered, after the sweep has run. */
  async function sleepThrough(planId: string, minutesAgo = 30) {
    const scheduledFor = new Date(Date.now() - minutesAgo * MINUTE);
    await getDatabase().update(schema.wakeOccurrences).set({ scheduledFor }).where(eq(schema.wakeOccurrences.wakePlanId, planId));
    await escalateMissedWakes();
    return scheduledFor;
  }

  const seenBy = async (token: string) => (await request('/v1/missed-wakes', token)).body.missedWakes;

  let asha = '';
  let ravi = '';
  let nosy = '';
  let connectionId = '';
  let planId = '';

  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret-value-that-is-long-enough-32';
    resetSigningKeyCache();
  });

  beforeEach(async () => {
    await getDatabase().execute(sql`truncate table ${schema.users} cascade`);
    asha = await signUp('asha');
    ravi = await signUp('ravi');
    nosy = await signUp('nosy');
    connectionId = await connect(asha, ravi, 'ravi');
    planId = (await plan(asha, connectionId)).body.wakePlan.id;
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('shows the trusted person, and nobody else', async () => {
    const scheduledFor = await sleepThrough(planId);

    expect(await seenBy(ravi)).toEqual([
      expect.objectContaining({
        connectionId,
        sleeperName: 'asha',
        scheduledFor: scheduledFor.toISOString(),
        confirmedAt: null,
        answeredInTime: false,
      }),
    ]);
    expect(await seenBy(asha)).toEqual([]);
    expect(await seenBy(nosy)).toEqual([]);
    expect((await request('/v1/missed-wakes')).status).toBe(401);
  });

  it('is empty when the alarm was answered', async () => {
    const scheduledFor = new Date(Date.now() - 30 * MINUTE);
    await getDatabase().update(schema.wakeOccurrences).set({ scheduledFor }).where(eq(schema.wakeOccurrences.wakePlanId, planId));
    await request(`/v1/wake-plans/${planId}/confirm-ring`, asha, 'POST', { scheduledFor, at: scheduledFor });
    await escalateMissedWakes();
    expect(await seenBy(ravi)).toEqual([]);
  });

  it('says so once they get up late', async () => {
    const scheduledFor = await sleepThrough(planId);
    const at = new Date(scheduledFor.getTime() + 24 * MINUTE);
    await request(`/v1/wake-plans/${planId}/confirm-ring`, asha, 'POST', { scheduledFor, at });
    expect(await seenBy(ravi)).toMatchObject([{ confirmedAt: at.toISOString(), answeredInTime: false }]);
  });

  it('says they were up in time when only their phone was late', async () => {
    const scheduledFor = await sleepThrough(planId);
    const at = new Date(scheduledFor.getTime() + 2 * MINUTE);
    await request(`/v1/wake-plans/${planId}/confirm-ring`, asha, 'POST', { scheduledFor, at });
    expect(await seenBy(ravi)).toMatchObject([{ confirmedAt: at.toISOString(), answeredInTime: true }]);
  });

  it('counts a snooze that was only reported afterwards', async () => {
    const scheduledFor = await sleepThrough(planId);
    const after = (minutes: number) => new Date(scheduledFor.getTime() + minutes * MINUTE);
    await request(`/v1/wake-plans/${planId}/snooze-ring`, asha, 'POST', { scheduledFor, at: after(4) });
    expect(await seenBy(ravi)).toMatchObject([{ confirmedAt: null }]);
    await request(`/v1/wake-plans/${planId}/confirm-ring`, asha, 'POST', { scheduledFor, at: after(11) });
    expect(await seenBy(ravi)).toMatchObject([{ answeredInTime: true }]);
  });

  it('works for a trusted person who sent the invitation', async () => {
    const id = await connect(nosy, asha, 'asha');
    const second = (await plan(asha, id)).body.wakePlan.id;
    await sleepThrough(second);
    expect(await seenBy(nosy)).toMatchObject([{ sleeperName: 'asha', connectionId: id }]);
    expect(await seenBy(ravi)).toEqual([]);
  });

  it('stays with whoever was protecting that morning', async () => {
    await sleepThrough(planId);
    const later = await connect(asha, nosy, 'nosy');
    await request(`/v1/wake-plans/${planId}`, asha, 'PATCH', { connectionId: later });
    expect(await seenBy(nosy)).toEqual([]);
    expect(await seenBy(ravi)).toHaveLength(1);
  });

  it.each(['asha', 'ravi'] as const)('ends as soon as %s ends the connection', async (who) => {
    await sleepThrough(planId);
    await request(`/v1/connections/${connectionId}`, who === 'asha' ? asha : ravi, 'DELETE');
    expect(await seenBy(ravi)).toEqual([]);
  });

  it('drops off after a day, and when the alarm is deleted', async () => {
    await sleepThrough(planId, 25 * 60);
    expect(await seenBy(ravi)).toEqual([]);

    const second = (await plan(asha, connectionId)).body.wakePlan.id;
    await sleepThrough(second);
    expect(await seenBy(ravi)).toHaveLength(1);
    await request(`/v1/wake-plans/${second}`, asha, 'DELETE');
    expect(await seenBy(ravi)).toEqual([]);
  });

  describe('choosing who protects an alarm', () => {
    it('refuses a connection between two other people', async () => {
      expect((await plan(nosy, connectionId)).status).toBe(404);
      const own = (await plan(nosy, null)).body.wakePlan.id;
      expect((await request(`/v1/wake-plans/${own}`, nosy, 'PATCH', { connectionId })).status).toBe(404);
    });

    it('refuses an invitation nobody has accepted, and one that ended', async () => {
      const { body } = await request('/v1/connections', asha, 'POST', { email: 'nosy@example.com' });
      expect((await plan(asha, body.connection.id)).status).toBe(409);
      await request(`/v1/connections/${connectionId}`, ravi, 'DELETE');
      expect((await request(`/v1/wake-plans/${planId}`, asha, 'PATCH', { connectionId })).status).toBe(409);
      // Letting go of someone is always allowed.
      expect((await request(`/v1/wake-plans/${planId}`, asha, 'PATCH', { connectionId: null })).status).toBe(200);
    });

    it('never alerts a stranger, even from a plan stored before this rule', async () => {
      const own = (await plan(nosy, null)).body.wakePlan.id;
      await getDatabase().update(schema.wakePlans).set({ connectionId }).where(eq(schema.wakePlans.id, own));
      await sleepThrough(own);
      expect(await getDatabase().select().from(schema.notificationJobs)).toHaveLength(0);
    });
  });
});
