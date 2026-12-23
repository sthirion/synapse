import { describe, expect, it } from 'vitest';
import { ValidationError, VersionRequiredError } from '../errors.js';
import { duplicateTitle, escapeLike, parseIfMatch, toTitleSearch } from './presentation-text.js';

describe('toTitleSearch', () => {
  it.each([
    ['Café', 'cafe'],
    ['CAFÉ', 'cafe'],
    ['Éclair', 'eclair'],
    ['ﬁsh', 'fish'],
    ['e\u0301', 'e'],
    ['100% Fun', '100% fun'],
  ])('turns %s into %s', (title, expected) => {
    expect(toTitleSearch(title)).toBe(expected);
  });

  it('is the same for the composed and the decomposed form of a title', () => {
    expect(toTitleSearch('Caf\u00e9')).toBe(toTitleSearch('Cafe\u0301'));
  });
});

describe('duplicateTitle', () => {
  const lastOf = (value: string) => Array.from(value).at(-1);

  it('prefixes the title', () => {
    expect(duplicateTitle('Quiz')).toBe('Copy of Quiz');
  });

  it('prefixes again for a copy of a copy', () => {
    expect(duplicateTitle('Copy of Quiz')).toBe('Copy of Copy of Quiz');
  });

  it('keeps the last code point of a 112-code-point title', () => {
    const result = duplicateTitle(`${'a'.repeat(111)}z`);

    expect(Array.from(result)).toHaveLength(120);
    expect(lastOf(result)).toBe('z');
  });

  it('drops the last code point of a 113-code-point title', () => {
    const result = duplicateTitle(`${'a'.repeat(112)}z`);

    expect(Array.from(result)).toHaveLength(120);
    expect(lastOf(result)).toBe('a');
  });

  it('removes a trailing space left by the cut', () => {
    const result = duplicateTitle(`${'a'.repeat(111)} bcd`);

    expect(result).toBe(`Copy of ${'a'.repeat(111)}`);
    expect(Array.from(result)).toHaveLength(119);
  });

  it('cuts 120 emoji by code points without breaking a surrogate', () => {
    const result = duplicateTitle('😀'.repeat(120));

    expect(result).toBe(`Copy of ${'😀'.repeat(112)}`);
    expect(Array.from(result)).toHaveLength(120);
  });

  it('gives 120 code points for a title of 120 code points', () => {
    expect(Array.from(duplicateTitle('b'.repeat(120)))).toHaveLength(120);
  });
});

describe('escapeLike', () => {
  it('escapes percent, underscore and backslash', () => {
    expect(escapeLike('100%_a\\b')).toBe('100\\%\\_a\\\\b');
  });

  it('leaves other text unchanged', () => {
    expect(escapeLike('cafe quiz')).toBe('cafe quiz');
  });
});

describe('parseIfMatch', () => {
  it.each([
    ['4', 4],
    ['"4"', 4],
    ['123456789012345', 123_456_789_012_345],
  ])('accepts %s', (header, expected) => {
    expect(parseIfMatch(header)).toBe(expected);
  });

  it('answers a missing header with version_required', () => {
    expect(() => parseIfMatch(undefined)).toThrow(VersionRequiredError);
  });

  it.each([
    '*',
    'W/"4"',
    '"4", "5"',
    '0',
    '-1',
    'abc',
    '',
    '1234567890123456',
    '"4',
    '4"',
    ' 4',
    '04',
  ])('refuses %j as validation_failed on If-Match without echoing it', (header) => {
    let caught: unknown;
    try {
      parseIfMatch(header);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ValidationError);
    const details = (caught as ValidationError).details;
    expect(details).toEqual([{ path: 'If-Match', message: 'Must be one version number.' }]);
  });
});
