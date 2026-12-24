import { describe, expect, it } from 'vitest';
import { MessageLimiter } from './message-limiter.js';

describe('MessageLimiter', () => {
  function limiterAt(clock: { now: number }) {
    return new MessageLimiter(() => clock.now);
  }

  it('accepts 20 messages in a second and refuses the next', () => {
    const limiter = limiterAt({ now: 0 });

    const results = Array.from({ length: 21 }, () => limiter.tryAccept());

    expect(results).toEqual([...Array<boolean>(20).fill(true), false]);
  });

  it('frees a place exactly one second after a message, not earlier', () => {
    const clock = { now: 0 };
    const limiter = limiterAt(clock);
    for (let index = 0; index < 20; index += 1) limiter.tryAccept();

    clock.now = 999;
    const early = limiter.tryAccept();
    clock.now = 1000;

    expect([early, limiter.tryAccept()]).toEqual([false, true]);
  });

  it('does not count refused messages', () => {
    const clock = { now: 0 };
    const limiter = limiterAt(clock);
    for (let index = 0; index < 20; index += 1) limiter.tryAccept();
    clock.now = 500;
    for (let index = 0; index < 100; index += 1) limiter.tryAccept();

    clock.now = 1000;

    expect(limiter.tryAccept()).toBe(true);
  });
});
