import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Throttle } from './throttle.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Throttle', () => {
  it('waits no longer than one window after the clock was set back', () => {
    let now = 100_000;
    const run = vi.fn();
    const throttle = new Throttle(250, () => now, run);
    throttle.request();
    now = 0;

    throttle.request();
    vi.advanceTimersByTime(250);

    expect(run).toHaveBeenCalledTimes(2);
  });
});
