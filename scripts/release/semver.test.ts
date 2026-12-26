import { describe, expect, it } from 'vitest';
import { bumpVersion, compareVersions, isVersion } from './semver.mjs';

describe('isVersion', () => {
  it('accepts MAJOR.MINOR.PATCH', () => {
    expect(isVersion('0.10.200')).toBe(true);
  });

  it.each([
    '1.2',
    '1.2.3.4',
    'v1.2.3',
    '1.2.3-beta.1',
    '1.2.3+build',
    '01.2.3',
    '1.2.3\n',
    '1.2.3; rm -rf /',
    '$(id)',
    '',
    undefined,
    123,
  ])('refuses %j', (value) => {
    expect(isVersion(value)).toBe(false);
  });
});

describe('compareVersions', () => {
  it.each([
    ['1.10.0', '1.9.0', 1],
    ['1.9.0', '1.10.0', -1],
    ['10.0.0', '9.9.9', 1],
    ['1.2.10', '1.2.9', 1],
    ['1.2.3', '1.2.3', 0],
  ])('compares %s with %s as numbers', (left, right, sign) => {
    expect(Math.sign(compareVersions(left, right))).toBe(sign);
  });

  it('refuses a value that is not a version', () => {
    expect(() => compareVersions('1.2.3', 'latest')).toThrow('MAJOR.MINOR.PATCH');
  });
});

describe('bumpVersion', () => {
  it.each([
    ['major', '2.0.0'],
    ['minor', '1.3.0'],
    ['patch', '1.2.4'],
  ])('raises 1.2.3 by %s to %s', (level, expected) => {
    expect(bumpVersion('1.2.3', level)).toBe(expected);
  });

  it('refuses another level', () => {
    expect(() => bumpVersion('1.2.3', 'huge')).toThrow('major, minor, patch');
  });
});
