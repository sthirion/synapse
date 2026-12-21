import { describe, expect, it } from 'vitest';
import { meResponse, passwordRejectedError, passwordRejectionReason } from './responses.js';

const valid = {
  user: { id: 'u1', email: 'ada@example.com', displayName: 'Ada', emailVerified: true },
  sessionExpiresAt: '2027-01-18T10:00:00.000Z',
};

describe('meResponse', () => {
  it('parses a valid body', () => {
    expect(meResponse.parse(valid)).toEqual(valid);
  });

  it('rejects a missing user field', () => {
    const user: Record<string, unknown> = { ...valid.user };
    delete user.displayName;
    expect(meResponse.safeParse({ ...valid, user }).success).toBe(false);
  });

  it('rejects an empty id', () => {
    expect(meResponse.safeParse({ ...valid, user: { ...valid.user, id: '' } }).success).toBe(false);
  });

  it('rejects emailVerified as a string', () => {
    const user = { ...valid.user, emailVerified: 'true' };
    expect(meResponse.safeParse({ ...valid, user }).success).toBe(false);
  });

  it('rejects a non-date sessionExpiresAt', () => {
    expect(meResponse.safeParse({ ...valid, sessionExpiresAt: 'tomorrow' }).success).toBe(false);
  });

  it('rejects a sessionExpiresAt with a non-UTC offset', () => {
    const body = { ...valid, sessionExpiresAt: '2027-01-18T10:00:00+02:00' };
    expect(meResponse.safeParse(body).success).toBe(false);
  });

  it('rejects a missing sessionExpiresAt', () => {
    expect(meResponse.safeParse({ user: valid.user }).success).toBe(false);
  });
});

describe('passwordRejectedError', () => {
  const example = {
    error: {
      code: 'password_rejected',
      message: 'Password is not allowed.',
      details: [{ path: 'password', message: 'too_short' }],
    },
  };

  it('parses the documented example', () => {
    expect(passwordRejectedError.parse(example)).toEqual(example);
  });

  it('accepts newPassword as the path', () => {
    const body = {
      error: { ...example.error, details: [{ path: 'newPassword', message: 'common' }] },
    };
    expect(passwordRejectedError.safeParse(body).success).toBe(true);
  });

  it('rejects a fifth reason', () => {
    const body = { error: { ...example.error, details: [{ path: 'password', message: 'weak' }] } };
    expect(passwordRejectedError.safeParse(body).success).toBe(false);
  });

  it('rejects two details', () => {
    const detail = { path: 'password', message: 'common' };
    const body = { error: { ...example.error, details: [detail, detail] } };
    expect(passwordRejectedError.safeParse(body).success).toBe(false);
  });

  it('rejects another path', () => {
    const body = { error: { ...example.error, details: [{ path: 'email', message: 'common' }] } };
    expect(passwordRejectedError.safeParse(body).success).toBe(false);
  });

  it('rejects another code', () => {
    const body = { error: { ...example.error, code: 'validation_failed' } };
    expect(passwordRejectedError.safeParse(body).success).toBe(false);
  });
});

describe('passwordRejectionReason', () => {
  it('has exactly the four reasons', () => {
    expect(passwordRejectionReason.options).toEqual([
      'too_short',
      'too_long',
      'common',
      'breached',
    ]);
  });
});
