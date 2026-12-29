import { describe, expect, it } from 'vitest';
import {
  CURRENT_PASSWORD_RATE_RULE,
  EMAIL_SEND_MAX,
  EMAIL_SEND_WINDOW_MS,
  EmailSendLimiter,
  LIMITER_MAX_ENTRIES,
  RATE_LIMIT_CUSTOM_RULES,
  RESET_PASSWORD_RATE_RULE,
  SIGN_IN_LOCK_MS,
  SIGN_IN_MAX_FAILURES,
  SignInThrottle,
  normalizeEmailKey,
} from './limits.js';

const EMAIL = 'host@example.com';

function clock(start = 1_000_000) {
  let time = start;
  return {
    now: () => time,
    set: (value: number) => {
      time = value;
    },
    advance: (ms: number) => {
      time += ms;
    },
  };
}

function failTimes(throttle: SignInThrottle, times: number, email = EMAIL): void {
  for (let i = 0; i < times; i += 1) throttle.recordFailure(email);
}

describe('RESET_PASSWORD_RATE_RULE', () => {
  it('allows 5 reset submissions per 60 seconds', () => {
    expect(RESET_PASSWORD_RATE_RULE).toEqual({ window: 60, max: 5 });
  });

  it('is the custom rule of /reset-password', () => {
    expect(RATE_LIMIT_CUSTOM_RULES['/reset-password']).toBe(RESET_PASSWORD_RATE_RULE);
  });
});

describe('CURRENT_PASSWORD_RATE_RULE', () => {
  it('allows 5 attempts per 60 seconds', () => {
    expect(CURRENT_PASSWORD_RATE_RULE).toEqual({ window: 60, max: 5 });
  });

  it.each(['/change-password', '/delete-user'])('is the custom rule of %s', (path) => {
    expect(RATE_LIMIT_CUSTOM_RULES[path]).toBe(CURRENT_PASSWORD_RATE_RULE);
  });
});

describe('normalizeEmailKey', () => {
  it('trims, lowercases and folds full-width forms', () => {
    expect(normalizeEmailKey(' Host@Example.COM ')).toBe(EMAIL);
    expect(normalizeEmailKey('ｈｏｓｔ@example.com')).toBe(EMAIL);
  });
});

describe('EmailSendLimiter', () => {
  it('allows 3 requests and refuses the 4th inside the window', () => {
    const limiter = new EmailSendLimiter({ now: clock().now });

    const results = Array.from({ length: EMAIL_SEND_MAX + 1 }, () =>
      limiter.tryConsume(EMAIL, 'verification'),
    );

    expect(results).toEqual([true, true, true, false]);
  });

  it('allows a request exactly one window after the first', () => {
    const time = clock();
    const limiter = new EmailSendLimiter({ now: time.now });
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) limiter.tryConsume(EMAIL, 'verification');

    time.advance(EMAIL_SEND_WINDOW_MS);

    expect(limiter.tryConsume(EMAIL, 'verification')).toBe(true);
  });

  it('refuses a request 1 ms before the window has passed', () => {
    const time = clock();
    const limiter = new EmailSendLimiter({ now: time.now });
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) limiter.tryConsume(EMAIL, 'verification');

    time.advance(EMAIL_SEND_WINDOW_MS - 1);

    expect(limiter.tryConsume(EMAIL, 'verification')).toBe(false);
  });

  it('slides: only the times inside the window count', () => {
    const time = clock();
    const limiter = new EmailSendLimiter({ now: time.now });
    limiter.tryConsume(EMAIL, 'verification');
    time.advance(1_000_000);
    limiter.tryConsume(EMAIL, 'verification');
    limiter.tryConsume(EMAIL, 'verification');
    time.advance(EMAIL_SEND_WINDOW_MS - 1_000_000);

    expect(limiter.tryConsume(EMAIL, 'verification')).toBe(true);
    expect(limiter.tryConsume(EMAIL, 'verification')).toBe(false);
  });

  it('records nothing for a refused request', () => {
    const time = clock();
    const limiter = new EmailSendLimiter({ now: time.now });
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) limiter.tryConsume(EMAIL, 'verification');
    time.advance(EMAIL_SEND_WINDOW_MS - 1);
    limiter.tryConsume(EMAIL, 'verification');

    time.advance(1);

    expect(limiter.tryConsume(EMAIL, 'verification')).toBe(true);
  });

  it('shares one counter between spellings of one address and keeps others apart', () => {
    const limiter = new EmailSendLimiter({ now: clock().now });
    limiter.tryConsume('Host@Example.com', 'verification');
    limiter.tryConsume(' host@example.com ', 'verification');
    limiter.tryConsume('ｈｏｓｔ@example.com', 'verification');

    expect(limiter.tryConsume(EMAIL, 'verification')).toBe(false);
    expect(limiter.tryConsume('other@example.com', 'verification')).toBe(true);
  });

  it('keeps independent counters per instance', () => {
    const first = new EmailSendLimiter({ now: clock().now });
    const second = new EmailSendLimiter({ now: clock().now });
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) first.tryConsume(EMAIL, 'verification');

    expect(second.tryConsume(EMAIL, 'verification')).toBe(true);
  });

  it('holds the cap of entries when more distinct emails arrive', () => {
    const limiter = new EmailSendLimiter({ now: clock().now });

    for (let i = 0; i <= LIMITER_MAX_ENTRIES; i += 1)
      limiter.tryConsume(`user${i}@example.com`, 'verification');

    expect(limiter.size).toBe(LIMITER_MAX_ENTRIES);
  });

  it('evicts the entry with the oldest update when full', () => {
    const time = clock();
    const limiter = new EmailSendLimiter({ now: time.now });
    limiter.tryConsume('first@example.com', 'verification');
    for (let i = 1; i < LIMITER_MAX_ENTRIES; i += 1) {
      time.advance(1);
      limiter.tryConsume(`user${i}@example.com`, 'verification');
    }
    time.advance(1);
    limiter.tryConsume('new@example.com', 'verification');

    // An evicted entry starts again with all its slots free; a kept one had used one.
    const results = Array.from({ length: EMAIL_SEND_MAX }, () =>
      limiter.tryConsume('first@example.com', 'verification'),
    );

    expect(results).toEqual([true, true, true]);
  });

  it('sweeps expired entries when a new key is added', () => {
    const time = clock();
    const limiter = new EmailSendLimiter({ now: time.now });
    for (let i = 0; i < 5; i += 1) limiter.tryConsume(`user${i}@example.com`, 'verification');
    time.advance(EMAIL_SEND_WINDOW_MS);

    limiter.tryConsume('new@example.com', 'verification');

    expect(limiter.size).toBe(1);
  });

  it('does not sweep an entry whose newest time is 1 ms inside the window', () => {
    const time = clock();
    const limiter = new EmailSendLimiter({ now: time.now });
    limiter.tryConsume('old@example.com', 'verification');
    time.advance(EMAIL_SEND_WINDOW_MS - 1);

    limiter.tryConsume('new@example.com', 'verification');

    expect(limiter.size).toBe(2);
  });

  it('keeps no email in its map keys', () => {
    const limiter = new EmailSendLimiter({ now: clock().now });
    limiter.tryConsume(EMAIL, 'verification');

    const keys = [...(limiter as unknown as { entries: Map<string, unknown> }).entries.keys()];

    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^verification:[0-9a-f]{64}$/);
    expect(keys[0]).not.toContain('host');
  });

  it('counts each purpose on its own', () => {
    const limiter = new EmailSendLimiter({ now: clock().now });
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) limiter.tryConsume(EMAIL, 'verification');

    expect(limiter.tryConsume(EMAIL, 'verification')).toBe(false);
    expect(limiter.tryConsume(EMAIL, 'reset-password')).toBe(true);
    expect(limiter.tryConsume(EMAIL, 'sign-up-notice')).toBe(true);
    expect(limiter.tryConsume(EMAIL, 'change-email')).toBe(true);
  });

  it('uses Date.now when no clock is given', () => {
    const limiter = new EmailSendLimiter();

    expect(limiter.tryConsume(EMAIL, 'verification')).toBe(true);
  });
});

describe('SignInThrottle', () => {
  it('is not locked before any failure', () => {
    expect(new SignInThrottle({ now: clock().now }).isLocked(EMAIL)).toBe(false);
  });

  it('counts 9 failures and locks on the 10th, which reports locked', () => {
    const throttle = new SignInThrottle({ now: clock().now });

    const results = Array.from({ length: SIGN_IN_MAX_FAILURES }, () =>
      throttle.recordFailure(EMAIL),
    );

    expect(results.slice(0, -1).every((result) => result === 'counted')).toBe(true);
    expect(results.at(-1)).toBe('locked');
    expect(throttle.isLocked(EMAIL)).toBe(true);
  });

  it('is not locked after 9 failures', () => {
    const throttle = new SignInThrottle({ now: clock().now });

    failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);

    expect(throttle.isLocked(EMAIL)).toBe(false);
  });

  it('is locked 1 ms before the lock time and free exactly at it', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES);

    time.advance(SIGN_IN_LOCK_MS - 1);
    expect(throttle.isLocked(EMAIL)).toBe(true);

    time.advance(1);
    expect(throttle.isLocked(EMAIL)).toBe(false);
  });

  it('does not move the lockout end or count a failure while locked', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES);
    time.advance(SIGN_IN_LOCK_MS - 1);

    expect(throttle.recordFailure(EMAIL)).toBe('already-locked');
    time.advance(1);

    expect(throttle.isLocked(EMAIL)).toBe(false);
  });

  describe('reservations', () => {
    it('refuses the 11th reservation when 10 are pending, and a released one frees a slot', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      const taken = Array.from({ length: SIGN_IN_MAX_FAILURES }, () => throttle.reserve(EMAIL));

      expect(taken.every(Boolean)).toBe(true);
      expect(throttle.reserve(EMAIL)).toBe(false);

      throttle.release(EMAIL);

      expect(throttle.reserve(EMAIL)).toBe(true);
    });

    it('counts failures plus pending against the maximum', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      failTimes(throttle, 4);
      const taken = Array.from({ length: SIGN_IN_MAX_FAILURES - 4 }, () => throttle.reserve(EMAIL));

      expect(taken.every(Boolean)).toBe(true);
      expect(throttle.reserve(EMAIL)).toBe(false);
    });

    it('refuses a reservation while locked and takes one again after the lockout', () => {
      const time = clock();
      const throttle = new SignInThrottle({ now: time.now });
      failTimes(throttle, SIGN_IN_MAX_FAILURES);

      expect(throttle.reserve(EMAIL)).toBe(false);

      time.advance(SIGN_IN_LOCK_MS);

      expect(throttle.reserve(EMAIL)).toBe(true);
    });

    it('converts a reservation into a failure', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      for (let i = 0; i < SIGN_IN_MAX_FAILURES; i += 1) throttle.reserve(EMAIL);

      const results = Array.from({ length: SIGN_IN_MAX_FAILURES }, () =>
        throttle.recordFailure(EMAIL),
      );

      expect(results.at(-1)).toBe('locked');
      expect(throttle.isLocked(EMAIL)).toBe(true);
    });

    it('reports locked only once when reservations settle after the lockout started', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);
      throttle.reserve(EMAIL);

      expect(throttle.recordFailure(EMAIL)).toBe('locked');
      expect(throttle.recordFailure(EMAIL)).toBe('already-locked');
    });

    it('leaves no entry behind after a release without failures', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      throttle.reserve(EMAIL);

      throttle.release(EMAIL);

      expect(throttle.size).toBe(0);
    });

    it('ignores a release for an unknown email', () => {
      const throttle = new SignInThrottle({ now: clock().now });

      throttle.release(EMAIL);

      expect(throttle.size).toBe(0);
    });

    it('keeps the entry of a failure when a reservation is released', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);
      throttle.reserve(EMAIL);
      throttle.release(EMAIL);

      expect(throttle.reserve(EMAIL)).toBe(true);
      expect(throttle.recordFailure(EMAIL)).toBe('locked');
    });

    it('success resets the count and consumes its own reservation', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);
      throttle.reserve(EMAIL);

      throttle.recordSuccess(EMAIL);

      expect(throttle.size).toBe(0);
    });

    it('keeps the other reservations when a success resets the count', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      throttle.reserve(EMAIL);
      throttle.reserve(EMAIL);

      throttle.recordSuccess(EMAIL);

      expect(throttle.size).toBe(1);
    });

    it('ignores a success for an unknown email', () => {
      const throttle = new SignInThrottle({ now: clock().now });

      throttle.recordSuccess(EMAIL);

      expect(throttle.size).toBe(0);
    });

    it('holds the cap of entries when every key has a reservation', () => {
      const throttle = new SignInThrottle({ now: clock().now });

      for (let i = 0; i <= LIMITER_MAX_ENTRIES; i += 1) throttle.reserve(`user${i}@example.com`);

      expect(throttle.size).toBe(LIMITER_MAX_ENTRIES);
    });

    it('does not sweep a count that has a reservation in flight', () => {
      const time = clock();
      const throttle = new SignInThrottle({ now: time.now });
      throttle.recordFailure('a@example.com');
      throttle.reserve('a@example.com');
      time.advance(SIGN_IN_LOCK_MS);

      throttle.recordFailure('new@example.com');

      expect(throttle.size).toBe(2);
    });

    it('keeps the oldest entry with a reservation in flight when the map is full', () => {
      const time = clock();
      const throttle = new SignInThrottle({ now: time.now });
      failTimes(throttle, SIGN_IN_MAX_FAILURES - 1, 'a@example.com');
      throttle.reserve('a@example.com');
      for (let i = 1; i < LIMITER_MAX_ENTRIES; i += 1) {
        time.advance(1);
        throttle.recordFailure(`user${i}@example.com`);
      }
      time.advance(1);
      throttle.recordFailure('new@example.com');

      expect(throttle.recordFailure('a@example.com')).toBe('locked');
    });

    it('does not free an extra slot when a reservation is released twice', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);
      throttle.reserve(EMAIL);

      throttle.release(EMAIL);
      throttle.release(EMAIL);

      expect([throttle.reserve(EMAIL), throttle.reserve(EMAIL)]).toEqual([true, false]);
    });

    it('does not free an extra slot when a success settles without a reservation', () => {
      const throttle = new SignInThrottle({ now: clock().now });
      failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);

      throttle.recordSuccess(EMAIL);
      for (let i = 0; i < SIGN_IN_MAX_FAILURES; i += 1) throttle.reserve(EMAIL);

      expect(throttle.reserve(EMAIL)).toBe(false);
    });

    it('starts the count from zero when a reservation finds an idle count', () => {
      const time = clock();
      const throttle = new SignInThrottle({ now: time.now });
      failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);
      time.advance(SIGN_IN_LOCK_MS);

      const taken = Array.from({ length: SIGN_IN_MAX_FAILURES }, () => throttle.reserve(EMAIL));

      expect(taken.every(Boolean)).toBe(true);
    });
  });

  it('starts from zero after a lockout: 9 failures do not lock, the 10th does', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES);
    time.advance(SIGN_IN_LOCK_MS);

    failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);
    expect(throttle.isLocked(EMAIL)).toBe(false);

    expect(throttle.recordFailure(EMAIL)).toBe('locked');
  });

  it('resets the count on success', () => {
    const throttle = new SignInThrottle({ now: clock().now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);

    throttle.recordSuccess(EMAIL);
    failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);

    expect(throttle.isLocked(EMAIL)).toBe(false);
    expect(throttle.size).toBe(1);
  });

  it('locks on the 10th failure 1 ms inside the idle window of the last failure', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);

    time.advance(SIGN_IN_LOCK_MS - 1);

    expect(throttle.recordFailure(EMAIL)).toBe('locked');
  });

  it('counts a failure as the first one when the idle window has passed', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES - 1);
    time.advance(SIGN_IN_LOCK_MS);

    expect(throttle.recordFailure(EMAIL)).toBe('counted');
    failTimes(throttle, SIGN_IN_MAX_FAILURES - 2);
    expect(throttle.isLocked(EMAIL)).toBe(false);
    expect(throttle.recordFailure(EMAIL)).toBe('locked');
  });

  it('measures the idle window from the last failure, not the first', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    failTimes(throttle, 5);
    time.advance(SIGN_IN_LOCK_MS - 1);
    failTimes(throttle, SIGN_IN_MAX_FAILURES - 6);
    time.advance(SIGN_IN_LOCK_MS - 1);

    expect(throttle.recordFailure(EMAIL)).toBe('locked');
  });

  it('treats spellings of one address as one account and other addresses as others', () => {
    const throttle = new SignInThrottle({ now: clock().now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES, 'Host@Example.com');

    expect(throttle.isLocked('ｈｏｓｔ@example.com')).toBe(true);
    expect(throttle.isLocked(' host@example.com ')).toBe(true);
    expect(throttle.isLocked('other@example.com')).toBe(false);
  });

  it('keeps no email in its map keys', () => {
    const throttle = new SignInThrottle({ now: clock().now });
    throttle.recordFailure(EMAIL);

    const keys = [...(throttle as unknown as { entries: Map<string, unknown> }).entries.keys()];

    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(keys[0]).not.toContain('host');
  });

  it('holds the cap of entries', () => {
    const throttle = new SignInThrottle({ now: clock().now });

    for (let i = 0; i <= LIMITER_MAX_ENTRIES; i += 1)
      throttle.recordFailure(`user${i}@example.com`);

    expect(throttle.size).toBe(LIMITER_MAX_ENTRIES);
  });

  it('evicts unlocked entries before a locked one when full', () => {
    const throttle = new SignInThrottle({ now: clock().now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES, 'locked@example.com');
    for (let i = 1; i < LIMITER_MAX_ENTRIES; i += 1) throttle.recordFailure(`user${i}@example.com`);

    throttle.recordFailure('new@example.com');

    expect(throttle.isLocked('locked@example.com')).toBe(true);
    expect(throttle.size).toBe(LIMITER_MAX_ENTRIES);
  });

  it('evicts a locked entry when every entry is locked', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    for (let i = 0; i < LIMITER_MAX_ENTRIES; i += 1) {
      time.advance(1);
      failTimes(throttle, SIGN_IN_MAX_FAILURES, `user${i}@example.com`);
    }

    throttle.recordFailure('new@example.com');

    expect(throttle.size).toBe(LIMITER_MAX_ENTRIES);
    expect(throttle.isLocked('user0@example.com')).toBe(false);
    expect(throttle.isLocked('user1@example.com')).toBe(true);
  });

  it('evicts the unlocked entry with the oldest update first', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    for (let i = 0; i < LIMITER_MAX_ENTRIES; i += 1) {
      time.advance(1);
      throttle.recordFailure(`user${i}@example.com`);
    }
    time.advance(1);

    throttle.recordFailure('new@example.com');
    failTimes(throttle, SIGN_IN_MAX_FAILURES - 1, 'user1@example.com');

    // user0 was evicted and user1 kept its one failure: 1 + 9 = 10 locks it.
    expect(throttle.isLocked('user1@example.com')).toBe(true);
  });

  it('sweeps ended lockouts and idle counts when a new key is added', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES, 'locked@example.com');
    throttle.recordFailure('idle@example.com');
    time.advance(SIGN_IN_LOCK_MS);

    throttle.recordFailure('new@example.com');

    expect(throttle.size).toBe(1);
  });

  it('does not sweep a lockout that has 1 ms left or a count 1 ms inside the idle window', () => {
    const time = clock();
    const throttle = new SignInThrottle({ now: time.now });
    failTimes(throttle, SIGN_IN_MAX_FAILURES, 'locked@example.com');
    throttle.recordFailure('idle@example.com');
    time.advance(SIGN_IN_LOCK_MS - 1);

    throttle.recordFailure('new@example.com');

    expect(throttle.size).toBe(3);
  });

  it('uses Date.now when no clock is given', () => {
    const throttle = new SignInThrottle();

    expect(throttle.recordFailure(EMAIL)).toBe('counted');
  });
});
