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

  it.each([
    ['a precomposed e-acute', '\u00E9', '\u00E9'],
    ['a decomposed e-acute', 'e\u0301', '\u00E9'],
    ['an invisible character before the accent', 'e\u200B\u0301', '\u00E9'],
    ['a capital with an invisible character before the accent', 'E\u200B\u0301', '\u00E9'],
    ['a precomposed h with line below', '\u1E96', '\u1E96'],
    ['a capital H with a combining line below', 'H\u0331', '\u1E96'],
    ['a capital H with an invisible character before the line', 'H\u200B\u0331', '\u1E96'],
    ['a precomposed Hangul syllable', '\uAC00', '\uAC00'],
    ['Hangul jamo around an invisible character', '\u1100\u200B\u1161', '\uAC00'],
    ['a letter that becomes a capital only through NFKC', '\u210C', 'h'],
  ])('gives one stable key for %s', (_name, value, key) => {
    const result = nicknameKey(value);

    expect(result).toBe(key);
    expect(nicknameKey(result)).toBe(key);
  });

  it('keeps names apart that differ in a visible mark', () => {
    expect(nicknameKey('e')).not.toBe(nicknameKey('\u00E9'));
  });
});
