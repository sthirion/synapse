import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, ne } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { authIdentities, authVerifications, users } from '../db/schema.js';

/** The claims of the tokens in verification and change-email links. */
export interface LinkClaims {
  email: string;
  updateTo?: string;
  requestType?: string;
  userId?: string;
  exp: number;
}

export type LinkRead =
  { ok: true; claims: LinkClaims } | { ok: false; code: 'TOKEN_EXPIRED' | 'INVALID_TOKEN' };

const PENDING_PREFIX = 'pending-email:';

const invalid: LinkRead = { ok: false, code: 'INVALID_TOKEN' };

const hmac = (input: string, secret: string): Buffer =>
  createHmac('sha256', secret).update(input).digest();

const decode = (segment: string): unknown =>
  JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));

/** Checks signature, algorithm and expiry, so the claims may be trusted. */
export function readLinkToken(token: string, secret: string, now = Date.now()): LinkRead {
  const [header, payload, signature, ...rest] = token.split('.');
  if (!header || !payload || !signature || rest.length > 0) return invalid;
  const given = Buffer.from(signature, 'base64url');
  const expected = hmac(`${header}.${payload}`, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return invalid;
  try {
    if ((decode(header) as { alg?: unknown }).alg !== 'HS256') return invalid;
    const claims = decode(payload) as LinkClaims;
    if (typeof claims.email !== 'string' || typeof claims.exp !== 'number') return invalid;
    if (claims.exp * 1000 <= now) return { ok: false, code: 'TOKEN_EXPIRED' };
    return { ok: true, claims };
  } catch {
    return invalid;
  }
}

/** The same shape and signature as the library's own link tokens. */
export function signLinkToken(claims: LinkClaims, secret: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'HS256' })}.${encode(claims)}`;
  return `${input}.${hmac(input, secret).toString('base64url')}`;
}

const identifierOf = (token: string): string =>
  `${PENDING_PREFIX}${createHash('sha256').update(token).digest('hex')}`;

/**
 * The change-email links that may still be used. A row holds the user id as its value, so whatever
 * discards an account's reset links discards these too.
 */
export function createPendingLinks(db: Database) {
  return {
    add(token: string, userId: string, expiresAt: Date): void {
      const now = new Date();
      db.insert(authVerifications)
        .values({
          id: randomUUID(),
          identifier: identifierOf(token),
          value: userId,
          expiresAt,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    },
    has(token: string, now = new Date()): boolean {
      return (
        db
          .select({ id: authVerifications.id })
          .from(authVerifications)
          .where(
            and(
              eq(authVerifications.identifier, identifierOf(token)),
              gt(authVerifications.expiresAt, now),
            ),
          )
          .get() !== undefined
      );
    },
    remove(token: string): void {
      db.delete(authVerifications)
        .where(eq(authVerifications.identifier, identifierOf(token)))
        .run();
    },
  };
}

export type PendingLinks = ReturnType<typeof createPendingLinks>;

/** The password hash of the account with this address. */
export function passwordHashFor(db: Database, email: string): string | undefined {
  return (
    db
      .select({ password: authIdentities.password })
      .from(authIdentities)
      .innerJoin(users, eq(users.id, authIdentities.userId))
      .where(and(eq(users.email, email), eq(authIdentities.providerId, 'credential')))
      .get()?.password ?? undefined
  );
}

export function isEmailVerified(db: Database, email: string): boolean {
  const row = db
    .select({ verified: users.emailVerified })
    .from(users)
    .where(eq(users.email, email))
    .get();
  return row?.verified === true;
}

export function isEmailTaken(db: Database, email: string, exceptUserId: string): boolean {
  return (
    db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email.toLowerCase()), ne(users.id, exceptUserId)))
      .get() !== undefined
  );
}
