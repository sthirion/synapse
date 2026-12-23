import { describe, expect, it } from 'vitest';
import { RateLimitedError } from '../errors.js';
import {
  ImageUploadLimiter,
  UPLOAD_GLOBAL_SLOTS,
  UPLOAD_MAX_PER_HOUR,
  UPLOAD_WINDOW_MS,
} from './image-upload-limiter.js';

const START = 1_700_000_000_000;

function setup() {
  const clock = { now: START };
  const limiter = new ImageUploadLimiter({ now: () => clock.now });
  return { clock, limiter };
}

/** Starts and finishes `count` uploads of a user, one after the other. */
function useUp(limiter: ImageUploadLimiter, userId: string, count: number): void {
  for (let i = 0; i < count; i += 1) limiter.begin(userId).release();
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

describe('ImageUploadLimiter hourly limit', () => {
  it('allows 30 counted uploads and refuses the 31st with a whole-second wait', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', UPLOAD_MAX_PER_HOUR);
    clock.now += 1500;

    const error = refusal(() => limiter.begin('ada'));

    expect(error.retryAfterSeconds).toBe(Math.ceil((UPLOAD_WINDOW_MS - 1500) / 1000));
  });

  it('accepts an upload again one hour after the oldest counted one', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', UPLOAD_MAX_PER_HOUR);
    clock.now += UPLOAD_WINDOW_MS;

    expect(() => limiter.begin('ada')).not.toThrow();
  });

  it('refuses just before the hour is over', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', UPLOAD_MAX_PER_HOUR);
    clock.now += UPLOAD_WINDOW_MS - 1;

    expect(refusal(() => limiter.begin('ada')).retryAfterSeconds).toBe(1);
  });

  it('keeps the count of another user separate', () => {
    const { limiter } = setup();
    useUp(limiter, 'ada', UPLOAD_MAX_PER_HOUR);

    expect(() => limiter.begin('grace')).not.toThrow();
  });

  it('does not count a refused request', () => {
    const { clock, limiter } = setup();
    useUp(limiter, 'ada', UPLOAD_MAX_PER_HOUR);
    clock.now += 1000;
    refusal(() => limiter.begin('ada'));
    clock.now = START + UPLOAD_WINDOW_MS;

    // Had the refused request been counted, it would still be in the window and block the 30th.
    expect(() => useUp(limiter, 'ada', UPLOAD_MAX_PER_HOUR)).not.toThrow();
  });
});

describe('ImageUploadLimiter in-flight limit', () => {
  it('refuses a third upload in flight with Retry-After 5, without counting it', () => {
    const { limiter } = setup();
    const first = limiter.begin('ada');
    limiter.begin('ada');

    expect(refusal(() => limiter.begin('ada')).retryAfterSeconds).toBe(5);

    first.release();
    useUp(limiter, 'ada', UPLOAD_MAX_PER_HOUR - 2 - 1);
    expect(() => limiter.begin('ada')).not.toThrow();
  });

  it('does not count in-flight slots of another user', () => {
    const { limiter } = setup();
    limiter.begin('ada');
    limiter.begin('ada');

    expect(() => limiter.begin('grace')).not.toThrow();
  });

  it('releases the slot once, however often release is called', () => {
    const { limiter } = setup();
    const permit = limiter.begin('ada');
    limiter.begin('ada');

    permit.release();
    permit.release();

    expect(limiter.inFlight('ada')).toBe(1);
  });

  it('forgets a user with nothing in flight', () => {
    const { limiter } = setup();

    limiter.begin('ada').release();

    expect(limiter.inFlight('ada')).toBe(0);
  });
});

describe('ImageUploadLimiter global slots', () => {
  it('hands out ten slots and refuses the eleventh with Retry-After 5', () => {
    const { limiter } = setup();
    for (let i = 0; i < UPLOAD_GLOBAL_SLOTS; i += 1) limiter.acquireGlobal();

    expect(refusal(() => limiter.acquireGlobal()).retryAfterSeconds).toBe(5);
  });

  it('frees a slot on release, once', () => {
    const { limiter } = setup();
    const permits = Array.from({ length: UPLOAD_GLOBAL_SLOTS }, () => limiter.acquireGlobal());

    permits[0]?.release();
    permits[0]?.release();

    expect(limiter.globalSlotsHeld).toBe(UPLOAD_GLOBAL_SLOTS - 1);
  });
});

describe('ImageUploadLimiter processing', () => {
  it('runs at most two at once and the third waits', async () => {
    const { limiter } = setup();
    let running = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const work = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => gates.push(resolve));
      running -= 1;
    };

    const all = [
      limiter.runProcessing(work),
      limiter.runProcessing(work),
      limiter.runProcessing(work),
    ];
    await Promise.resolve();
    expect(gates).toHaveLength(2);
    gates[0]?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(gates).toHaveLength(3);
    gates[1]?.();
    gates[2]?.();
    await Promise.all(all);

    expect(peak).toBe(2);
  });

  it('frees its place when the work throws', async () => {
    const { limiter } = setup();
    await limiter.runProcessing(() => Promise.reject(new Error('boom'))).catch(() => undefined);
    await limiter.runProcessing(() => Promise.reject(new Error('boom'))).catch(() => undefined);

    await expect(limiter.runProcessing(() => Promise.resolve('done'))).resolves.toBe('done');
  });

  it('returns what the work returns', async () => {
    const { limiter } = setup();

    await expect(limiter.runProcessing(() => Promise.resolve(42))).resolves.toBe(42);
  });
});
