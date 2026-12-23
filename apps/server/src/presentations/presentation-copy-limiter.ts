import { makeRoom, type LimiterOptions } from '../auth/limits.js';
import { RateLimitedError } from '../errors.js';

export const COPY_MAX_PER_HOUR = 30;
export const COPY_WINDOW_MS = 3_600_000;

interface HourEntry {
  times: number[];
  updatedAt: number;
}

/**
 * The rate limit shared by the duplicate and copy routes, in memory and per process: at most
 * `COPY_MAX_PER_HOUR` counted requests per user in a rolling hour.
 */
export class PresentationCopyLimiter {
  private readonly hours = new Map<string, HourEntry>();
  private readonly now: () => number;

  constructor(options: LimiterOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** Counts one request, or refuses with the wait for the oldest counted one (nothing counted). */
  count(userId: string): void {
    const now = this.now();
    const entry = this.hours.get(userId);
    if (!entry) {
      makeRoom(
        this.hours,
        (other) => now - other.updatedAt >= COPY_WINDOW_MS,
        () => 0,
      );
      this.hours.set(userId, { times: [now], updatedAt: now });
      return;
    }
    entry.times = entry.times.filter((time) => now - time < COPY_WINDOW_MS);
    const oldest = entry.times[0];
    if (entry.times.length >= COPY_MAX_PER_HOUR && oldest !== undefined) {
      const waitMs = oldest + COPY_WINDOW_MS - now;
      throw new RateLimitedError(Math.max(1, Math.ceil(waitMs / 1000)));
    }
    entry.times.push(now);
    entry.updatedAt = now;
  }
}
