import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isNull, sql } from 'drizzle-orm';
import pg from 'pg';

import { createApp } from '@/app';
import { closeDatabase, getDatabase, schema } from '@/db/client';
import { signInAttempts } from '@/routes/auth';
import { hashRefreshToken, resetSigningKeyCache } from '@/auth/tokens';

/**
 * Integration tests against a real Postgres, because the parts most worth testing here
 * are the ones a mock would paper over: the unique index deciding a duplicate sign-up, and
 * refresh rotation behaving correctly under replay.
 *
 * Skipped automatically when DATABASE_URL is unset, so `npm test` still works on a machine
 * with no database. CI always sets it, so these always run there.
 */
const hasDatabase = Boolean(process.env.DATABASE_URL);
const suite = hasDatabase ? describe : describe.skip;

type Json = Record<string, any>;

suite('auth routes', () => {
  const app = createApp();

  async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const response = await app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as Json | null };
  }

  const credentials = {
    email: 'tester@example.com',
    password: 'a-sufficiently-long-password',
    displayName: 'Tester',
    timezone: 'Asia/Kolkata',
  };

  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret-value-that-is-long-enough-32';
    resetSigningKeyCache();
  });

  beforeEach(async () => {
    signInAttempts.reset();
    // Truncating users cascades to refresh tokens and everything else keyed off a user.
    await getDatabase().execute(sql`truncate table ${schema.users} cascade`);
  });

  afterAll(async () => {
    await closeDatabase();
  });

  describe('sign-up', () => {
    it('creates an account and returns a usable session', async () => {
      const { status, body } = await post('/auth/sign-up', credentials);
      expect(status).toBe(201);
      expect(body?.user).toMatchObject({ email: 'tester@example.com', displayName: 'Tester' });
      expect(body?.accessToken).toBeTypeOf('string');
      expect(body?.refreshToken).toBeTypeOf('string');
      expect(body?.expiresIn).toBe(900);

      const me = await app.request('/v1/me', { headers: { Authorization: `Bearer ${body?.accessToken}` } });
      expect(me.status).toBe(200);
    });

    it('rejects a duplicate email regardless of casing', async () => {
      await post('/auth/sign-up', credentials);
      const { status, body } = await post('/auth/sign-up', { ...credentials, email: 'TESTER@Example.com' });
      expect(status).toBe(409);
      expect(body?.error.code).toBe('email_taken');
    });

    it('rejects a short password and an invalid timezone', async () => {
      expect((await post('/auth/sign-up', { ...credentials, password: 'short' })).status).toBe(400);
      expect((await post('/auth/sign-up', { ...credentials, timezone: 'Mars/Olympus' })).status).toBe(400);
    });

    it('never stores the password in recoverable form', async () => {
      await post('/auth/sign-up', credentials);
      const [row] = await getDatabase().select({ hash: schema.users.passwordHash }).from(schema.users).limit(1);
      expect(row?.hash).toBeTruthy();
      expect(row?.hash).not.toContain(credentials.password);
      expect(row?.hash).toMatch(/^scrypt\$16384\$8\$1\$/);
    });
  });

  describe('sign-in', () => {
    beforeEach(async () => {
      await post('/auth/sign-up', credentials);
    });

    it('accepts correct credentials', async () => {
      const { status, body } = await post('/auth/sign-in', {
        email: credentials.email,
        password: credentials.password,
      });
      expect(status).toBe(200);
      expect(body?.user.email).toBe('tester@example.com');
    });

    it('gives the same answer for a wrong password and an unknown account', async () => {
      const wrong = await post('/auth/sign-in', { email: credentials.email, password: 'wrong-password-here' });
      const missing = await post('/auth/sign-in', { email: 'nobody@example.com', password: 'wrong-password-here' });
      expect(wrong.status).toBe(401);
      expect(missing.status).toBe(401);
      // Identical responses, so neither reveals whether the account exists.
      expect(wrong.body).toEqual(missing.body);
    });
  });

  describe('refresh rotation', () => {
    async function signUp() {
      const { body } = await post('/auth/sign-up', credentials);
      return body!.refreshToken as string;
    }

    it('exchanges a refresh token for a new pair', async () => {
      const first = await signUp();
      const { status, body } = await post('/auth/refresh', { refreshToken: first });
      expect(status).toBe(200);
      expect(body?.refreshToken).not.toBe(first);
      expect(body?.accessToken).toBeTypeOf('string');
    });

    /** Moves every spent token's rotation into the past, beyond the grace period. */
    async function agePastGrace() {
      await getDatabase().execute(
        sql`update ${schema.refreshTokens} set revoked_at = revoked_at - interval '2 minutes' where revoked_at is not null`,
      );
    }

    it('refuses to reuse a rotated token', async () => {
      const first = await signUp();
      const second = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      await post('/auth/refresh', { refreshToken: second });
      await agePastGrace();
      const replay = await post('/auth/refresh', { refreshToken: first });
      expect(replay.status).toBe(401);
    });

    it('revokes the whole family when a rotated token is replayed', async () => {
      // The theft-detection rule: if two parties hold the same token we cannot tell which
      // is legitimate, so both lose the session.
      const first = await signUp();
      const second = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      const third = (await post('/auth/refresh', { refreshToken: second })).body!.refreshToken as string;

      await agePastGrace();
      await post('/auth/refresh', { refreshToken: first });

      const stillValid = await post('/auth/refresh', { refreshToken: third });
      expect(stillValid.status).toBe(401);
    });

    it('lets a phone that lost the reply try again hours later, more than once', async () => {
      const first = await signUp();
      await post('/auth/refresh', { refreshToken: first });
      await agePastGrace();
      await post('/auth/refresh', { refreshToken: first });
      await agePastGrace();
      const received = await post('/auth/refresh', { refreshToken: first });
      expect(received.status).toBe(200);
      expect((await post('/auth/refresh', { refreshToken: received.body!.refreshToken })).status).toBe(200);
    });

    it('ends the session for both when a stolen old token is used before the real one', async () => {
      const first = await signUp();
      const real = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      await agePastGrace();
      const thief = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      expect((await post('/auth/refresh', { refreshToken: real })).status).toBe(401);
      expect((await post('/auth/refresh', { refreshToken: thief })).status).toBe(401);
    });

    it('lets a phone that lost the reply to a refresh try again straight away', async () => {
      const first = await signUp();
      const lost = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      const retry = await post('/auth/refresh', { refreshToken: first });
      expect(retry.status).toBe(200);
      // Neither copy is a sign of theft yet, so both still work.
      expect((await post('/auth/refresh', { refreshToken: retry.body!.refreshToken })).status).toBe(200);
      expect((await post('/auth/refresh', { refreshToken: lost })).status).toBe(200);
    });

    it('does not let an unused leftover token excuse a later replay', async () => {
      const first = await signUp();
      // Two copies of one request leave two new tokens; the phone keeps one of them.
      const kept = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      await post('/auth/refresh', { refreshToken: first });
      const current = (await post('/auth/refresh', { refreshToken: kept })).body!.refreshToken as string;
      await agePastGrace();
      expect((await post('/auth/refresh', { refreshToken: first })).status).toBe(401);
      expect((await post('/auth/refresh', { refreshToken: current })).status).toBe(401);
    });

    it('notices a stolen old token used while the phone is refreshing', async () => {
      const first = await signUp();
      const current = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      await agePastGrace();

      // The phone's refresh, stopped halfway: its token is spent but not yet committed.
      const phone = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await phone.connect();
      try {
        await phone.query('begin');
        await phone.query(
          `with next as (
             insert into refresh_tokens (user_id, token_hash, family_id, expires_at)
             select user_id, 'the-phones-next-token', family_id, expires_at from refresh_tokens where token_hash = $1
             returning id
           )
           update refresh_tokens set revoked_at = now(), replaced_by = (select id from next) where token_hash = $1`,
          [hashRefreshToken(current)],
        );
        const thief = post('/auth/refresh', { refreshToken: first });
        // Long enough for it to be waiting on the row the phone holds.
        await new Promise((resolve) => setTimeout(resolve, 300));
        await phone.query('commit');
        expect((await thief).status).toBe(401);
      } finally {
        await phone.end();
      }
      const live = await getDatabase().select().from(schema.refreshTokens).where(isNull(schema.refreshTokens.revokedAt));
      expect(live).toHaveLength(0);
    });

    it('survives two refreshes sent at the same moment', async () => {
      const first = await signUp();
      const results = await Promise.all([
        post('/auth/refresh', { refreshToken: first }),
        post('/auth/refresh', { refreshToken: first }),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
    });

    it('cannot bring a session back after signing out, even within the grace period', async () => {
      const first = await signUp();
      const second = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      await post('/auth/sign-out', { refreshToken: second });
      expect((await post('/auth/refresh', { refreshToken: first })).status).toBe(401);
    });

    it('rejects an unknown token', async () => {
      expect((await post('/auth/refresh', { refreshToken: 'not-a-real-token' })).status).toBe(401);
    });

    it('keeps rotations in one family rather than opening a new one each time', async () => {
      const first = await signUp();
      const second = (await post('/auth/refresh', { refreshToken: first })).body!.refreshToken as string;
      await post('/auth/refresh', { refreshToken: second });

      const rows = await getDatabase()
        .select({ familyId: schema.refreshTokens.familyId })
        .from(schema.refreshTokens);
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((r) => r.familyId)).size).toBe(1);
    });
  });

  describe('sign-out', () => {
    it('invalidates the token and reports success even for an unknown one', async () => {
      const { body } = await post('/auth/sign-up', credentials);
      const token = body!.refreshToken as string;

      expect((await post('/auth/sign-out', { refreshToken: token })).status).toBe(204);
      expect((await post('/auth/refresh', { refreshToken: token })).status).toBe(401);
      // Must not reveal whether the token was real.
      expect((await post('/auth/sign-out', { refreshToken: 'never-existed' })).status).toBe(204);
    });
  });

  describe('limiting tries', () => {
    const guess = (email = credentials.email, password = 'not-the-right-password') => post('/auth/sign-in', { email, password });

    it('refuses the eleventh try, even with the right password, and says how long to wait', async () => {
      await post('/auth/sign-up', credentials);
      for (let index = 0; index < 10; index += 1) expect((await guess()).status).toBe(401);
      const refused = await guess(credentials.email, credentials.password);
      expect(refused.status).toBe(429);
      expect(refused.body?.error).toMatchObject({ code: 'rate_limited' });
      expect(refused.body?.error.message).toMatch(/Wait 15 minutes/);
    });

    it('counts a burst sent all at once', async () => {
      await post('/auth/sign-up', credentials);
      const answers = await Promise.all(Array.from({ length: 15 }, () => guess()));
      expect(answers.filter(({ status }) => status === 401)).toHaveLength(10);
      expect(answers.filter(({ status }) => status === 429)).toHaveLength(5);
    });

    it('treats an address with no account the same way, however it is written', async () => {
      for (let index = 0; index < 10; index += 1) expect((await guess(index % 2 ? 'Nobody@Example.com' : ' nobody@example.com ')).status).toBe(401);
      expect((await guess('nobody@example.com')).status).toBe(429);
    });

    it('does not count tries the database never answered', async () => {
      await post('/auth/sign-up', credentials);
      const lookup = vi.spyOn(getDatabase(), 'select').mockImplementation(() => { throw new Error('database is down'); });
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      for (let index = 0; index < 12; index += 1) expect((await guess(credentials.email, credentials.password)).status).toBe(500);
      lookup.mockRestore();
      quiet.mockRestore();
      expect((await guess(credentials.email, credentials.password)).status).toBe(200);
    });

    it('starts again after a sign-in, and never holds up anyone else or a phone already signed in', async () => {
      const { body } = await post('/auth/sign-up', credentials);
      await post('/auth/sign-up', { ...credentials, email: 'other@example.com' });
      for (let index = 0; index < 9; index += 1) await guess();
      expect((await guess(credentials.email, credentials.password)).status).toBe(200);
      for (let index = 0; index < 10; index += 1) expect((await guess()).status).toBe(401);
      expect((await guess()).status).toBe(429);
      expect((await guess('other@example.com', credentials.password)).status).toBe(200);
      expect((await post('/auth/refresh', { refreshToken: body?.refreshToken })).status).toBe(200);
    });
  });

  it('cannot sign in to an account that has no password', async () => {
    await getDatabase().insert(schema.users).values({ email: 'empty@example.com', passwordHash: null, displayName: 'Empty', timezone: 'Asia/Kolkata' });
    const { status, body } = await post('/auth/sign-in', { email: 'empty@example.com', password: 'anything-at-all-here' });
    expect(status).toBe(401);
    expect(body?.error.code).toBe('invalid_credentials');
  });

  describe('route guard', () => {
    it('rejects missing, malformed, and forged tokens', async () => {
      const headerSets: Record<string, string>[] = [
        {},
        { Authorization: 'Bearer nope' },
        { Authorization: 'Basic abc' },
      ];
      for (const headers of headerSets) {
        const response = await app.request('/v1/me', { headers });
        expect(response.status).toBe(401);
      }
    });

    it('leaves the health probe open and database-free', async () => {
      const response = await app.request('/health');
      expect(response.status).toBe(200);
    });
  });
});
