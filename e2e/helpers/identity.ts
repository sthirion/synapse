import { randomBytes } from 'node:crypto';

const IPV4_OCTET_BYTES = 3;

/** An address unique to the call (random bytes), so no two tests or repeats share an account. */
export function uniqueEmail(): string {
  return `e2e-${randomBytes(8).toString('hex')}@example.com`;
}

/** A display name unique to the call. */
export function uniqueDisplayName(): string {
  return `Host ${randomBytes(4).toString('hex')}`;
}

/** A valid password (24 characters, random), unrelated to any email or name. */
export function uniquePassword(): string {
  return randomBytes(18).toString('base64url');
}

/**
 * A single valid IPv4 address `10.x.y.z` from random bytes. Per call, never derived from a test
 * title: all repeats share one server and the rate limits it stores.
 */
export function uniqueClientIp(): string {
  const [first = 0, second = 0, third = 0] = randomBytes(IPV4_OCTET_BYTES);
  return `10.${first}.${second}.${third}`;
}

export const CLIENT_IP_HEADER = 'X-Forwarded-For';

/** The header that gives a browser or API context its own client IP. */
export function clientIpHeaders(): Record<string, string> {
  return { [CLIENT_IP_HEADER]: uniqueClientIp() };
}
