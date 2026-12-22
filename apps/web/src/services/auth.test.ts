import { describe, expect, it } from 'vitest';
import { TOKEN } from '../test/workspaceFixtures';
import { verifyCallbackFor } from './auth';
import { invitationTokenFromPath } from './invitations';

describe('verifyCallbackFor', () => {
  it('is the invitation callback for an exact invitation path', () => {
    expect(verifyCallbackFor(`/invite/${TOKEN}`)).toBe(`/verify-email?next=%2Finvite%2F${TOKEN}`);
  });

  it.each([
    ['absent', null],
    ['unsafe', '//evil.example'],
    ['another path', '/account'],
    ['a query', `/invite/${TOKEN}?x=1`],
    ['a hash', `/invite/${TOKEN}#x`],
    ['a short token', `/invite/${'T'.repeat(42)}`],
    ['a long token', `/invite/${'T'.repeat(44)}`],
    ['a token with +', `/invite/${'T'.repeat(42)}+`],
    ['a nested path', `/invite/${TOKEN}/more`],
  ])('is the plain callback for %s', (_label, next) => {
    expect(verifyCallbackFor(next)).toBe('/verify-email');
  });
});

describe('invitationTokenFromPath', () => {
  it('returns the token of a well-formed path only', () => {
    expect(invitationTokenFromPath(`/invite/${TOKEN}`)).toBe(TOKEN);
    expect(invitationTokenFromPath('/invite/short')).toBeNull();
    expect(invitationTokenFromPath(`/other/${TOKEN}`)).toBeNull();
  });
});
