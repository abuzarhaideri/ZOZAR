import 'react-native-url-polyfill/auto';

import * as SecureStore from 'expo-secure-store';

/**
 * HTTP client for the ZO-ZAR API.
 *
 * Replaces the Appwrite SDK. Appwrite managed sessions inside its own client; now the app
 * owns them, which means three things live here: the access token, the refresh token, and
 * the rules for renewing one with the other.
 *
 * The access token is kept in memory only. Writing it to storage would leave a bearer
 * credential on disk for no benefit, since it expires in fifteen minutes and can always be
 * re-minted from the refresh token.
 *
 * The refresh token goes to `expo-secure-store`, which is backed by the Android Keystore.
 * It is the only long-lived credential on the device.
 */

const REFRESH_TOKEN_KEY = 'zozar.refresh.v1';
const USER_KEY = 'zozar.user.v1';
/** Long enough for the server to start from cold, short enough that a dead line gives up. */
const REQUEST_TIMEOUT_MS = 25_000;
/** Renew slightly early so a request does not fail on a token that expires mid-flight. */
const RENEW_SKEW_SECONDS = 60;

export type ApiErrorCode =
  | 'invalid_request'
  | 'invalid_credentials'
  | 'password_reset_required'
  | 'email_taken'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'internal'
  | 'network'
  | 'not_configured';

/** Carries the server's machine-readable code so callers branch on `code`, never on
 * message text, which is free to be reworded. */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;

  constructor(code: ApiErrorCode, message: string, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export type AuthSession = {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  user: { id: string; email: string; displayName: string; timezone: string };
};

const baseUrl = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, '') ?? '';

export function isApiConfigured(): boolean {
  return baseUrl.length > 0;
}

let accessToken: string | null = null;
let accessTokenExpiresAt = 0;
/** Holds a rotated token the keystore refused to save, so this run does not reuse a spent one. */
let unsavedRefreshToken: string | null = null;

/**
 * Counts sign-ins and sign-outs.
 *
 * A refresh can still be on the wire when the person signs out or in as someone else. Its
 * answer belongs to the session that asked, so it is dropped if the count has moved on.
 */
let sessionNumber = 0;

/**
 * In-flight refresh, shared by every caller.
 *
 * This is not an optimisation, it is a correctness requirement. The server rotates refresh
 * tokens and treats a replayed one as theft, revoking the whole family. If two requests
 * both 401 and both refresh, the second presents a token the first already spent, and the
 * user is signed out of a working session. Funnelling every renewal through one promise is
 * what prevents that.
 */
let refreshInFlight: Promise<AuthSession> | null = null;

const rejectionListeners = new Set<() => void>();

/** Called when the server refuses the stored session for good, never for a lost connection. */
export function onSessionRejected(listener: () => void): () => void {
  rejectionListeners.add(listener);
  return () => rejectionListeners.delete(listener);
}

export async function readStoredRefreshToken(): Promise<string | null> {
  if (unsavedRefreshToken) return unsavedRefreshToken;
  try {
    return await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
  } catch {
    // A corrupt or unreadable keystore entry should present as "not signed in" rather
    // than crashing the app on launch.
    return null;
  }
}

export type StoredUser = { id: string; email: string; displayName: string };

/** Who was last signed in on this phone, so the app can open without a connection. */
export async function readStoredUser(): Promise<StoredUser | null> {
  try {
    const user = JSON.parse((await SecureStore.getItemAsync(USER_KEY)) ?? 'null') as Partial<StoredUser> | null;
    return user?.id && user.email ? { id: user.id, email: user.email, displayName: user.displayName ?? '' } : null;
  } catch {
    return null;
  }
}

/** Adopts a freshly issued session: tokens from sign-in, sign-up, or account claim. */
export async function adoptSession(session: AuthSession): Promise<void> {
  sessionNumber += 1;
  refreshInFlight = null;
  await storeSession(session);
}

async function storeSession(session: AuthSession): Promise<void> {
  accessToken = session.accessToken;
  accessTokenExpiresAt = Date.now() + session.expiresIn * 1000;
  // Persist the rotated token before returning: if the app is killed between the server
  // rotating and this write, the stored token is already spent.
  unsavedRefreshToken = session.refreshToken;
  try {
    await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, session.refreshToken);
    if (unsavedRefreshToken === session.refreshToken) unsavedRefreshToken = null;
    const { id, email, displayName } = session.user;
    await SecureStore.setItemAsync(USER_KEY, JSON.stringify({ id, email, displayName } satisfies StoredUser));
  } catch {
    // The session still works for as long as the app is open.
  }
}

export async function clearSession(): Promise<void> {
  sessionNumber += 1;
  accessToken = null;
  accessTokenExpiresAt = 0;
  unsavedRefreshToken = null;
  refreshInFlight = null;
  await Promise.all([
    SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY).catch(() => undefined),
    SecureStore.deleteItemAsync(USER_KEY).catch(() => undefined),
  ]);
}

/**
 * Reads the current access token.
 *
 * Exists solely for the WebSocket handshake, which cannot send an Authorization header and
 * must put the token in the query string. Nothing else should use this: HTTP callers go
 * through `apiRequest`, which handles renewal. Returns null when no live token is held, so
 * a caller cannot open a socket with a stale credential.
 */
export function peekAccessToken(): string | null {
  return hasLiveAccessToken() ? accessToken : null;
}

export function hasLiveAccessToken(): boolean {
  return accessToken !== null && Date.now() < accessTokenExpiresAt - RENEW_SKEW_SECONDS * 1000;
}

/** Exchanges the stored refresh token for a new pair, rotating what is on disk. */
export function refreshSession(): Promise<AuthSession> {
  if (refreshInFlight) return refreshInFlight;
  const attempt: Promise<AuthSession> = exchangeRefreshToken().finally(() => {
    if (refreshInFlight === attempt) refreshInFlight = null;
  });
  refreshInFlight = attempt;
  return attempt;
}

async function exchangeRefreshToken(): Promise<AuthSession> {
  const startedIn = sessionNumber;
  const signedOut = () => new ApiError('unauthorized', 'Sign in to continue.', 401);

  const stored = await readStoredRefreshToken();
  if (sessionNumber !== startedIn) throw signedOut();
  if (!stored) {
    rejectionListeners.forEach((listener) => listener());
    throw signedOut();
  }

  let session: AuthSession;
  try {
    session = await apiPublic<AuthSession>('/auth/refresh', { refreshToken: stored });
  } catch (error) {
    // Only an actual refusal ends the session. A tunnel, a timeout or a server restart
    // says nothing about the credential, and signing someone out for it would strand
    // them on the sign-in screen until they have a connection again.
    const refused = error instanceof ApiError && (error.status === 401 || error.status === 400);
    if (refused && sessionNumber === startedIn) {
      await clearSession();
      rejectionListeners.forEach((listener) => listener());
    }
    throw error;
  }

  if (sessionNumber !== startedIn) throw signedOut();
  await storeSession(session);
  return session;
}

type RawResponse = { status: number; ok: boolean; text: string };

/**
 * One HTTP exchange, bounded in time from the first byte sent to the last received.
 *
 * Without a limit, a connection that accepts the request and never answers leaves a switch
 * or a Save button waiting for ever.
 */
async function exchange(path: string, init: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<RawResponse> {
  if (!isApiConfigured()) {
    throw new ApiError('not_configured', 'EXPO_PUBLIC_API_URL is not set.', 0);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) },
    });
    return { status: response.status, ok: response.ok, text: response.status === 204 ? '' : await response.text() };
  } catch {
    // Offline, DNS failure, TLS problem or no answer in time. Distinguished from an HTTP
    // error so the UI can say "check your connection" rather than "something went wrong".
    throw new ApiError('network', 'Could not reach ZO-ZAR. Check your connection.', 0);
  } finally {
    clearTimeout(timer);
  }
}

function parse<T>(response: RawResponse): T {
  if (response.status === 204) return undefined as T;

  let body: unknown;
  try {
    body = response.text ? JSON.parse(response.text) : null;
  } catch {
    body = null;
  }

  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      (error?.code as ApiErrorCode) ?? 'internal',
      error?.message ?? 'Something went wrong.',
      response.status,
    );
  }

  return body as T;
}

/**
 * An authenticated request.
 *
 * Renews the access token proactively when it is close to expiry, and reactively on a
 * 401 — the proactive path avoids a wasted round trip, while the reactive one covers a
 * token the server rejected for a reason the client could not predict, such as a restart
 * with a rotated signing key.
 *
 * Retried exactly once. A second 401 after a successful refresh means the credential is
 * not the problem, and retrying further would loop.
 */
export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const send = (token: string) =>
    exchange(path, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } });

  const startedIn = sessionNumber;
  const live = peekAccessToken();
  let response = await send(live ?? (await refreshSession()).accessToken);

  if (response.status === 401) {
    // Never retried as whoever signed in while it was on its way.
    if (sessionNumber !== startedIn) throw new ApiError('unauthorized', 'Sign in to continue.', 401);
    response = await send((await refreshSession()).accessToken);
  }

  return parse<T>(response);
}

/** Unauthenticated endpoints: sign-up, sign-in, refresh, claim, sign-out. */
export async function apiPublic<T>(path: string, body: unknown, timeoutMs?: number): Promise<T> {
  return parse<T>(await exchange(path, { method: 'POST', body: JSON.stringify(body) }, timeoutMs));
}

/**
 * Uploads a local file to a presigned S3 URL.
 *
 * The body goes straight to S3, not through the API, so the Lambda never buffers a
 * multi-megabyte recording — which both keeps it inside its memory budget and avoids
 * paying for the transfer twice. The Content-Type must match what was signed, or S3
 * rejects the signature.
 */
export async function uploadToPresignedUrl(uploadUrl: string, fileUri: string, contentType: string): Promise<void> {
  const file = await fetch(fileUri);
  const blob = await file.blob();

  const response = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: blob,
  });

  if (!response.ok) {
    throw new ApiError('internal', `Upload failed with status ${response.status}.`, response.status);
  }
}
