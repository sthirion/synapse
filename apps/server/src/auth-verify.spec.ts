import { describe, expect, it } from 'vitest';
import { ApiError, meResponse } from '@synapse/shared';
import {
  ME_PATH,
  RESEND_PATH,
  TEST_AUTH_SECRET,
  TEST_EMAIL,
  TEST_ORIGIN,
  TEST_PASSWORD,
  UNKNOWN_EMAIL,
  VERIFY_PATH,
  createAuthHarness,
  forgeVerificationToken,
  onlyCookie,
  sessionCookiePair,
  tamperLastSegment,
  type AuthHarness,
} from './test-support.js';

const CALLBACK = '%2Fverify-email';
const verifyUrl = (token: string, callback = CALLBACK) =>
  `${VERIFY_PATH}?token=${encodeURIComponent(token)}&callbackURL=${callback}`;
const unix = () => Math.floor(Date.now() / 1000);
const emailVerified = (h: AuthHarness) =>
  h.queryAll<{ email_verified: number }>('SELECT email_verified FROM users')[0]?.email_verified;

async function signedUpHarness() {
  const h = createAuthHarness();
  await h.signUp();
  return h;
}

describe('following a verification link (AC-003)', () => {
  it('GET /api/auth/verify-email with a valid link leads to the password page and changes nothing', async () => {
    // Given
    const h = await signedUpHarness();
    const link = h.verifyLink(TEST_EMAIL);

    // When
    const response = await h.get(link.path);

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      `/verify-email?token=${encodeURIComponent(link.token)}`,
    );
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(emailVerified(h)).toBe(0);
  });

  it('confirming with the password verifies the user and sets the session cookie', async () => {
    // Given
    const h = await signedUpHarness();

    // When
    const response = await h.confirmEmail(TEST_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toHaveLength(1);
    const cookie = onlyCookie(response);
    expect(cookie.name).toBe('synapse.session_token');
    expect(cookie.attributes.get('path')).toBe('/');
    expect(cookie.attributes.get('max-age')).toBe('2592000');
    expect(cookie.attributes.has('httponly')).toBe(true);
    expect(cookie.attributes.get('samesite')).toBe('Lax');
    expect(cookie.attributes.has('secure')).toBe(false);
    expect(emailVerified(h)).toBe(1);
  });

  it('confirming with another password is refused and leaves the account unverified', async () => {
    // Given
    const h = await signedUpHarness();

    // When
    const response = await h.confirmEmail(TEST_EMAIL, 'not-the-password-of-ada');

    // Then
    expect(response.status).toBe(401);
    expect(ApiError.parse(await response.json()).error.code).toBe('invalid_credentials');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(emailVerified(h)).toBe(0);
  });

  it('GET /api/me with the cookie of a confirmed link returns the verified user (AC-003)', async () => {
    // Given
    const h = await signedUpHarness();
    const link = await h.confirmEmail(TEST_EMAIL);

    // When
    const response = await h.get(ME_PATH, sessionCookiePair(link));

    // Then
    expect(response.status).toBe(200);
    const body = meResponse.parse(await response.json());
    expect(body.user).toMatchObject({
      email: TEST_EMAIL,
      displayName: 'Ada',
      emailVerified: true,
    });
  });

  it.each([
    ['POST', true, 400, 'validation_failed'],
    ['POST', false, 403, 'origin_rejected'],
    ['HEAD', false, 404, 'not_found'],
  ] as const)(
    '%s on the verification link (origin sent: %s) returns %i and leaves the account unverified (AC-003)',
    async (method, withOrigin, status, code) => {
      // Given
      const h = await signedUpHarness();
      const headers: Record<string, string> = withOrigin ? { Origin: TEST_ORIGIN } : {};

      // When
      const response = await h.send(h.verifyLink(TEST_EMAIL).path, { method, headers });

      // Then
      expect(response.status).toBe(status);
      if (method !== 'HEAD') expect(ApiError.parse(await response.json()).error.code).toBe(code);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(emailVerified(h)).toBe(0);
    },
  );
});

describe('expired, invalid and used links (AC-004)', () => {
  it('a token older than 24 hours redirects to TOKEN_EXPIRED without a session (AC-004)', async () => {
    // Given
    const h = await signedUpHarness();
    const token = forgeVerificationToken({
      secret: TEST_AUTH_SECRET,
      email: TEST_EMAIL,
      issuedAt: unix() - 86_401 - 60,
      expiresAt: unix() - 60,
    });

    // When
    const response = await h.get(verifyUrl(token));

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/verify-email?error=TOKEN_EXPIRED');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(emailVerified(h)).toBe(0);
  });

  it('a tampered token redirects to INVALID_TOKEN without a session (AC-004)', async () => {
    // Given
    const h = await signedUpHarness();
    const token = tamperLastSegment(h.verifyLink(TEST_EMAIL).token);

    // When
    const response = await h.get(verifyUrl(token));

    // Then
    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(emailVerified(h)).toBe(0);
  });

  it('a token signed with another secret redirects to INVALID_TOKEN (AC-004, AC-017)', async () => {
    // Given
    const h = await signedUpHarness();
    const token = forgeVerificationToken({
      secret: 'another-secret-0123456789-abcdefghijklmnop',
      email: TEST_EMAIL,
      issuedAt: unix(),
      expiresAt: unix() + 3600,
    });

    // When
    const response = await h.get(verifyUrl(token));

    // Then
    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('a malformed token redirects to INVALID_TOKEN (AC-004)', async () => {
    // Given
    const h = await signedUpHarness();

    // When
    const response = await h.get(verifyUrl('not-a-jwt'));

    // Then
    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('a valid token for a user that does not exist is refused when the password is sent (AC-004)', async () => {
    // Given
    const h = await signedUpHarness();
    const token = forgeVerificationToken({
      secret: TEST_AUTH_SECRET,
      email: UNKNOWN_EMAIL,
      issuedAt: unix(),
      expiresAt: unix() + 3600,
    });

    // When
    const response = await h.post(VERIFY_PATH, { token, password: TEST_PASSWORD });

    // Then
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it.each([
    ['no token', `${VERIFY_PATH}?callbackURL=${CALLBACK}`],
    ['an empty token', `${VERIFY_PATH}?token=&callbackURL=${CALLBACK}`],
    [
      'a token over 2048 characters',
      `${VERIFY_PATH}?token=${'a'.repeat(2049)}&callbackURL=${CALLBACK}`,
    ],
    ['a repeated token', `${VERIFY_PATH}?token=a&token=b&callbackURL=${CALLBACK}`],
    ['no callbackURL', `${VERIFY_PATH}?token=a`],
    ['a foreign callbackURL', `${VERIFY_PATH}?token=a&callbackURL=https%3A%2F%2Fevil.example%2F`],
  ])(
    'a malformed query with %s redirects to INVALID_TOKEN without a session (AC-004)',
    async (_name, path) => {
      // Given
      const h = await signedUpHarness();

      // When
      const response = await h.get(path);

      // Then
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
      expect(response.headers.getSetCookie()).toEqual([]);
    },
  );

  it('a valid link for the real token with a foreign callback never redirects off-site (AC-004)', async () => {
    // Given
    const h = await signedUpHarness();
    const { token } = h.verifyLink(TEST_EMAIL);

    // When
    const response = await h.get(verifyUrl(token, 'https%3A%2F%2Fevil.example%2F'));

    // Then
    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
    expect(emailVerified(h)).toBe(0);
  });

  it('a link confirmed after the account is verified is refused without checking a password (AC-004)', async () => {
    // Given
    const h = await signedUpHarness();
    await h.confirmEmail(TEST_EMAIL);

    // When
    const response = await h.confirmEmail(TEST_EMAIL);

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('invalid_token');
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

describe('resending the verification email (AC-005)', () => {
  const body = { email: TEST_EMAIL, callbackURL: '/verify-email' };

  it('POST /api/auth/send-verification-email for an unverified account returns 200 {} and sends one more verify-email (AC-005)', async () => {
    // Given
    const h = await signedUpHarness();

    // When
    const response = await h.post(RESEND_PATH, body);

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    const mails = h.mailsOf(TEST_EMAIL, 'verify-email');
    expect(mails).toHaveLength(2);
    expect(mails[1]?.links[0]).toContain(`callbackURL=${CALLBACK}`);
  });

  it('POST /api/auth/send-verification-email for an unknown email answers the same and sends nothing (AC-005)', async () => {
    // Given
    const h = createAuthHarness();

    // When
    const response = await h.post(RESEND_PATH, { ...body, email: UNKNOWN_EMAIL });

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(h.sent).toEqual([]);
  });

  it('POST /api/auth/send-verification-email for a verified account answers the same and sends nothing (AC-005)', async () => {
    // Given
    const h = createAuthHarness();
    await h.createVerifiedUser();
    const before = h.sent.length;

    // When
    const response = await h.post(RESEND_PATH, body);

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(h.sent).toHaveLength(before);
  });

  it.each([
    ['an invalid email', { ...body, email: 'nope' }, 'email'],
    [
      'a callbackURL other than /verify-email',
      { ...body, callbackURL: '/elsewhere' },
      'callbackURL',
    ],
    ['an unknown key', { ...body, extra: 1 }, ''],
  ])(
    'POST /api/auth/send-verification-email with %s returns 400 validation_failed and sends no mail (AC-005)',
    async (_name, payload, path) => {
      // Given
      const h = createAuthHarness();

      // When
      const response = await h.post(RESEND_PATH, payload);

      // Then
      expect(response.status).toBe(400);
      const error = ApiError.parse(await response.json()).error;
      expect(error.code).toBe('validation_failed');
      expect(error.details?.map((detail) => detail.path)).toEqual([path]);
      expect(h.sent).toEqual([]);
    },
  );
});
