import { describe, expect, it } from 'vitest';
import { LIMITER_MAX_ENTRIES } from '../auth/limits.js';
import { RateLimitedError } from '../errors.js';
import {
  COPY_MAX_PER_HOUR,
  COPY_WINDOW_MS,
  PresentationCopyLimiter,
} from './presentation-copy-limiter.js';

const START = 1_700_000_000_000;

function setup() {
  const clock = { now: START };
  const limiter = new PresentationCopyLimiter({ now: () => clock.now });
  return { clock, limiter };
}

function useUp(limiter: PresentationCopyLimiter, userId: string, count: number): void {
  for (let i = 0; i < count; i += 1) limiter.count(userId);
}

const refusal = (work: () => unknown): RateLimitedError => {
  try {
    work();
  } catch (error) {
    if (error instanceof RateLimitedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('PresentationCopyLimiter', () => {
  it('allows 30 counted requests and refuses the 31st with a whole-second wait', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', COPY_MAX_PER_HOUR);
    clock.now += 1500;

    const error = refusal(() => limiter.count('ada'));

    expect(error.retryAfterSeconds).toBe(Math.ceil((COPY_WINDOW_MS - 1500) / 1000));
  });

  it('accepts a request again one hour after the oldest counted one', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', COPY_MAX_PER_HOUR);
    clock.now += COPY_WINDOW_MS;

    expect(() => limiter.count('ada')).not.toThrow();
  });

  it('refuses just before the hour is over with a wait of one second', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', COPY_MAX_PER_HOUR);
    clock.now += COPY_WINDOW_MS - 1;

    expect(refusal(() => limiter.count('ada')).retryAfterSeconds).toBe(1);
  });

  it('keeps the count of another user separate', () => {
    const { limiter } = setup();
    useUp(limiter, 'ada', COPY_MAX_PER_HOUR);

    expect(() => limiter.count('grace')).not.toThrow();
  });

  it('does not count a refused request', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', COPY_MAX_PER_HOUR);
    clock.now += 1000;
    refusal(() => limiter.count('ada'));
    clock.now = START + COPY_WINDOW_MS;

    // Had the refused request been counted, it would still be in the window and block the 30th.
    expect(() => useUp(limiter, 'ada', COPY_MAX_PER_HOUR)).not.toThrow();
  });

  it('counts a window that slides: only requests of the last hour count', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', COPY_MAX_PER_HOUR - 1);
    clock.now += COPY_WINDOW_MS / 2;
    limiter.count('ada');
    clock.now = START + COPY_WINDOW_MS;

    useUp(limiter, 'ada', COPY_MAX_PER_HOUR - 1);

    expect(refusal(() => limiter.count('ada')).retryAfterSeconds).toBe(COPY_WINDOW_MS / 2 / 1000);
  });

  it('stays within the entry cap when more users than the cap count once', () => {
    const { clock, limiter } = setup();
    for (let i = 0; i < LIMITER_MAX_ENTRIES + 5; i += 1) {
      clock.now += 1;
      limiter.count(`user-${i}`);
    }

    expect(() => limiter.count('user-late')).not.toThrow();
    // The first user was the cheapest to lose, so it starts from zero again.
    expect(() => useUp(limiter, 'user-0', COPY_MAX_PER_HOUR)).not.toThrow();
  });
});
