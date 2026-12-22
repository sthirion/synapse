import { createHash, randomBytes } from 'node:crypto';

export const INVITATION_TOKEN_BYTES = 32;

export interface MintedToken {
  /** Goes into the mail link only; never stored or logged. */
  token: string;
  /** Lowercase hex SHA-256 of `token`: the only form that is stored or looked up. */
  tokenHash: string;
}

/** The stored form of a token: lowercase hex SHA-256 of the token string. */
export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function mintInvitationToken(): MintedToken {
  const token = randomBytes(INVITATION_TOKEN_BYTES).toString('base64url');
  return { token, tokenHash: hashInvitationToken(token) };
}
