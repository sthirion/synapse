import { describe, expect, it } from 'vitest';
import {
  INVITE_ADDRESS_MAX,
  INVITE_IP_MAX,
  INVITE_IP_WINDOW_MS,
  INVITE_WINDOW_MS,
  INVITE_WORKSPACE_MAX,
  InvitationIpLimiter,
  InvitationLimiter,
  clientIpKey,
} from './invitation-limits.js';
import { LIMITER_MAX_ENTRIES } from '../auth/limits.js';

function clock(start = 1_000_000) {
  let time = start;
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

const forwarded = (value: string): Headers => new Headers({ 'x-forwarded-for': value });

describe('InvitationLimiter', () => {
  it('allows when nothing was recorded', () => {
    expect(new InvitationLimiter().check('w1', 'ada@example.com')).toEqual({ allowed: true });
  });

  it('records nothing in check', () => {
    const limiter = new InvitationLimiter();

    for (let i = 0; i < 10; i += 1) limiter.check('w1', 'ada@example.com');

    expect(limiter.size).toEqual({ workspaces: 0, addresses: 0 });
  });

  it('refuses the 4th record for one address and allows another address', () => {
    const limiter = new InvitationLimiter();
    for (let i = 0; i < INVITE_ADDRESS_MAX; i += 1) limiter.record('w1', 'ada@example.com');

    expect(limiter.check('w1', 'ada@example.com').allowed).toBe(false);
    expect(limiter.check('w1', 'grace@example.com')).toEqual({ allowed: true });
    expect(limiter.check('w2', 'ada@example.com')).toEqual({ allowed: true });
  });

  it('treats two spellings of one address as one address', () => {
    const limiter = new InvitationLimiter();
    for (let i = 0; i < INVITE_ADDRESS_MAX; i += 1) limiter.record('w1', 'ADA@Example.com');

    expect(limiter.check('w1', 'ada@example.com').allowed).toBe(false);
  });

  it('refuses the 21st record in one workspace and not in another', () => {
    const limiter = new InvitationLimiter();
    for (let i = 0; i < INVITE_WORKSPACE_MAX; i += 1) limiter.record('w1', `a${i}@example.com`);

    expect(limiter.check('w1', 'new@example.com').allowed).toBe(false);
    expect(limiter.check('w2', 'new@example.com')).toEqual({ allowed: true });
  });

  it('allows again once the window has passed', () => {
    const time = clock();
    const limiter = new InvitationLimiter({ now: time.now });
    for (let i = 0; i < INVITE_WORKSPACE_MAX; i += 1) limiter.record('w1', `a${i}@example.com`);

    time.advance(INVITE_WINDOW_MS);

    expect(limiter.check('w1', 'new@example.com')).toEqual({ allowed: true });
  });

  it('is still refused one millisecond before the window passes', () => {
    const time = clock();
    const limiter = new InvitationLimiter({ now: time.now });
    for (let i = 0; i < INVITE_WORKSPACE_MAX; i += 1) limiter.record('w1', `a${i}@example.com`);

    time.advance(INVITE_WINDOW_MS - 1);

    expect(limiter.check('w1', 'new@example.com')).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
  });

  it('reports the wait until the oldest slot leaves, in whole seconds rounded up', () => {
    const time = clock();
    const limiter = new InvitationLimiter({ now: time.now });
    limiter.record('w1', 'a0@example.com');
    time.advance(1000);
    for (let i = 1; i < INVITE_WORKSPACE_MAX; i += 1) limiter.record('w1', `a${i}@example.com`);
    time.advance(500);

    expect(limiter.check('w1', 'new@example.com')).toEqual({
      allowed: false,
      retryAfterSeconds: Math.ceil((INVITE_WINDOW_MS - 1500) / 1000),
    });
  });

  it('takes the address wait when it is longer than the workspace wait', () => {
    const time = clock();
    const limiter = new InvitationLimiter({ now: time.now });
    // The workspace's oldest slot is early; ada's three slots come later.
    limiter.record('w1', 'early@example.com');
    time.advance(1_000_000);
    for (let i = 0; i < INVITE_ADDRESS_MAX; i += 1) limiter.record('w1', 'ada@example.com');
    for (let i = 0; i < INVITE_WORKSPACE_MAX - 1 - INVITE_ADDRESS_MAX; i += 1) {
      limiter.record('w1', `a${i}@example.com`);
    }
    // Workspace: 20 slots, oldest at t0. Address: 3 slots, oldest at t0 + 1_000_000.
    const result = limiter.check('w1', 'ada@example.com');

    expect(result).toEqual({
      allowed: false,
      retryAfterSeconds: Math.ceil(INVITE_WINDOW_MS / 1000),
    });
    // A fresh address in the same workspace only waits for the workspace slot (the shorter wait).
    expect(limiter.check('w1', 'fresh@example.com')).toEqual({
      allowed: false,
      retryAfterSeconds: Math.ceil((INVITE_WINDOW_MS - 1_000_000) / 1000),
    });
  });

  it('does not let a refused check change later waits', () => {
    const time = clock();
    const limiter = new InvitationLimiter({ now: time.now });
    for (let i = 0; i < INVITE_ADDRESS_MAX; i += 1) limiter.record('w1', 'ada@example.com');
    limiter.check('w1', 'ada@example.com');
    time.advance(INVITE_WINDOW_MS);

    expect(limiter.check('w1', 'ada@example.com')).toEqual({ allowed: true });
  });

  it('holds no address in its keys', () => {
    const limiter = new InvitationLimiter();
    limiter.record('w1', 'ada@example.com');

    const addressKeys = mapKeysOf(limiter, 'perAddress');
    const workspaceKeys = mapKeysOf(limiter, 'perWorkspace');

    expect(addressKeys).toHaveLength(1);
    expect(addressKeys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect([...addressKeys, ...workspaceKeys].join('|')).not.toContain('ada@example.com');
  });

  it('caps the address map at the entry limit', () => {
    const limiter = new InvitationLimiter();

    for (let i = 0; i < LIMITER_MAX_ENTRIES + 5; i += 1) limiter.record(`w${i}`, 'ada@example.com');

    expect(limiter.size.addresses).toBe(LIMITER_MAX_ENTRIES);
    expect(limiter.size.workspaces).toBe(LIMITER_MAX_ENTRIES);
  });
});

function mapKeysOf(limiter: InvitationLimiter, field: 'perAddress' | 'perWorkspace'): string[] {
  const windows = (limiter as unknown as Record<string, { entries: Map<string, unknown> }>)[field];
  return [...(windows?.entries.keys() ?? [])];
}

describe('InvitationIpLimiter', () => {
  it('allows 30 and refuses the 31st with a wait of at least one second', () => {
    const limiter = new InvitationIpLimiter();
    for (let i = 0; i < INVITE_IP_MAX; i += 1) {
      expect(limiter.tryConsume('203.0.113.7')).toEqual({ allowed: true });
    }

    const result = limiter.tryConsume('203.0.113.7');

    expect(result).toEqual({ allowed: false, retryAfterSeconds: INVITE_IP_WINDOW_MS / 1000 });
  });

  it('does not record the refused request', () => {
    const time = clock();
    const limiter = new InvitationIpLimiter({ now: time.now });
    for (let i = 0; i < INVITE_IP_MAX; i += 1) limiter.tryConsume('k');
    time.advance(30_000);
    limiter.tryConsume('k');
    time.advance(INVITE_IP_WINDOW_MS - 30_000);

    expect(limiter.tryConsume('k')).toEqual({ allowed: true });
  });

  it('does not affect another key', () => {
    const limiter = new InvitationIpLimiter();
    for (let i = 0; i < INVITE_IP_MAX; i += 1) limiter.tryConsume('a');

    expect(limiter.tryConsume('b')).toEqual({ allowed: true });
  });

  it('serves the next request after the window passed', () => {
    const time = clock();
    const limiter = new InvitationIpLimiter({ now: time.now });
    for (let i = 0; i < INVITE_IP_MAX; i += 1) limiter.tryConsume('a');

    time.advance(INVITE_IP_WINDOW_MS);

    expect(limiter.tryConsume('a')).toEqual({ allowed: true });
  });

  it('floors the wait at one second', () => {
    const time = clock();
    const limiter = new InvitationIpLimiter({ now: time.now });
    for (let i = 0; i < INVITE_IP_MAX; i += 1) limiter.tryConsume('a');

    time.advance(INVITE_IP_WINDOW_MS - 1);

    expect(limiter.tryConsume('a')).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it('caps its map at the entry limit', () => {
    const limiter = new InvitationIpLimiter();

    for (let i = 0; i < LIMITER_MAX_ENTRIES + 5; i += 1) limiter.tryConsume(`k${i}`);

    expect(limiter.size).toBe(LIMITER_MAX_ENTRIES);
  });
});

describe('clientIpKey', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    [' 203.0.113.7 ,', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::FFFF:203.0.113.7', '203.0.113.7'],
  ])('maps the header %j to %s', (header, key) => {
    expect(clientIpKey(forwarded(header))).toBe(key);
  });

  it('keys IPv6 addresses by their /64 prefix', () => {
    expect(clientIpKey(forwarded('2001:db8:1:2:3:4:5:6'))).toBe(
      clientIpKey(forwarded('2001:db8:1:2::9')),
    );
    expect(clientIpKey(forwarded('2001:db8:1:2::9'))).not.toBe(
      clientIpKey(forwarded('2001:db8:1:3::9')),
    );
  });

  it('gives every unusable header the same key, different from a real address', () => {
    const fallback = clientIpKey(new Headers());

    expect(clientIpKey(forwarded(''))).toBe(fallback);
    expect(clientIpKey(forwarded('not-an-ip'))).toBe(fallback);
    expect(clientIpKey(forwarded('198.51.100.1, 198.51.100.2'))).toBe(fallback);
    expect(clientIpKey(forwarded('198.51.100.1'))).not.toBe(fallback);
  });
});
