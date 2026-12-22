import { describe, expect, it, vi } from 'vitest';

// The library reads NODE_ENV once at import, so production is simulated by its answer: no
// trustworthy client IP (null).
vi.mock('better-auth/api', () => ({ getIP: () => null }));

const { UNKNOWN_CLIENT_KEY, clientIpKey } = await import('./invitation-limits.js');

describe('clientIpKey in production without a trustworthy IP', () => {
  it('uses one constant that is not an IP address', () => {
    expect(clientIpKey(new Headers())).toBe(UNKNOWN_CLIENT_KEY);
    expect(UNKNOWN_CLIENT_KEY).not.toMatch(/^[0-9a-f.:]+$/i);
  });
});
