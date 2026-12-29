import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  INVITE_VERIFY_CALLBACK_PATTERN,
  changeEmailRequest,
  changePasswordRequest,
  deleteAccountRequest,
  inviteVerifyCallback,
  requestPasswordResetRequest,
  resendVerificationRequest,
  resetPasswordRequest,
  signInRequest,
  signUpRequest,
  updateDisplayNameRequest,
  inviteTokenOfCallback,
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

describe('invite verification callback', () => {
  const token = 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c';
  const invite = `/verify-email?next=%2Finvite%2F${token}`;
  const signUpWith = (callbackURL: string) => ({
    email: 'ada@example.com',
    password,
    name: 'Ada',
    callbackURL,
  });
  const resendWith = (callbackURL: string) => ({ email: 'ada@example.com', callbackURL });

  it('inviteTokenOfCallback returns the token of an invite callback', () => {
    expect(inviteTokenOfCallback(invite)).toBe(token);
  });

  it.each(['/verify-email', `${invite}x`])('inviteTokenOfCallback gives none for %s', (value) => {
    expect(inviteTokenOfCallback(value)).toBeUndefined();
  });

  it('trims the sign-up code before the length bound', () => {
    const body = { ...signUpWith('/verify-email'), signUpCode: ` ${'x'.repeat(100)} ` };
    expect(signUpRequest.parse(body).signUpCode).toBe('x'.repeat(100));
  });

  it.each([
    ['101 characters', 'x'.repeat(101)],
    ['a number', 123456789012],
    ['null', null],
  ])('refuses a sign-up code of %s', (_label, signUpCode) => {
    const body = { ...signUpWith('/verify-email'), signUpCode };
    expect(signUpRequest.safeParse(body).success).toBe(false);
  });

  it('inviteVerifyCallback returns the invite callback for a valid token', () => {
    expect(inviteVerifyCallback(token)).toBe(invite);
  });

  it.each(['short', `${token}x`, `${token.slice(0, 42)}+`])(
    'inviteVerifyCallback refuses the token %s',
    (value) => {
      expect(() => inviteVerifyCallback(value)).toThrow();
    },
  );

  it('the builder output parses on sign-up and resend', () => {
    expect(signUpRequest.safeParse(signUpWith(inviteVerifyCallback(token))).success).toBe(true);
    expect(
      resendVerificationRequest.safeParse(resendWith(inviteVerifyCallback(token))).success,
    ).toBe(true);
  });

  it('keeps accepting the plain callback', () => {
    expect(signUpRequest.safeParse(signUpWith('/verify-email')).success).toBe(true);
    expect(resendVerificationRequest.safeParse(resendWith('/verify-email')).success).toBe(true);
  });

  it('the pattern matches the invite callback only as a whole string', () => {
    expect(INVITE_VERIFY_CALLBACK_PATTERN.test(invite)).toBe(true);
    expect(INVITE_VERIFY_CALLBACK_PATTERN.test(`${invite}\n`)).toBe(false);
  });

  const refused: [string, string][] = [
    ['42-character token', `/verify-email?next=%2Finvite%2F${token.slice(0, 42)}`],
    ['44-character token', `${invite}x`],
    ['plus in token', `/verify-email?next=%2Finvite%2F${token.slice(0, 42)}+`],
    ['slash in token', `/verify-email?next=%2Finvite%2F${token.slice(0, 42)}/`],
    ['equals in token', `/verify-email?next=%2Finvite%2F${token.slice(0, 42)}=`],
    ['dot in token', `/verify-email?next=%2Finvite%2F${token.slice(0, 42)}.`],
    ['lowercase %2f', `/verify-email?next=%2finvite%2f${token}`],
    ['double slash', `/verify-email?next=%2F%2Finvite%2F${token}`],
    ['double encoding', `/verify-email?next=%252Finvite%252F${token}`],
    ['unencoded next', `/verify-email?next=/invite/${token}`],
    ['second next', `${invite}&next=%2Fw`],
    ['extra parameter', `${invite}&x=1`],
    ['hash', `${invite}#`],
    ['trailing text', `${invite}abc`],
    ['other next target', '/verify-email?next=%2Faccount'],
    ['other next target w', '/verify-email?next=%2Fw'],
    ['trailing slash path', `/verify-email/?next=%2Finvite%2F${token}`],
    ['other path', '/account?email=changed'],
    ['absolute plain', 'http://localhost:3300/verify-email'],
    ['absolute invite', `http://localhost:3300${invite}`],
  ];

  it.each(refused)('refuses %s on sign-up and resend', (_label, value) => {
    expect(signUpRequest.safeParse(signUpWith(value)).success).toBe(false);
    expect(resendVerificationRequest.safeParse(resendWith(value)).success).toBe(false);
  });

  it('leaves the other request schemas strict about their callbacks', () => {
    expect(
      changeEmailRequest.safeParse({ newEmail: 'ada@example.com', callbackURL: invite }).success,
    ).toBe(false);
    expect(
      requestPasswordResetRequest.safeParse({ email: 'ada@example.com', redirectTo: invite })
        .success,
    ).toBe(false);
    expect(
      signInRequest.safeParse({ email: 'ada@example.com', password, callbackURL: invite }).success,
    ).toBe(false);
  });
});
