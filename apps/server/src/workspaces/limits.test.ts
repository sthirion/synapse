import { describe, expect, it } from 'vitest';
import { LIMITER_MAX_ENTRIES } from '../auth/limits.js';
import {
  CreateWorkspaceLimiter,
  WORKSPACE_CREATE_MAX,
  WORKSPACE_CREATE_WINDOW_MS,
} from './limits.js';

const MINUTE = 60_000;
const START = 1_700_000_000_000;

function clock(start = START) {
  let time = start;
  return {
    now: () => time,
    set: (value: number) => {
      time = value;
    },
  };
}

/** Ten creates at START, START + 1 min, ... START + 9 min. */
function consumeTen(limiter: CreateWorkspaceLimiter, c: ReturnType<typeof clock>, user = 'u1') {
  for (let i = 0; i < WORKSPACE_CREATE_MAX; i += 1) {
    c.set(START + i * MINUTE);
    expect(limiter.tryConsume(user)).toEqual({ allowed: true });
  }
}

describe('CreateWorkspaceLimiter', () => {
  it('uses 10 creates per rolling hour', () => {
    expect(WORKSPACE_CREATE_MAX).toBe(10);
    expect(WORKSPACE_CREATE_WINDOW_MS).toBe(3_600_000);
  });

  it('refuses the 11th create with the seconds until the first one leaves the window', () => {
    const c = clock();
    const limiter = new CreateWorkspaceLimiter({ now: c.now });
    consumeTen(limiter, c);
    c.set(START + 10 * MINUTE);

    expect(limiter.tryConsume('u1')).toEqual({ allowed: false, retryAfterSeconds: 3000 });
  });

  it('rounds a part of a second up, not down', () => {
    const c = clock();
    const limiter = new CreateWorkspaceLimiter({ now: c.now });
    consumeTen(limiter, c);
    c.set(START + 10 * MINUTE + 500);

    expect(limiter.tryConsume('u1')).toEqual({ allowed: false, retryAfterSeconds: 3000 });
  });

  it('waits at least one second', () => {
    const c = clock();
    const limiter = new CreateWorkspaceLimiter({ now: c.now });
    consumeTen(limiter, c);
    c.set(START + WORKSPACE_CREATE_WINDOW_MS - 1);

    expect(limiter.tryConsume('u1')).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it('does not record a refused attempt', () => {
    const c = clock();
    const limiter = new CreateWorkspaceLimiter({ now: c.now });
    consumeTen(limiter, c);
    c.set(START + 10 * MINUTE);
    limiter.tryConsume('u1');
    c.set(START + WORKSPACE_CREATE_WINDOW_MS);

    expect(limiter.tryConsume('u1')).toEqual({ allowed: true });
    expect(limiter.tryConsume('u1')).toMatchObject({ allowed: false });
  });

  it('allows one create when the first one leaves the window, then refuses again', () => {
    const c = clock();
    const limiter = new CreateWorkspaceLimiter({ now: c.now });
    consumeTen(limiter, c);
    c.set(START + WORKSPACE_CREATE_WINDOW_MS);

    const first = limiter.tryConsume('u1');
    const second = limiter.tryConsume('u1');

    expect(first).toEqual({ allowed: true });
    expect(second.allowed).toBe(false);
  });

  it('keeps the count of one user apart from another', () => {
    const c = clock();
    const limiter = new CreateWorkspaceLimiter({ now: c.now });
    consumeTen(limiter, c);

    expect(limiter.tryConsume('u2')).toEqual({ allowed: true });
  });

  it('never holds more than the entry cap', () => {
    const c = clock();
    const limiter = new CreateWorkspaceLimiter({ now: c.now });
    for (let i = 0; i < LIMITER_MAX_ENTRIES + 5; i += 1) limiter.tryConsume(`user-${i}`);

    expect(limiter.size).toBe(LIMITER_MAX_ENTRIES);
  });

  it('drops entries whose window has passed before evicting live ones', () => {
    const c = clock();
    const limiter = new CreateWorkspaceLimiter({ now: c.now });
    for (let i = 0; i < LIMITER_MAX_ENTRIES; i += 1) limiter.tryConsume(`user-${i}`);
    c.set(START + WORKSPACE_CREATE_WINDOW_MS);
    limiter.tryConsume('fresh');

    expect(limiter.size).toBe(1);
  });

  it('defaults to the system clock', () => {
    const limiter = new CreateWorkspaceLimiter();

    expect(limiter.tryConsume('u1')).toEqual({ allowed: true });
  });
});
