import { createHmac, randomBytes } from 'node:crypto';

/** Per-IP rules of the library limiter, by path below the auth mount. Windows are in seconds. */
export const SIGN_IN_RATE_RULE = { window: 60, max: 5 } as const;
export const SIGN_UP_RATE_RULE = { window: 60, max: 3 } as const;
export const EMAIL_MAIL_RATE_RULE = { window: 60, max: 3 } as const;
/** The reset submission runs the password policy (and so the breach lookup) before the token check. */
export const RESET_PASSWORD_RATE_RULE = { window: 60, max: 5 } as const;
export const CURRENT_PASSWORD_RATE_RULE = { window: 60, max: 5 } as const;
export const DEFAULT_RATE_RULE = { window: 10, max: 100 } as const;

export const RATE_LIMIT_CUSTOM_RULES: Record<string, { window: number; max: number }> = {
  '/sign-in/email': SIGN_IN_RATE_RULE,
  '/sign-up/email': SIGN_UP_RATE_RULE,
  '/send-verification-email': EMAIL_MAIL_RATE_RULE,
  '/request-password-reset': EMAIL_MAIL_RATE_RULE,
  '/reset-password': RESET_PASSWORD_RATE_RULE,
  '/change-email': EMAIL_MAIL_RATE_RULE,
  // Both check the current password, so a stolen session cannot guess it quickly.
  '/change-password': CURRENT_PASSWORD_RATE_RULE,
  '/delete-user': CURRENT_PASSWORD_RATE_RULE,
};

export const EMAIL_SEND_MAX = 3;
export const EMAIL_SEND_WINDOW_MS = 3_600_000;
export const SIGN_IN_MAX_FAILURES = 10;
export const SIGN_IN_LOCK_MS = 900_000;
export const LIMITER_MAX_ENTRIES = 10_000;

/** How the client IP is read, for the library limiter and the invitation limiter alike. */
export const AUTH_IP_ADDRESS_OPTIONS = { ipAddressHeaders: ['x-forwarded-for'] };

const HMAC_KEY_BYTES = 32;

export interface LimiterOptions {
  /** The clock in milliseconds; tests pass a fake one. */
  now?: () => number;
}

/** K1: the form in which two spellings of one address share a counter. */
export function normalizeEmailKey(email: string): string {
  return email.normalize('NFKC').trim().toLowerCase();
}

/** K2: the map key is a keyed hash, so the address itself is never held by a limiter. */
export function createKeyer(): (email: string) => string {
  const secret = randomBytes(HMAC_KEY_BYTES);
  return (email) => createHmac('sha256', secret).update(normalizeEmailKey(email)).digest('hex');
}

/**
 * Removes the entries that are no longer needed, then, when the map is still full, the one that is
 * cheapest to lose (lowest rank, then oldest update), so the map never passes the cap.
 */
export function makeRoom<Entry extends { updatedAt: number }>(
  map: Map<string, Entry>,
  isExpired: (entry: Entry) => boolean,
  rank: (entry: Entry) => number,
): void {
  for (const [key, entry] of map) {
    if (isExpired(entry)) map.delete(key);
  }
  if (map.size < LIMITER_MAX_ENTRIES) return;
  let victim: string | undefined;
  let victimRank = Infinity;
  let victimUpdate = Infinity;
  for (const [key, entry] of map) {
    const entryRank = rank(entry);
    if (entryRank < victimRank || (entryRank === victimRank && entry.updatedAt < victimUpdate)) {
      victim = key;
      victimRank = entryRank;
      victimUpdate = entry.updatedAt;
    }
  }
  if (victim !== undefined) map.delete(victim);
}

interface SendEntry {
  times: number[];
  updatedAt: number;
}

/** Each kind of mail has its own counter, so one kind can never use up another's allowance. */
export type MailPurpose = 'verification' | 'sign-up-notice' | 'reset-password' | 'change-email';

/** At most `EMAIL_SEND_MAX` mails of one purpose per target email in any rolling window. */
export class EmailSendLimiter {
  private readonly entries = new Map<string, SendEntry>();
  private readonly keyOf = createKeyer();
  private readonly now: () => number;

  constructor(options: LimiterOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  /** True and records the time when a slot is free; false and nothing recorded otherwise. */
  tryConsume(email: string, purpose: MailPurpose): boolean {
    const now = this.now();
    const key = `${purpose}:${this.keyOf(email)}`;
    const entry = this.entries.get(key);
    if (!entry) {
      makeRoom(
        this.entries,
        (other) => now - other.updatedAt >= EMAIL_SEND_WINDOW_MS,
        () => 0,
      );
      this.entries.set(key, { times: [now], updatedAt: now });
      return true;
    }
    entry.times = entry.times.filter((time) => now - time < EMAIL_SEND_WINDOW_MS);
    if (entry.times.length >= EMAIL_SEND_MAX) return false;
    entry.times.push(now);
    entry.updatedAt = now;
    return true;
  }
}

interface FailureEntry {
  failures: number;
  /** 0 while not locked. */
  lockedUntil: number;
  /** Sign-ins reserved and not yet settled; they count against the failure budget. */
  pending: number;
  updatedAt: number;
}

/**
 * Locks an email for `SIGN_IN_LOCK_MS` after `SIGN_IN_MAX_FAILURES` consecutive failures. A caller
 * takes a reservation with `reserve` before the library call and settles it exactly once with
 * `release`, `recordFailure` or `recordSuccess`, so concurrent attempts cannot pass the budget.
 */
export class SignInThrottle {
  private readonly entries = new Map<string, FailureEntry>();
  private readonly keyOf = createKeyer();
  private readonly now: () => number;

  constructor(options: LimiterOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Test and diagnostic helper; production code decides through `reserve`. */
  isLocked(email: string): boolean {
    const entry = this.entries.get(this.keyOf(email));
    return entry !== undefined && entry.lockedUntil > this.now();
  }

  /** False when the email is locked or failures plus reservations already reach the maximum. */
  reserve(email: string): boolean {
    const now = this.now();
    const entry = this.freshEntry(this.keyOf(email), now);
    if (entry.lockedUntil > now) return false;
    if (entry.failures + entry.pending >= SIGN_IN_MAX_FAILURES) return false;
    entry.pending += 1;
    return true;
  }

  /** Gives a reservation back without counting anything. */
  release(email: string): void {
    const key = this.keyOf(email);
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.pending = Math.max(0, entry.pending - 1);
    if (isIdle(entry)) this.entries.delete(key);
  }

  /** `'locked'` on the failure that starts a lockout, `'already-locked'` when one was running. */
  recordFailure(email: string): 'counted' | 'locked' | 'already-locked' {
    const now = this.now();
    const entry = this.freshEntry(this.keyOf(email), now);
    entry.pending = Math.max(0, entry.pending - 1);
    if (entry.lockedUntil > now) return 'already-locked';
    entry.failures += 1;
    entry.updatedAt = now;
    if (entry.failures < SIGN_IN_MAX_FAILURES) return 'counted';
    entry.lockedUntil = now + SIGN_IN_LOCK_MS;
    return 'locked';
  }

  recordSuccess(email: string): void {
    const key = this.keyOf(email);
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.pending = Math.max(0, entry.pending - 1);
    entry.failures = 0;
    entry.lockedUntil = 0;
    if (isIdle(entry)) this.entries.delete(key);
  }

  /** The entry of a key, created when missing and cleared when its count or lockout is stale. */
  private freshEntry(key: string, now: number): FailureEntry {
    let entry = this.entries.get(key);
    if (entry && isFailureStale(entry, now)) {
      entry.failures = 0;
      entry.lockedUntil = 0;
    }
    if (!entry) {
      // Entries with a reservation or lockout are evicted last. When every entry has a reservation,
      // the oldest one goes and its in-flight attempt falls outside the budget; that needs 10,000
      // emails in flight at once, which the per-IP limit bounds.
      makeRoom(
        this.entries,
        (other) => other.pending === 0 && isFailureStale(other, now),
        (other) => (other.lockedUntil > now || other.pending > 0 ? 1 : 0),
      );
      entry = { failures: 0, lockedUntil: 0, pending: 0, updatedAt: now };
      this.entries.set(key, entry);
    }
    return entry;
  }
}

function isIdle(entry: FailureEntry): boolean {
  return entry.pending === 0 && entry.failures === 0 && entry.lockedUntil === 0;
}

/** A lockout that has ended, or an unlocked count idle for the lock time since the last failure. */
function isFailureStale(entry: FailureEntry, now: number): boolean {
  if (entry.lockedUntil !== 0) return entry.lockedUntil <= now;
  return entry.failures > 0 && now - entry.updatedAt >= SIGN_IN_LOCK_MS;
}
