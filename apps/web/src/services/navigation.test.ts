import { describe, expect, it } from 'vitest';
import { TOKEN } from '../test/workspaceFixtures';
import {
  DEFAULT_DESTINATION,
  acceptedNextPath,
  authPathFor,
  emailFromState,
  nextFromState,
  safeNextPath,
  signInPathFor,
} from './navigation';

describe('safeNextPath', () => {
  it.each([
    ['/some/path', '/some/path'],
    ['/some/path?x=1', '/some/path?x=1'],
    ['/some/path?x=1#y', '/some/path?x=1#y'],
    ['/join/123456', '/join/123456'],
    ['/signinx', '/signinx'],
    ['/a/../b', '/b'],
  ])('keeps the safe value %j as %j', (next, expected) => {
    expect(safeNextPath(next)).toBe(expected);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
    ['no leading slash', 'some/path'],
    ['another origin', 'https://evil.example/'],
    ['protocol-relative', '//evil.example'],
    ['backslash after the slash', '/\\evil.example'],
    ['backslash later', '/a\\b'],
    ['tab after the slash', '/\t/evil.example/stolen'],
    ['newline after the slash', '/\n/evil.example/stolen'],
    ['a host the URL parser rejects', '/\t/['],
    ['script URL', 'javascript:alert(1)'],
    ['data URL', 'data:text/html,x'],
    ['over 2048 characters', `/${'a'.repeat(2048)}`],
    ['sign-in page', '/signin'],
    ['sign-in page with a query', '/signin?next=/x'],
    ['sign-in page with a trailing slash', '/signin/'],
    ['sign-up page', '/signup'],
    ['check-email page', '/signup/check-email'],
    ['verify-email page', '/verify-email'],
    ['a dot segment that leaves a protocol-relative path', '/.//evil.example'],
    ['dot segments that leave a protocol-relative path', '/a/..//evil.example/x'],
  ])('falls back to the default for %s', (_label, next) => {
    expect(safeNextPath(next)).toBe(DEFAULT_DESTINATION);
  });

  it('accepts a value of exactly 2048 characters', () => {
    const next = `/${'a'.repeat(2047)}`;

    expect(safeNextPath(next)).toBe(next);
  });
});

describe('DEFAULT_DESTINATION', () => {
  it('is the workspace redirect', () => {
    expect(DEFAULT_DESTINATION).toBe('/w');
  });
});

describe('signInPathFor', () => {
  it('encodes the path, search and hash', () => {
    expect(signInPathFor('/some/path?x=1#y')).toBe('/signin?next=%2Fsome%2Fpath%3Fx%3D1%23y');
  });
});

describe('acceptedNextPath', () => {
  it('returns the safe path', () => {
    expect(acceptedNextPath('/invite/abc')).toBe('/invite/abc');
  });

  it.each([null, undefined, '', '//evil.example', 'https://evil.example/', '/signin', '/w'])(
    'returns null for %j',
    (next) => {
      expect(acceptedNextPath(next)).toBeNull();
    },
  );
});

describe('authPathFor', () => {
  it('adds the encoded accepted next', () => {
    expect(authPathFor('/signup', `/invite/${TOKEN}`)).toBe(`/signup?next=%2Finvite%2F${TOKEN}`);
  });

  it('is the bare page for a rejected or missing next', () => {
    expect(authPathFor('/signin', '//evil.example')).toBe('/signin');
    expect(authPathFor('/signin', null)).toBe('/signin');
  });
});

describe('state readers', () => {
  it('reads strings from an object', () => {
    expect(emailFromState({ email: 'a@example.com' })).toBe('a@example.com');
    expect(nextFromState({ next: '/x' })).toBe('/x');
  });

  it.each([undefined, null, 'text', {}, { email: 42, next: 42 }])(
    'returns an empty string for %j',
    (state) => {
      expect(emailFromState(state)).toBe('');
      expect(nextFromState(state)).toBe('');
    },
  );
});
