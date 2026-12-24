import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { getDatabase, schema } from '@/db/client';
import { canSeeMissedWake } from '@/domain/authz';
import { answerDeadline } from '@/domain/schedule';
import type { AppEnv } from '@/lib/http';
import { acceptedCircle } from '@/lib/circle';
import { session } from '@/lib/resources';

export const missedWakeRoutes = new Hono<AppEnv>();

/** Long enough to cover a night and the day after it. An older one is no longer something
 * to check on. */
const VISIBLE_HOURS = 24;

/**
 * The wakes this person was asked to look out for and that went unanswered.
 *
 * There is no push provider, so this list is how a trusted person finds out: the app reads
 * it when it opens. It is built from the jobs the escalation sweep writes, because a job
 * records who was protecting the alarm on that morning. The plan only knows who protects it
 * now, and must not show an old miss to somebody added later.
 */
missedWakeRoutes.get('/', async (c) => {
  const current = session(c);
  const database = getDatabase();

  const rows = await database
    .select({
      id: schema.wakeOccurrences.id,
      alertedId: schema.notificationJobs.userId,
      sleeperId: schema.wakeOccurrences.userId,
      sleeperName: schema.users.displayName,
      scheduledFor: schema.wakeOccurrences.scheduledFor,
      triggeredAt: schema.wakeOccurrences.triggeredAt,
      graceMinutes: schema.wakeOccurrences.graceMinutes,
      confirmedAt: schema.wakeOccurrences.confirmedAt,
    })
    .from(schema.notificationJobs)
    // Deleting the alarm deletes its occurrences, which also takes it off this list: the
    // person who deleted it is plainly awake.
    .innerJoin(
      schema.wakeOccurrences,
      sql`${schema.wakeOccurrences.id}::text = ${schema.notificationJobs.payload}->>'occurrenceId'`,
    )
    .innerJoin(schema.users, eq(schema.users.id, schema.wakeOccurrences.userId))
    .where(
      and(
        eq(schema.notificationJobs.userId, current.userId),
        eq(schema.notificationJobs.kind, 'missed_wake'),
        gt(schema.wakeOccurrences.scheduledFor, sql`now() - make_interval(hours => ${VISIBLE_HOURS}::int)`),
      ),
    )
    .orderBy(desc(schema.wakeOccurrences.scheduledFor))
    .limit(20);

  if (rows.length === 0) return c.json({ missedWakes: [] });

  const circle = await acceptedCircle(database, current.userId);
  return c.json({
    missedWakes: rows
      .filter((row) => canSeeMissedWake(current, row, circle.has(row.sleeperId)).allowed)
      .map((row) => ({
        id: row.id,
        connectionId: circle.get(row.sleeperId),
        sleeperName: row.sleeperName,
        scheduledFor: row.scheduledFor,
        confirmedAt: row.confirmedAt,
        // Someone who answered in time on a phone with no signal looks missed until the
        // phone reconnects. The app has to be able to say they were up after all.
        answeredInTime: row.confirmedAt !== null && row.confirmedAt <= answerDeadline(row),
      })),
  });
});
