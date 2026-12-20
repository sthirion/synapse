import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  changeEmailRequest,
  changePasswordRequest,
  deleteAccountRequest,
  requestPasswordResetRequest,
  resendVerificationRequest,
  resetPasswordRequest,
  signInRequest,
  signUpRequest,
  updateDisplayNameRequest,
} from './requests.js';

const password = 'correct horse battery';

const cases: [string, z.ZodType, Record<string, unknown>][] = [
  [
    'signUpRequest',
    signUpRequest,
    { email: 'ada@example.com', password, name: 'Ada', callbackURL: '/verify-email' },
  ],
  ['signInRequest', signInRequest, { email: 'ada@example.com', password: 'x' }],
  [
    'resendVerificationRequest',
    resendVerificationRequest,
    { email: 'ada@example.com', callbackURL: '/verify-email' },
  ],
  [
    'requestPasswordResetRequest',
    requestPasswordResetRequest,
    { email: 'ada@example.com', redirectTo: '/reset-password' },
  ],
  ['resetPasswordRequest', resetPasswordRequest, { newPassword: password, token: 'abc' }],
  [
    'changePasswordRequest',
    changePasswordRequest,
    { currentPassword: 'x', newPassword: password, revokeOtherSessions: true },
  ],
  ['updateDisplayNameRequest', updateDisplayNameRequest, { name: 'Ada' }],
  [
    'changeEmailRequest',
    changeEmailRequest,
    { newEmail: 'ada@example.com', callbackURL: '/account?email=changed' },
  ],
  ['deleteAccountRequest', deleteAccountRequest, { password: 'x' }],
];

describe.each(cases)('%s', (_name, schema, valid) => {
  it('parses a valid body', () => {
    expect(schema.safeParse(valid).success).toBe(true);
  });

  it('rejects an unknown key', () => {
    expect(schema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });

  it.each(Object.keys(valid))('rejects a body without %s', (key) => {
    const rest = { ...valid };
    delete rest[key];
    expect(schema.safeParse(rest).success).toBe(false);
  });

  it.each([null, 'text', 5, []])('rejects non-object %j', (value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe('request schema specifics', () => {
  it('rejects a foreign callbackURL on sign-up', () => {
    const body = {
      email: 'ada@example.com',
      password,
      name: 'Ada',
      callbackURL: 'https://evil.example/',
    };
    expect(signUpRequest.safeParse(body).success).toBe(false);
  });

  it('rejects a foreign redirectTo on reset request', () => {
    const body = { email: 'ada@example.com', redirectTo: 'https://evil.example/' };
    expect(requestPasswordResetRequest.safeParse(body).success).toBe(false);
  });

  it('rejects a foreign callbackURL on change email', () => {
    const body = { newEmail: 'ada@example.com', callbackURL: '/other' };
    expect(changeEmailRequest.safeParse(body).success).toBe(false);
  });

  it('rejects revokeOtherSessions false', () => {
    const body = { currentPassword: 'x', newPassword: password, revokeOtherSessions: false };
    expect(changePasswordRequest.safeParse(body).success).toBe(false);
  });

  it('rejects a short new password on sign-up but accepts a short sign-in password', () => {
    const signUp = {
      email: 'ada@example.com',
      password: 'short',
      name: 'Ada',
      callbackURL: '/verify-email',
    };
    expect(signUpRequest.safeParse(signUp).success).toBe(false);
    expect(signInRequest.safeParse({ email: 'ada@example.com', password: 'short' }).success).toBe(
      true,
    );
  });

  it('normalizes the email on sign-in', () => {
    const parsed = signInRequest.parse({ email: ' ADA@Example.com ', password: 'x' });
    expect(parsed.email).toBe('ada@example.com');
  });

  it.each([
    [0, false],
    [1, true],
    [256, true],
    [257, false],
  ])('reset token of %i characters -> %s', (length, expected) => {
    const result = resetPasswordRequest.safeParse({
      newPassword: password,
      token: 'a'.repeat(length),
    });
    expect(result.success).toBe(expected);
  });
});
