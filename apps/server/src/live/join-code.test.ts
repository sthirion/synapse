import { afterEach, describe, expect, it, vi } from 'vitest';
import { JoinCodeUnavailableError, pickFreeJoinCode, pickJoinCode } from './join-code.js';

const randomIntMock = vi.hoisted(() => vi.fn<(min: number, max: number) => number>());

vi.mock('node:crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:crypto')>()),
  randomInt: randomIntMock,
}));

afterEach(() => randomIntMock.mockReset());

describe('pickJoinCode', () => {
  it.each([
    [0, '000000'],
    [42, '000042'],
    [999_999, '999999'],
  ])('turns %s into %s', (value, code) => {
    randomIntMock.mockReturnValue(value);

    expect(pickJoinCode()).toBe(code);
    expect(randomIntMock).toHaveBeenCalledWith(0, 1_000_000);
  });
});

describe('pickFreeJoinCode', () => {
  it('accepts the twentieth pick', () => {
    let picks = 0;

    const code = pickFreeJoinCode(
      () => String((picks += 1)),
      (candidate) => candidate !== '20',
    );

    expect(code).toBe('20');
  });

  it('gives up after twenty taken picks', () => {
    const pick = vi.fn(() => '000042');

    expect(() => pickFreeJoinCode(pick, () => true)).toThrow(JoinCodeUnavailableError);
    expect(pick).toHaveBeenCalledTimes(20);
  });
});
