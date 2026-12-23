import { describe, expect, it } from 'vitest';
import { relativeTime } from './relativeTime';

const NOW = new Date('2030-06-15T12:00:00.000Z');
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

describe('relativeTime', () => {
  it.each([
    [0, 'second', 0],
    [59, 'second', -59],
    [60, 'minute', -1],
    [3599, 'minute', -59],
    [3600, 'hour', -1],
    [86_400, 'day', -1],
    [30 * 86_400, 'month', -1],
    [365 * 86_400, 'year', -1],
  ] as const)('expresses %i seconds in %s', (seconds, unit, value) => {
    expect(relativeTime(ago(seconds), NOW)).toEqual({ unit, value });
  });

  it('treats a time ahead of the clock as now', () => {
    expect(relativeTime(ago(-30), NOW)).toEqual({ unit: 'second', value: 0 });
  });
});
