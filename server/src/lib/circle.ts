import { and, eq, or } from 'drizzle-orm';

import { schema, type Database } from '@/db/client';

/**
 * Everyone this person has an accepted connection with, mapped to that connection's id.
 *
 * One pair may still have two rows, from when each could accept the other's invitation.
 * Either one names the relationship, so the oldest is kept to make the answer the same
 * every time.
 */
export async function acceptedCircle(database: Database, userId: string): Promise<Map<string, string>> {
  const rows = await database
    .select({
      id: schema.connections.id,
      requesterId: schema.connections.requesterId,
      recipientId: schema.connections.recipientId,
    })
    .from(schema.connections)
    .where(
      and(
        eq(schema.connections.status, 'accepted'),
        or(eq(schema.connections.requesterId, userId), eq(schema.connections.recipientId, userId)),
      ),
    )
    .orderBy(schema.connections.createdAt, schema.connections.id);

  const circle = new Map<string, string>();
  for (const row of rows) {
    const other = row.requesterId === userId ? row.recipientId : row.requesterId;
    if (other && !circle.has(other)) circle.set(other, row.id);
  }
  return circle;
}
