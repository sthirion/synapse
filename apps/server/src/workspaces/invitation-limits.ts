import { getIP } from 'better-auth/api';
import type { BetterAuthOptions } from 'better-auth';
import {
  AUTH_IP_ADDRESS_OPTIONS,
  createKeyer,
  makeRoom,
  type LimiterOptions,
} from '../auth/limits.js';

export const INVITE_WORKSPACE_MAX = 20;
export const INVITE_ADDRESS_MAX = 3;
export const INVITE_WINDOW_MS = 3_600_000;
export const INVITE_IP_MAX = 30;
export const INVITE_IP_WINDOW_MS = 60_000;
/**
 * The key of every request without a trustworthy client IP in production. It is not an IP address,
 * so it can never equal the key of a real client.
 */
export const UNKNOWN_CLIENT_KEY = 'unknown-client';

const IP_OPTIONS = {
  advanced: { ipAddress: AUTH_IP_ADDRESS_OPTIONS },
} satisfies Pick<BetterAuthOptions, 'advanced'>;

/** The per-IP key, by the rule of the auth limiter (`getIP`); no usable address shares one key. */
export function clientIpKey(headers: Headers): string {
  return getIP(headers, IP_OPTIONS) ?? UNKNOWN_CLIENT_KEY;
}

export type LimitCheck = { allowed: true } | { allowed: false; retryAfterSeconds: number };

interface WindowEntry {
  times: number[];
  updatedAt: number;
}

/** Rolling-window counts per key, with a check that records nothing and a separate record. */
export class SlidingWindows {
  private readonly entries = new Map<string, WindowEntry>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /** Milliseconds until a slot is free for the key; 0 when one is free now. */
  waitMs(key: string): number {
    const now = this.now();
    const entry = this.entries.get(key);
    if (!entry) return 0;
    entry.times = entry.times.filter((time) => now - time < this.windowMs);
    const oldest = entry.times[0];
    if (entry.times.length < this.max || oldest === undefined) return 0;
    return oldest + this.windowMs - now;
  }

  record(key: string): void {
    const now = this.now();
    const entry = this.entries.get(key);
    if (entry) {
      entry.times = entry.times.filter((time) => now - time < this.windowMs);
      entry.times.push(now);
      entry.updatedAt = now;
      return;
    }
    makeRoom(
      this.entries,
      (other) => now - other.updatedAt >= this.windowMs,
      () => 0,
    );
    this.entries.set(key, { times: [now], updatedAt: now });
  }
}

export function toCheck(waitMs: number): LimitCheck {
  return waitMs > 0
    ? { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) }
    : { allowed: true };
}

/**
 * At most 20 invites or resends per workspace and 3 per (workspace, address) in any rolling hour.
 * `check` records nothing; the caller calls `record` once the write has committed, with no `await`
 * between the two, so a refused or failed request uses no slot. The address key is a keyed hash.
 */
export class InvitationLimiter {
  private readonly perWorkspace: SlidingWindows;
  private readonly perAddress: SlidingWindows;
  private readonly keyOf = createKeyer();

  constructor(options: LimiterOptions = {}) {
    const now = options.now ?? Date.now;
    this.perWorkspace = new SlidingWindows(INVITE_WORKSPACE_MAX, INVITE_WINDOW_MS, now);
    this.perAddress = new SlidingWindows(INVITE_ADDRESS_MAX, INVITE_WINDOW_MS, now);
  }

  get size(): { workspaces: number; addresses: number } {
    return { workspaces: this.perWorkspace.size, addresses: this.perAddress.size };
  }

  /** When both limits are used up, the wait is until both have a free slot (the larger one). */
  check(workspaceId: string, email: string): LimitCheck {
    return toCheck(
      Math.max(
        this.perWorkspace.waitMs(workspaceId),
        this.perAddress.waitMs(this.addressKey(workspaceId, email)),
      ),
    );
  }

  record(workspaceId: string, email: string): void {
    this.perWorkspace.record(workspaceId);
    this.perAddress.record(this.addressKey(workspaceId, email));
  }

  private addressKey(workspaceId: string, email: string): string {
    return this.keyOf(`${workspaceId}\n${email}`);
  }
}

/** At most 30 requests per client IP key in any rolling 60 s; a refused request records nothing. */
export class InvitationIpLimiter {
  private readonly windows: SlidingWindows;

  constructor(options: LimiterOptions = {}) {
    this.windows = new SlidingWindows(INVITE_IP_MAX, INVITE_IP_WINDOW_MS, options.now ?? Date.now);
  }

  get size(): number {
    return this.windows.size;
  }

  tryConsume(key: string): LimitCheck {
    const check = toCheck(this.windows.waitMs(key));
    if (check.allowed) this.windows.record(key);
    return check;
  }
}
