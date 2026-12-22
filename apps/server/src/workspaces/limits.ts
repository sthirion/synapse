import { makeRoom, type LimiterOptions } from '../auth/limits.js';

export const WORKSPACE_CREATE_MAX = 10;
export const WORKSPACE_CREATE_WINDOW_MS = 3_600_000;

interface CreateEntry {
  times: number[];
  updatedAt: number;
}

export type CreateAttempt = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * At most `WORKSPACE_CREATE_MAX` workspace creates per user in any rolling window. In memory, per
 * process, keyed by user id (an id is not personal data).
 */
export class CreateWorkspaceLimiter {
  private readonly entries = new Map<string, CreateEntry>();
  private readonly now: () => number;

  constructor(options: LimiterOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Records the time and allows when a slot is free; otherwise records nothing and says how long to wait. */
  tryConsume(userId: string): CreateAttempt {
    const now = this.now();
    const entry = this.entries.get(userId);
    if (!entry) {
      makeRoom(
        this.entries,
        (other) => now - other.updatedAt >= WORKSPACE_CREATE_WINDOW_MS,
        () => 0,
      );
      this.entries.set(userId, { times: [now], updatedAt: now });
      return { allowed: true };
    }
    entry.times = entry.times.filter((time) => now - time < WORKSPACE_CREATE_WINDOW_MS);
    const oldest = entry.times[0];
    if (entry.times.length >= WORKSPACE_CREATE_MAX && oldest !== undefined) {
      const waitMs = oldest + WORKSPACE_CREATE_WINDOW_MS - now;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
    }
    entry.times.push(now);
    entry.updatedAt = now;
    return { allowed: true };
  }
}
