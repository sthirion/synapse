import { describe, expect, it } from 'vitest';
import { RateLimitedError, SessionNotFoundError, SessionFullError } from '../errors.js';
import { FailedTryLimiter, guardFailedTries } from './limits.js';

const KEY = 'client-a';

function setup() {
  const clock = { at: 1_000_000 };
  const limiter = new FailedTryLimiter({ now: () => clock.at });
  const fail = (times: number, key = KEY) => {
    for (let n = 0; n < times; n += 1) limiter.recordFailure(key);
  };
  return { clock, limiter, fail };
}

const throwing = (error: Error) => () => {
  throw error;
};

describe('FailedTryLimiter', () => {
  it('allows the try after 29 failures and refuses the one after 30', () => {
    const { limiter, fail } = setup();
    fail(29);
    expect(limiter.check(KEY)).toEqual({ allowed: true });

    fail(1);

    expect(limiter.check(KEY)).toEqual({ allowed: false, retryAfterSeconds: 60 });
  });

  it('asks for at least one second just before the window ends', () => {
    const { clock, limiter, fail } = setup();
    fail(30);
    clock.at += 59_999;

    expect(limiter.check(KEY)).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it('allows again 60 seconds after the first failure', () => {
    const { clock, limiter, fail } = setup();
    fail(30);
    clock.at += 60_000;

    expect(limiter.check(KEY)).toEqual({ allowed: true });
  });

  it('keeps each key apart', () => {
    const { limiter, fail } = setup();
    fail(30);

    expect(limiter.check('client-b')).toEqual({ allowed: true });
  });
});

describe('guardFailedTries', () => {
  it('counts session_not_found', () => {
    const { limiter, fail } = setup();
    fail(29);

    expect(() => guardFailedTries(limiter, KEY, throwing(new SessionNotFoundError()))).toThrow(
      SessionNotFoundError,
    );
    expect(limiter.check(KEY).allowed).toBe(false);
  });

  it('does not count another refusal or a success', () => {
    const { limiter, fail } = setup();
    fail(29);

    expect(() => guardFailedTries(limiter, KEY, throwing(new SessionFullError()))).toThrow(
      SessionFullError,
    );
    expect(guardFailedTries(limiter, KEY, () => 'found')).toBe('found');
    expect(limiter.check(KEY).allowed).toBe(true);
  });

  it('refuses a limited key without trying and without counting', () => {
    const { clock, limiter, fail } = setup();
    fail(30);
    clock.at += 30_000;
    let tried = false;

    expect(() => guardFailedTries(limiter, KEY, () => (tried = true))).toThrow(RateLimitedError);
    expect(tried).toBe(false);
    clock.at += 30_000;
    expect(limiter.check(KEY).allowed).toBe(true);
  });

  it('runs the try without a limiter', () => {
    expect(guardFailedTries(undefined, KEY, () => 7)).toBe(7);
  });
});
