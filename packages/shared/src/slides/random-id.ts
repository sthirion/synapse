/** The package has no DOM types; this is the one member used, in browsers and in Node. */
interface RandomSource {
  getRandomValues(bytes: Uint8Array): Uint8Array;
}

/**
 * A random version 4 UUID. Unlike `crypto.randomUUID`, this also works on a page served over plain
 * `http` from a host other than localhost.
 */
export function createRandomId(): string {
  const { crypto } = globalThis as unknown as { crypto: RandomSource };
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // The version (4) and variant (10xx) bits of RFC 9562.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
