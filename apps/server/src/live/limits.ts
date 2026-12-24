import type { LimiterOptions } from '../auth/limits.js';
import { RateLimitedError, SessionNotFoundError } from '../errors.js';
import { SlidingWindows, toCheck, type LimitCheck } from '../workspaces/invitation-limits.js';

export const FAILED_TRY_MAX = 30;
export const FAILED_TRY_WINDOW_MS = 60_000;

/**
 * At most 30 failed tries per client IP key in any rolling 60 s. `check` records nothing, so only
 * what the caller reports with `recordFailure` counts. In memory; a restart starts from zero.
 */
export class FailedTryLimiter {
  private readonly windows: SlidingWindows;

  constructor(options: LimiterOptions = {}) {
    this.windows = new SlidingWindows(
      FAILED_TRY_MAX,
      FAILED_TRY_WINDOW_MS,
      options.now ?? Date.now,
    );
  }

  check(key: string): LimitCheck {
    return toCheck(this.windows.waitMs(key));
  }

  recordFailure(key: string): void {
    this.windows.record(key);
  }
}

/**
 * Runs one try for a code or a token: a limited key is refused before anything is looked up, and
 * only `404 session_not_found` counts. `attempt` is synchronous, so no other request can slip in
 * between the check and the record.
 */
export function guardFailedTries<Result>(
  limiter: FailedTryLimiter | undefined,
  key: string,
  attempt: () => Result,
): Result {
  const check = limiter?.check(key);
  if (check && !check.allowed) throw new RateLimitedError(check.retryAfterSeconds);
  try {
    return attempt();
  } catch (error) {
    if (error instanceof SessionNotFoundError) limiter?.recordFailure(key);
    throw error;
  }
}
