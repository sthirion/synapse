import { createHash } from 'node:crypto';
import { invitationTokenSchema } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { hashInvitationToken, mintInvitationToken } from './invitation-token.js';

describe('mintInvitationToken', () => {
  it('mints 43 base64url characters without padding that parse with the shared schema', () => {
    const { token } = mintInvitationToken();

    expect(token).toHaveLength(43);
    expect(token).not.toContain('=');
    expect(invitationTokenSchema.safeParse(token).success).toBe(true);
  });

  it('returns the lowercase hex SHA-256 of the token as its hash', () => {
    const { token, tokenHash } = mintInvitationToken();

    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
  });

  it('does not repeat over 1000 mints', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => mintInvitationToken().token));

    expect(tokens.size).toBe(1000);
  });

  it('never returns the token as its hash', () => {
    const { token, tokenHash } = mintInvitationToken();

    expect(tokenHash).not.toContain(token);
  });
});

describe('hashInvitationToken', () => {
  it('hashes the known string abc to its SHA-256', () => {
    expect(hashInvitationToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
