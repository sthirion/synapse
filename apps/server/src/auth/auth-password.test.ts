import { describe, expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { hashPasswordNfkc, verifyPasswordNfkc } from './auth.js';

// The library's own scrypt also normalizes; these tests pin that the app wrappers do it themselves,
// so the rule does not depend on a library detail.
vi.mock('better-auth/crypto', () => ({
  hashPassword: vi.fn().mockResolvedValue('hash'),
  verifyPassword: vi.fn().mockResolvedValue(true),
}));

const LIGATURE = 'ﬁsh and chips please 123';
const PLAIN = 'fish and chips please 123';

describe('NFKC password wrappers', () => {
  it('hands the NFKC form to the library hash', async () => {
    await hashPasswordNfkc(LIGATURE);

    expect(hashPassword).toHaveBeenCalledWith(PLAIN);
  });

  it('hands the NFKC form of the password to the library verify and keeps the hash', async () => {
    const result = await verifyPasswordNfkc({ hash: 'stored-hash', password: LIGATURE });

    expect(verifyPassword).toHaveBeenCalledWith({ hash: 'stored-hash', password: PLAIN });
    expect(result).toBe(true);
  });

  it('returns the library verdict', async () => {
    vi.mocked(verifyPassword).mockResolvedValueOnce(false);

    expect(await verifyPasswordNfkc({ hash: 'h', password: PLAIN })).toBe(false);
  });
});
