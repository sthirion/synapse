import { describe, expect, it } from 'vitest';
import { ValidationError } from '../errors.js';
import { decodeCursor, encodeCursor, type LibraryCursor } from './library-cursor.js';

const ID = '3f2c1b6e-8d4a-4b7c-9e1f-0a2b3c4d5e6f';

const encodeRaw = (value: string) => Buffer.from(value, 'utf8').toString('base64url');

function cursorError(action: () => unknown): ValidationError {
  try {
    action();
  } catch (error) {
    if (error instanceof ValidationError) return error;
  }
  throw new Error('expected a ValidationError');
}

describe('cursor round trip', () => {
  it.each<LibraryCursor>([
    { sort: 'updated', at: 1_700_000_000_000, id: ID },
    { sort: 'created', at: 0, id: ID },
    { sort: 'title', id: ID },
  ])('decodes what it encoded for $sort', (cursor) => {
    expect(decodeCursor(encodeCursor(cursor), cursor.sort)).toEqual(cursor);
  });

  it('is at most 80 characters for every sort', () => {
    const lengths = [
      encodeCursor({ sort: 'updated', at: 9_999_999_999_999, id: ID }).length,
      encodeCursor({ sort: 'created', at: 9_999_999_999_999, id: ID }).length,
      encodeCursor({ sort: 'title', id: ID }).length,
    ];

    expect(Math.max(...lengths)).toBeLessThanOrEqual(80);
  });
});

describe('decodeCursor refusals', () => {
  it.each([
    ['not base64url', '!!!'],
    ['empty', ''],
    ['a timestamp that is not a number', encodeRaw(`u.abc.${ID}`)],
    ['a negative timestamp', encodeRaw(`u.-5.${ID}`)],
    ['an id that is not a uuid', encodeRaw('u.1700000000000.not-an-id')],
    ['a missing id', encodeRaw('u.1700000000000')],
    ['an extra part', encodeRaw(`u.1700000000000.${ID}.x`)],
    ['an unknown tag', encodeRaw(`x.1700000000000.${ID}`)],
  ])('refuses a cursor that is %s', (_label, value) => {
    const error = cursorError(() => decodeCursor(value, 'updated'));

    expect(error.details).toEqual([{ path: 'cursor', message: 'Cursor is invalid.' }]);
  });

  it('refuses a cursor issued for another sort', () => {
    const updated = encodeCursor({ sort: 'updated', at: 5, id: ID });

    expect(() => decodeCursor(updated, 'title')).toThrow(ValidationError);
    expect(() => decodeCursor(updated, 'created')).toThrow(ValidationError);
  });

  it('refuses a title cursor with an extra part or a bad id', () => {
    expect(() => decodeCursor(encodeRaw(`t.${ID}.1`), 'title')).toThrow(ValidationError);
    expect(() => decodeCursor(encodeRaw('t.abc'), 'title')).toThrow(ValidationError);
    expect(() => decodeCursor(encodeRaw('t'), 'title')).toThrow(ValidationError);
  });
});
