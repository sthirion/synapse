import { describe, expect, it } from 'vitest';
import { cleanText, cleanedTextSchema, codePointLength } from './text.js';

describe('codePointLength', () => {
  it('counts an emoji as one', () => {
    expect(codePointLength('a😀')).toBe(2);
  });
});

describe('cleanText', () => {
  it.each([
    ['CRLF', 'a\r\nb', 'a\nb'],
    ['a lone CR', 'a\rb', 'a\nb'],
    ['LF', 'a\nb', 'a\nb'],
    ['NUL, BEL and tab', 'a\u0000b\u0007c\td', 'abcd'],
    ['a CR then a control character', '\r\u0007', '\n'],
    ['DEL and C1 controls', 'a\u007fb\u0085c', 'abc'],
    ['spaces', ' a ', ' a '],
  ])('handles %s', (_name, input, expected) => {
    expect(cleanText(input)).toBe(expected);
  });
});

describe('cleanedTextSchema', () => {
  const schema = cleanedTextSchema(3);

  it('accepts exactly the maximum after cleaning', () => {
    expect(schema.parse('ab\u0000c')).toBe('abc');
  });

  it('refuses one past the maximum', () => {
    expect(schema.safeParse('abcd').success).toBe(false);
  });

  it('refuses a non-string', () => {
    expect(schema.safeParse(1).success).toBe(false);
  });
});
