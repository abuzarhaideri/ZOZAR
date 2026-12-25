/**
 * Counts tries per key and refuses more than a fixed number in a stretch of time.
 *
 * Kept in memory on purpose. Counting in the database would spend one of its few
 * connections on every wrong guess, which hands an attacker a way to slow everyone else
 * down. The cost is that each running instance counts for itself and forgets on a restart,
 * so with Catalyst's five instances the real ceiling is five times the limit.
 */
export class AttemptLimit {
  private readonly tries = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    /** Bounds memory. Reaching it by guessing costs far more tries than it frees. */
    private readonly maxKeys = 10_000,
  ) {}

  /**
   * Counts one try. Returns 0 if it may go ahead, or how many milliseconds to wait.
   *
   * Counted before the password is checked, not after it fails, so a burst sent all at once
   * cannot get past the limit while the first few are still being checked.
   */
  take(key: string, now = Date.now()): number {
    const current = this.tries.get(key);
    if (current && current.until > now) {
      if (current.count >= this.limit) return current.until - now;
      current.count += 1;
      return 0;
    }
    this.tries.delete(key);
    if (this.tries.size >= this.maxKeys) this.makeRoom(now);
    this.tries.set(key, { count: 1, until: now + this.windowMs });
    return 0;
  }

  /** Takes one try back, for one that ended before the password was looked at. */
  giveBack(key: string): void {
    const current = this.tries.get(key);
    if (current && current.count > 0) current.count -= 1;
  }

  clear(key: string): void {
    this.tries.delete(key);
  }

  reset(): void {
    this.tries.clear();
  }

  /** Oldest first: a Map keeps the order keys were added, and every window is equally long. */
  private makeRoom(now: number): void {
    for (const [key, entry] of this.tries) {
      if (entry.until > now && this.tries.size < this.maxKeys) break;
      this.tries.delete(key);
    }
  }
}
