import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';

import { getDatabase, schema, type Database } from '@/db/client';
import { isUniqueViolation } from '@/db/errors';
import {
  canReadConnection,
  canRespondToConnection,
  canRevokeConnection,
  canonicalPair,
  type ConnectionRow,
} from '@/domain/authz';
import { apiError, badRequest, conflict, enforce, notFound, parseBody, emailSchema, type AppEnv } from '@/lib/http';
import { session, uuidParam } from '@/lib/resources';

export const connectionRoutes = new Hono<AppEnv>();

const COLUMNS = {
  id: schema.connections.id,
  requesterId: schema.connections.requesterId,
  recipientId: schema.connections.recipientId,
  requesterEmail: schema.connections.requesterEmail,
  recipientEmail: schema.connections.recipientEmail,
  requesterDisplayName: schema.connections.requesterDisplayName,
  recipientDisplayName: schema.connections.recipientDisplayName,
  status: schema.connections.status,
  createdAt: schema.connections.createdAt,
  updatedAt: schema.connections.updatedAt,
} as const;

/**
 * A connection is visible to the requester, to a resolved recipient, and to someone whose
 * email it was addressed to before they had an account. That last case is what lets an
 * invite appear on the People screen for a user who signed up after being invited.
 */
function visibleTo(userId: string, email: string) {
  return or(
    eq(schema.connections.requesterId, userId),
    eq(schema.connections.recipientId, userId),
    and(isNull(schema.connections.recipientId), eq(sql`lower(${schema.connections.recipientEmail})`, email)),
  );
}

async function loadConnection(database: Database, id: string) {
  const [found] = await database.select(COLUMNS).from(schema.connections).where(eq(schema.connections.id, id)).limit(1);
  return found;
}

type LoadedConnection = NonNullable<Awaited<ReturnType<typeof loadConnection>>>;

/**
 * A connection as one of its two people may see it.
 *
 * Until an invitation is accepted, whoever sent it learns only whether it was answered,
 * and nothing about the person behind the email address they typed. Returning the
 * account's id or name would let anyone find out who is behind an address, and whether it
 * has an account at all, by inviting it.
 *
 * The app also needs to know which side it is on, to tell "waiting on them" from "waiting
 * on you", and that cannot be read from the row without the session.
 */
function present(row: LoadedConnection, userId: string) {
  const outgoing = row.requesterId === userId;
  const hidden = outgoing && row.status !== 'accepted';
  return {
    ...row,
    ...(hidden && { recipientId: null, recipientDisplayName: null }),
    relationship: outgoing ? ('outgoing' as const) : ('incoming' as const),
  };
}

/** Narrows a loaded row to the shape the authz rules take, so the rules cannot drift from
 * the columns they reason about. */
function forAuthz(row: { requesterId: string; recipientId: string | null; recipientEmail: string; status: ConnectionRow['status'] }): ConnectionRow {
  return {
    requesterId: row.requesterId,
    recipientId: row.recipientId,
    recipientEmail: row.recipientEmail,
    status: row.status,
  };
}

connectionRoutes.get('/', async (c) => {
  const current = session(c);
  const database = getDatabase();
  const rows = await database
    .select(COLUMNS)
    .from(schema.connections)
    .where(visibleTo(current.userId, current.email.toLowerCase()));

  /**
   * Each accepted connection carries its conversation's id.
   *
   * The app navigates to a chat by connection — the People list is what the user taps —
   * while the chat API is keyed on the thread. Resolving that here rather than in the
   * client means the mapping lives next to the rule that creates the thread, and a
   * deep link into a conversation does not depend on the People screen having loaded
   * first to populate a lookup.
   */
  const counterparts = rows
    .filter((row) => row.status === 'accepted' && row.recipientId)
    .map((row) => (row.requesterId === current.userId ? row.recipientId! : row.requesterId));

  const threadsByCounterpart = new Map<string, string>();
  if (counterparts.length > 0) {
    const threads = await database
      .select({
        id: schema.chatThreads.id,
        participantA: schema.chatThreads.participantA,
        participantB: schema.chatThreads.participantB,
      })
      .from(schema.chatThreads)
      .where(
        or(
          and(
            eq(schema.chatThreads.participantA, current.userId),
            inArray(schema.chatThreads.participantB, counterparts),
          ),
          and(
            eq(schema.chatThreads.participantB, current.userId),
            inArray(schema.chatThreads.participantA, counterparts),
          ),
        ),
      );

    for (const thread of threads) {
      const other = thread.participantA === current.userId ? thread.participantB : thread.participantA;
      threadsByCounterpart.set(other, thread.id);
    }
  }

  const connections = rows.map((row) => {
    const other = row.requesterId === current.userId ? row.recipientId : row.requesterId;
    return {
      ...present(row, current.userId),
      threadId: (other && threadsByCounterpart.get(other)) ?? null,
    };
  });

  return c.json({ connections });
});

connectionRoutes.post('/', async (c) => {
  const current = session(c);
  const body = await parseBody(c, z.object({ email: emailSchema }));
  const database = getDatabase();

  if (body.email === current.email.toLowerCase()) {
    throw badRequest('You cannot invite yourself.');
  }

  const [me] = await database
    .select({ displayName: schema.users.displayName, email: schema.users.email })
    .from(schema.users)
    .where(eq(schema.users.id, current.userId))
    .limit(1);
  if (!me) throw notFound('Your account no longer exists.');

  // One accepted connection already works both ways. A second would list the same person
  // twice, and removing one of them would look like it had ended both.
  const [already] = await database
    .select({ id: schema.connections.id })
    .from(schema.connections)
    .where(
      and(
        eq(schema.connections.status, 'accepted'),
        eq(schema.connections.recipientId, current.userId),
        eq(sql`lower(${schema.connections.requesterEmail})`, body.email),
      ),
    )
    .limit(1);
  if (already) throw conflict('That person is already in your circle.');

  // The invitee is not looked up. The invitation is addressed to the email and is claimed
  // by whoever holds that account when they answer it, so an address with an account and
  // one without are treated, and answered, exactly alike.
  try {
    const [created] = await database
      .insert(schema.connections)
      .values({
        requesterId: current.userId,
        requesterEmail: me.email,
        recipientEmail: body.email,
        requesterDisplayName: me.displayName,
      })
      .returning(COLUMNS);
    return c.json({ connection: present(created!, current.userId) }, 201);
  } catch (error) {
    // The unique index on (requester_id, lower(recipient_email)) is what decides this,
    // rather than a prior lookup, so two concurrent invites cannot both succeed.
    if (!isUniqueViolation(error, 'connections_requester_recipient_key')) throw error;
  }

  // One row per pair of people, so inviting someone again after they declined or were
  // removed reopens that row. It starts over completely: they have to say yes again.
  const [reopened] = await database
    .update(schema.connections)
    .set({
      status: 'pending',
      recipientId: null,
      recipientDisplayName: null,
      requesterEmail: me.email,
      requesterDisplayName: me.displayName,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.connections.requesterId, current.userId),
        eq(sql`lower(${schema.connections.recipientEmail})`, body.email),
        inArray(schema.connections.status, ['declined', 'revoked']),
      ),
    )
    .returning(COLUMNS);
  if (!reopened) throw conflict('You have already invited that person.');
  return c.json({ connection: present(reopened, current.userId) }, 201);
});

/**
 * Accept or decline an invitation.
 *
 * Accepting also opens the chat thread, in the same transaction as the status change: a
 * connection that is accepted but has no thread would leave the People screen offering a
 * conversation that 404s.
 */
connectionRoutes.post('/:id/respond', async (c) => {
  const id = uuidParam(c);
  const current = session(c);
  const database = getDatabase();
  const body = await parseBody(c, z.object({ accept: z.boolean() }));

  const existing = await loadConnection(database, id);
  enforce(canRespondToConnection(current, existing ? forAuthz(existing) : null));
  if (!existing) throw notFound();

  const [me] = await database
    .select({ displayName: schema.users.displayName })
    .from(schema.users)
    .where(eq(schema.users.id, current.userId))
    .limit(1);

  const updated = await database.transaction(async (tx) => {
    const [row] = await tx
      .update(schema.connections)
      .set({
        status: body.accept ? 'accepted' : 'declined',
        // Claim the invite for this account if it was only addressed by email.
        recipientId: existing.recipientId ?? current.userId,
        recipientDisplayName: me?.displayName ?? existing.recipientDisplayName,
        updatedAt: new Date(),
      })
      // Re-check the status in the UPDATE so two concurrent responses cannot both apply.
      .where(and(eq(schema.connections.id, id), eq(schema.connections.status, 'pending')))
      .returning(COLUMNS);

    if (!row) return null;

    if (body.accept) {
      // If they had each invited the other, this one answer settles both.
      await tx
        .update(schema.connections)
        .set({ status: 'revoked', updatedAt: new Date() })
        .where(
          and(
            eq(schema.connections.requesterId, current.userId),
            eq(sql`lower(${schema.connections.recipientEmail})`, row.requesterEmail.toLowerCase()),
            eq(schema.connections.status, 'pending'),
          ),
        );

      const pair = canonicalPair(row.requesterId, current.userId);
      await tx
        .insert(schema.chatThreads)
        .values(pair)
        // One thread per pair. A second accepted connection between the same two people,
        // in either direction, reuses the conversation they already have.
        .onConflictDoNothing({
          target: [schema.chatThreads.participantA, schema.chatThreads.participantB],
        });
    }

    return row;
  });

  if (!updated) throw conflict('This invitation was already answered.');

  return c.json({ connection: present(updated, current.userId) });
});

/**
 * Either party may walk away. The thread and its messages are left in place, so neither
 * person silently loses their history because the other revoked.
 *
 * Removing someone ends everything between the two, not only the row that was tapped. They
 * may each have invited the other, and a second row left standing would let the person who
 * was removed go on seeing and writing. Cancelling an unanswered invitation ends only that.
 */
connectionRoutes.delete('/:id', async (c) => {
  const id = uuidParam(c);
  const current = session(c);
  const database = getDatabase();

  const existing = await loadConnection(database, id);
  enforce(canRevokeConnection(current, existing ? forAuthz(existing) : null));

  if (!existing) throw notFound();

  const invited = (requesterId: string, recipientId: string, recipientEmail: string) =>
    and(
      eq(schema.connections.requesterId, requesterId),
      or(
        eq(schema.connections.recipientId, recipientId),
        eq(sql`lower(${schema.connections.recipientEmail})`, recipientEmail.toLowerCase()),
      ),
    );
  const everythingBetweenThem =
    existing.status === 'accepted' && existing.recipientId
      ? or(
          invited(existing.requesterId, existing.recipientId, existing.recipientEmail),
          invited(existing.recipientId, existing.requesterId, existing.requesterEmail),
        )
      : undefined;

  await database.transaction(async (tx) => {
    const ended = await tx
      .update(schema.connections)
      .set({ status: 'revoked', updatedAt: new Date() })
      .where(
        and(
          or(eq(schema.connections.id, id), everythingBetweenThem),
          inArray(schema.connections.status, ['pending', 'accepted']),
        ),
      )
      .returning({ id: schema.connections.id });
    if (ended.length === 0) return;

    // Any wake plan that named this person as its trusted contact no longer has one. Leaving
    // the reference would let the app keep promising protection that cannot be delivered.
    await tx
      .update(schema.wakePlans)
      .set({ connectionId: null, updatedAt: new Date() })
      .where(inArray(schema.wakePlans.connectionId, ended.map((row) => row.id)));
  });

  return c.body(null, 204);
});

connectionRoutes.get('/:id', async (c) => {
  const id = uuidParam(c);
  const current = session(c);
  const existing = await loadConnection(getDatabase(), id);
  enforce(canReadConnection(current, existing ? forAuthz(existing) : null));
  if (!existing) throw apiError(404, 'not_found', 'Connection does not exist.');
  return c.json({ connection: present(existing, current.userId) });
});
