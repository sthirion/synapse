import { describe, expect, it } from 'vitest';
import {
  isUsableResetToken,
  passwordLength,
  validateDisplayName,
  validateEmail,
  validateExistingPassword,
  validateNewPassword,
} from './validation';

describe('isUsableResetToken', () => {
  it.each([
    ['one character', 'a', true],
    ['256 characters', 'a'.repeat(256), true],
    ['257 characters', 'a'.repeat(257), false],
    ['an empty string', '', false],
    ['no value', null, false],
  ])('for %s returns %s', (_label, value, expected) => {
    expect(isUsableResetToken(value)).toBe(expected);
  });
});

describe('passwordLength', () => {
  it.each([
    ['ASCII', 'abcde', 5],
    ['emoji count as one', '😀'.repeat(15), 15],
    ['combining marks fold under NFKC', 'e\u0301', 1],
    ['compatibility ligature expands', 'ﬁ', 2],
    ['empty', '', 0],
    ['whitespace counts', '   ', 3],
  ])('counts %s', (_label, value, expected) => {
    expect(passwordLength(value)).toBe(expected);
  });
});

describe('validateEmail', () => {
  it('trims and lowercases a valid address', () => {
    expect(validateEmail(' Ada@Example.COM ')).toEqual({ ok: true, value: 'ada@example.com' });
  });

  it.each(['', '   ', 'plain', 'a@'])('rejects %j as invalid', (value) => {
    expect(validateEmail(value)).toEqual({ ok: false, message: 'authErrors.emailInvalid' });
  });

  it('accepts a 254 character address and says "too long" from 255', () => {
    // 64 + 1 + 63 + 1 + 63 + 1 + labelLength + 4 characters.
    const address = (labelLength: number) =>
      `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(labelLength)}.com`;

    expect(address(57)).toHaveLength(254);
    expect(validateEmail(address(57))).toEqual({ ok: true, value: address(57) });
    expect(validateEmail(address(58))).toEqual({ ok: false, message: 'authErrors.emailTooLong' });
  });

  it('rejects an address over 254 characters with the length message', () => {
    const value = `${'a'.repeat(250)}@example.com`;

    expect(validateEmail(value)).toEqual({ ok: false, message: 'authErrors.emailTooLong' });
  });
});

describe('validateDisplayName', () => {
  it('trims a valid name', () => {
    expect(validateDisplayName('  Ada  ')).toEqual({ ok: true, value: 'Ada' });
  });

  it('accepts 50 emoji (100 UTF-16 units) and rejects 51', () => {
    expect(validateDisplayName('😀'.repeat(50)).ok).toBe(true);
    expect(validateDisplayName('😀'.repeat(51))).toEqual({
      ok: false,
      message: 'authErrors.nameTooLong',
    });
  });

  it.each(['', '   '])('rejects %j as required', (value) => {
    expect(validateDisplayName(value)).toEqual({ ok: false, message: 'authErrors.nameRequired' });
  });

  it('rejects control characters', () => {
    expect(validateDisplayName('Ada\u0007')).toEqual({
      ok: false,
      message: 'authErrors.nameControl',
    });
  });
});

describe('validateNewPassword', () => {
  it('rejects 14 code points, accepts 15 and 128, rejects 129', () => {
    expect(validateNewPassword('a'.repeat(14))).toEqual({
      ok: false,
      message: 'authErrors.passwordTooShort',
    });
    expect(validateNewPassword('a'.repeat(15)).ok).toBe(true);
    expect(validateNewPassword('a'.repeat(128)).ok).toBe(true);
    expect(validateNewPassword('a'.repeat(129))).toEqual({
      ok: false,
      message: 'authErrors.passwordTooLong',
    });
  });

  it('counts whitespace and never trims', () => {
    const value = ' '.repeat(15);

    expect(validateNewPassword(value)).toEqual({ ok: true, value });
  });

  it('counts 15 emoji as 15', () => {
    expect(validateNewPassword('😀'.repeat(15)).ok).toBe(true);
  });
});

describe('validateExistingPassword', () => {
  it('accepts one character and 128, rejects empty and 129', () => {
    expect(validateExistingPassword('a').ok).toBe(true);
    expect(validateExistingPassword('a'.repeat(128)).ok).toBe(true);
    expect(validateExistingPassword('')).toEqual({
      ok: false,
      message: 'authErrors.passwordRequired',
    });
    expect(validateExistingPassword('a'.repeat(129))).toEqual({
      ok: false,
      message: 'authErrors.passwordTooLong',
    });
  });
});
