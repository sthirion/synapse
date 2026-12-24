import { describe, expect, it } from 'vitest';
import { nicknameKey, nicknameSchema } from './nickname.js';

describe('nicknameSchema', () => {
  it('trims before it checks', () => {
    expect(nicknameSchema.parse('\tAda\n')).toBe('Ada');
  });

  it.each([
    ['1 code point', 'A'],
    ['24 letters', 'a'.repeat(24)],
    ['24 one-code-point emoji', '😀'.repeat(24)],
    ['24 letters inside white space', `  ${'a'.repeat(24)}  `],
  ])('accepts %s', (_name, value) => {
    expect(nicknameSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    ['25 letters', 'a'.repeat(25)],
    ['25 emoji', '😀'.repeat(25)],
    ['an empty string', ''],
    ['only white space', '   '],
    ['a control character inside', 'A\tda'],
    ['a null character inside', 'A\u0000da'],
    ['only a zero-width space', '\u200B'],
    ['only a Hangul filler', '\u3164'],
    ['only a braille blank', '\u2800'],
    ['a number', 7],
  ])('refuses %s', (_name, value) => {
    expect(nicknameSchema.safeParse(value).success).toBe(false);
  });
});

describe('nicknameKey', () => {
  it.each([
    ['plain', 'Ada'],
    ['upper case with spaces', ' ADA '],
    ['full-width', 'Ａｄａ'],
    ['with a zero-width space', 'A\u200Bda'],
    ['with a Hangul filler', 'Ada\u3164'],
    ['with a braille blank after a space', 'Ada \u2800'],
    ['with a soft hyphen', 'A\u00ADda'],
  ])('gives "ada" for %s', (_name, value) => {
    expect(nicknameKey(value)).toBe('ada');
  });
});
