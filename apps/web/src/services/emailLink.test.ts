import { describe, expect, it } from 'vitest';
import { newEmailOfLink } from './emailLink';

const tokenOf = (claims: unknown): string =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

describe('newEmailOfLink', () => {
  it('reads the new address, also one outside ASCII', () => {
    expect(newEmailOfLink(tokenOf({ updateTo: 'ada.new@example.com' }))).toBe(
      'ada.new@example.com',
    );
    expect(newEmailOfLink(tokenOf({ updateTo: 'ada@bücher.example' }))).toBe('ada@bücher.example');
  });

  it.each([
    ['no dots', 'abc'],
    ['a payload that is not base64', 'h.%%%.s'],
    ['a payload that is not JSON', 'h.YWJj.s'],
    ['no address', tokenOf({ email: 'ada@example.com' })],
    ['an address that is no string', tokenOf({ updateTo: 4 })],
    ['a null payload', tokenOf(null)],
  ])('answers null for %s', (_name, token) => {
    expect(newEmailOfLink(token)).toBeNull();
  });
});
