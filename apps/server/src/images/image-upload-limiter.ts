import { makeRoom, type LimiterOptions } from '../auth/limits.js';
import { RateLimitedError } from '../errors.js';

export const UPLOAD_MAX_PER_HOUR = 30;
export const UPLOAD_WINDOW_MS = 3_600_000;
export const UPLOAD_IN_FLIGHT_MAX_PER_USER = 2;
export const UPLOAD_GLOBAL_SLOTS = 10;
export const UPLOAD_PROCESSING_MAX = 2;
/** The `Retry-After` of a refusal that has no rolling window: a slot frees up soon. */
export const UPLOAD_BUSY_RETRY_SECONDS = 5;

interface HourEntry {
  times: number[];
  updatedAt: number;
}

/** A held slot; releasing twice is harmless. */
export interface UploadPermit {
  release(): void;
}

function onceOnly(release: () => void): UploadPermit {
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      release();
    },
  };
}

/**
 * The limits of the upload route, in memory and per process: at most `UPLOAD_MAX_PER_HOUR` counted
 * uploads per user in a rolling hour, two in flight per user, ten global slots for buffered bodies
 * and two images in sharp at once.
 */
export class ImageUploadLimiter {
  private readonly hours = new Map<string, HourEntry>();
  private readonly inFlightByUser = new Map<string, number>();
  private globalHeld = 0;
  private processing = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly now: () => number;

  constructor(options: LimiterOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  inFlight(userId: string): number {
    return this.inFlightByUser.get(userId) ?? 0;
  }

  get globalSlotsHeld(): number {
    return this.globalHeld;
  }

  /**
   * Called before the body is read. Refuses with `Retry-After: 5` when the user has two uploads in
   * flight (not counted), then with the wait for the oldest counted one when 30 are used up;
   * otherwise counts this upload and takes an in-flight slot.
   */
  begin(userId: string): UploadPermit {
    if (this.inFlight(userId) >= UPLOAD_IN_FLIGHT_MAX_PER_USER) {
      throw new RateLimitedError(UPLOAD_BUSY_RETRY_SECONDS);
    }
    this.count(userId);
    this.inFlightByUser.set(userId, this.inFlight(userId) + 1);
    return onceOnly(() => {
      const left = this.inFlight(userId) - 1;
      if (left <= 0) this.inFlightByUser.delete(userId);
      else this.inFlightByUser.set(userId, left);
    });
  }

  /** Taken once the body is buffered and its file part checked; refuses when all are taken. */
  acquireGlobal(): UploadPermit {
    if (this.globalHeld >= UPLOAD_GLOBAL_SLOTS) {
      throw new RateLimitedError(UPLOAD_BUSY_RETRY_SECONDS);
    }
    this.globalHeld += 1;
    return onceOnly(() => {
      this.globalHeld -= 1;
    });
  }

  /** Runs `work` when fewer than two others run; otherwise waits for a free place in line. */
  async runProcessing<Result>(work: () => Promise<Result>): Promise<Result> {
    if (this.processing >= UPLOAD_PROCESSING_MAX) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.processing += 1;
    }
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      // The place passes straight to the next waiter, so the count stays at its level.
      if (next) next();
      else this.processing -= 1;
    }
  }

  private count(userId: string): void {
    const now = this.now();
    const entry = this.hours.get(userId);
    if (!entry) {
      makeRoom(
        this.hours,
        (other) => now - other.updatedAt >= UPLOAD_WINDOW_MS,
        () => 0,
      );
      this.hours.set(userId, { times: [now], updatedAt: now });
      return;
    }
    entry.times = entry.times.filter((time) => now - time < UPLOAD_WINDOW_MS);
    const oldest = entry.times[0];
    if (entry.times.length >= UPLOAD_MAX_PER_HOUR && oldest !== undefined) {
      const waitMs = oldest + UPLOAD_WINDOW_MS - now;
      throw new RateLimitedError(Math.max(1, Math.ceil(waitMs / 1000)));
    }
    entry.times.push(now);
    entry.updatedAt = now;
  }
}
