import { describe, expect, it } from 'vitest';
import {
  displayNameSchema,
  emailSchema,
  existingPasswordSchema,
  passwordSchema,
} from './fields.js';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown): boolean =>
  schema.safeParse(v).success;

describe('passwordSchema', () => {
  it.each([
    ['15 ASCII', 'a'.repeat(15), true],
    ['14 ASCII', 'a'.repeat(14), false],
    ['15 emoji', '😀'.repeat(15), true],
    ['14 emoji', '😀'.repeat(14), false],
    ['128 emoji', '😀'.repeat(128), true],
    ['129 emoji', '😀'.repeat(129), false],
    ['15 composed e', 'e\u0301'.repeat(15), true],
    ['14 composed e', 'e\u0301'.repeat(14), false],
    ['64 ligatures', '\uFB01'.repeat(64), true],
    ['65 ligatures', '\uFB01'.repeat(65), false],
    ['15 spaces', ' '.repeat(15), true],
  ])('%s -> %s', (_name, value, expected) => {
    expect(ok(passwordSchema, value)).toBe(expected);
  });

  it('returns the input unchanged', () => {
    const value = 'e\u0301'.repeat(15);
    expect(passwordSchema.parse(value)).toBe(value);
  });

  it.each([[123], [null], [undefined]])('rejects non-string %s', (value) => {
    expect(ok(passwordSchema, value)).toBe(false);
  });

  it('marks the short issue with params.reason too_short and keeps its message', () => {
    const result = passwordSchema.safeParse('a'.repeat(14));
    expect(
      result.error?.issues.map((i) => [i.code, i.message, (i as { params?: unknown }).params]),
    ).toEqual([['custom', 'Password must be at least 15 characters.', { reason: 'too_short' }]]);
  });

  it('marks the long issue with params.reason too_long and keeps its message', () => {
    const result = passwordSchema.safeParse('a'.repeat(129));
    expect(
      result.error?.issues.map((i) => [i.code, i.message, (i as { params?: unknown }).params]),
    ).toEqual([['custom', 'Password must be at most 128 characters.', { reason: 'too_long' }]]);
  });

  it('gives a non-string an issue without params.reason', () => {
    const issue = passwordSchema.safeParse(123).error?.issues[0] as {
      code: string;
      params?: unknown;
    };
    expect([issue.code, issue.params]).toEqual(['invalid_type', undefined]);
  });
});

describe('existingPasswordSchema', () => {
  it.each([
    ['1 character', 'a', true],
    ['empty', '', false],
    ['128 emoji', '😀'.repeat(128), true],
    ['129 emoji', '😀'.repeat(129), false],
    ['130 ligature expansion', '\uFB01'.repeat(65), false],
  ])('%s -> %s', (_name, value, expected) => {
    expect(ok(existingPasswordSchema, value)).toBe(expected);
  });

  it('rejects a non-string', () => {
    expect(ok(existingPasswordSchema, 5)).toBe(false);
  });
});

describe('emailSchema', () => {
  const addressOfLength = (length: number): string => {
    const domain = `${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.com`;
    const local = 'a'.repeat(length - domain.length - 1);
    return `${local}@${domain}`;
  };

  it('trims and lowercases', () => {
    expect(emailSchema.parse(' Ada@Example.COM ')).toBe('ada@example.com');
  });

  it('accepts a 254 character address after trimming', () => {
    const address = addressOfLength(254);
    expect(address).toHaveLength(254);
    expect(ok(emailSchema, ` ${address} `)).toBe(true);
  });

  it('rejects a 255 character address', () => {
    const address = addressOfLength(255);
    expect(address).toHaveLength(255);
    expect(ok(emailSchema, address)).toBe(false);
  });

  it.each(['', '   ', 'ada', 'ada@', '@example.com', 5, null, undefined])('rejects %j', (value) => {
    expect(ok(emailSchema, value)).toBe(false);
  });
});

describe('displayNameSchema', () => {
  it('trims', () => {
    expect(displayNameSchema.parse('  Ada  ')).toBe('Ada');
  });

  it.each([
    ['1 character', 'A', true],
    ['50 emoji', '😀'.repeat(50), true],
    ['51 emoji', '😀'.repeat(51), false],
    ['empty', '', false],
    ['whitespace only', '   ', false],
    ['NUL suffix', 'Ada\u0000', false],
    ['tab inside', 'A\tda', false],
    ['line feed', 'A\nda', false],
    ['DEL', 'A\u007Fda', false],
    ['NEL', 'A\u0085da', false],
  ])('%s -> %s', (_name, value, expected) => {
    expect(ok(displayNameSchema, value)).toBe(expected);
  });

  it('rejects a non-string', () => {
    expect(ok(displayNameSchema, 7)).toBe(false);
  });
});
