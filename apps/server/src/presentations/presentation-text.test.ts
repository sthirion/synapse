import { describe, expect, it } from 'vitest';
import { ValidationError, VersionRequiredError } from '../errors.js';
import { escapeLike, parseIfMatch, toTitleSearch } from './presentation-text.js';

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
