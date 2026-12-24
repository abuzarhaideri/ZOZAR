import { describe, expect, it } from 'vitest';

import { AttemptLimit } from '@/domain/attempts';

describe('AttemptLimit', () => {
  it('refuses after the limit, counts down, and starts again when the time is up', () => {
    const limit = new AttemptLimit(2, 1_000);
    expect(limit.take('a', 0)).toBe(0);
    expect(limit.take('a', 400)).toBe(0);
    expect(limit.take('a', 600)).toBe(400);
    // Trying while refused does not push the end further away.
    expect(limit.take('a', 999)).toBe(1);
    expect(limit.take('a', 1_000)).toBe(0);
    expect(limit.take('a', 1_001)).toBe(0);
    expect(limit.take('a', 1_002)).toBe(998);
  });

  it('keeps each key apart, and forgets one that is cleared', () => {
    const limit = new AttemptLimit(1, 1_000);
    limit.take('a', 0);
    expect(limit.take('b', 0)).toBe(0);
    limit.clear('a');
    expect(limit.take('a', 1)).toBe(0);
    expect(limit.take('b', 1)).toBe(999);
  });

  it('takes a try back', () => {
    const limit = new AttemptLimit(1, 1_000);
    limit.take('a', 0);
    limit.giveBack('a');
    limit.giveBack('a');
    limit.giveBack('unknown');
    expect(limit.take('a', 1)).toBe(0);
    expect(limit.take('a', 2)).toBeGreaterThan(0);
  });

  it('never holds more than its share of memory, and drops the oldest first', () => {
    const limit = new AttemptLimit(1, 1_000, 3);
    ['a', 'b', 'c', 'd'].forEach((key, index) => limit.take(key, index));
    expect(limit.take('b', 10)).toBeGreaterThan(0);
    expect(limit.take('d', 10)).toBeGreaterThan(0);
    expect(limit.take('a', 10)).toBe(0);
  });

  it('clears out what has expired before dropping anything still counting', () => {
    const limit = new AttemptLimit(1, 1_000, 3);
    limit.take('a', 0);
    limit.take('b', 0);
    limit.take('c', 900);
    limit.take('d', 1_100);
    expect(limit.take('c', 1_200)).toBeGreaterThan(0);
  });
});
