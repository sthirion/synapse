import { describe, expect, it } from 'vitest';
import { safeError } from './safe-error.js';

const coded = (message: string, code: string): Error => Object.assign(new Error(message), { code });

describe('safeError', () => {
  it.each<[string, unknown, object]>([
    ['its own code', coded('secret', 'E_OWN'), { name: 'Error', code: 'E_OWN' }],
    [
      'the code of its cause',
      new Error('secret', { cause: coded('secret', 'SQLITE_BUSY') }),
      { name: 'Error', code: 'SQLITE_BUSY' },
    ],
    ['no code', new Error('secret', { cause: 'secret' }), { name: 'Error' }],
    ['a thrown string', 'secret', { name: 'NonError' }],
  ])('gives %s without any message', (_name, error, expected) => {
    expect(safeError(error)).toEqual(expected);
  });
});
