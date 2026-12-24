import { createHash, randomBytes } from 'node:crypto';

export const SECRET_TOKEN_BYTES = 32;

export interface MintedToken {
  /** Goes to its holder only (a mail link, a cookie, a display link); never stored or logged. */
  token: string;
  /** Lowercase hex SHA-256 of `token`: the only form that is stored or looked up. */
  tokenHash: string;
}

/** The stored form of a token: lowercase hex SHA-256 of the token string. */
export function hashSecretToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** 256 random bits as 43 base64url characters. */
export function mintSecretToken(): MintedToken {
  const token = randomBytes(SECRET_TOKEN_BYTES).toString('base64url');
  return { token, tokenHash: hashSecretToken(token) };
}
