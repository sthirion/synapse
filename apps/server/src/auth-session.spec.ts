import { describe, expect, it } from 'vitest';
import { ApiError, meResponse } from '@synapse/shared';
import { hashPasswordNfkc } from './auth/auth.js';
import {
  ME_PATH,
  SIGN_IN_PATH,
  SIGN_OUT_PATH,
  TEST_EMAIL,
  TEST_PASSWORD,
  UNKNOWN_EMAIL,
  WRONG_PASSWORD,
  createAuthHarness,
  headersWithoutVolatile,
  onlyCookie,
  parseSetCookie,
  sessionCookiePair,
  tamperLastSegment,
  type AuthHarness,
} from './test-support.js';

const DAY_MS = 86_400_000;
const UNAUTHENTICATED = {
  error: { code: 'unauthenticated', message: 'Authentication required.' },
};

async function verifiedHarness(options?: Parameters<typeof createAuthHarness>[0]) {
  const h = createAuthHarness(options);
  const link = await h.createVerifiedUser();
  return { h, cookie: sessionCookiePair(link) ?? '' };
}

const setExpiry = (h: AuthHarness, expiresAt: number, updatedAt = Date.now()) =>
  h.sqlite
    .prepare('UPDATE auth_sessions SET expires_at = ?, updated_at = ?')
    .run(expiresAt, updatedAt);

describe('sign-in to an unverified account (AC-006)', () => {
  it('POST /api/auth/sign-in/email with the correct password returns 403 email_not_verified, no cookie, and a new verify-email (AC-006)', async () => {
    // Given
    const h = createAuthHarness();
    await h.signUp();

    // When
    const response = await h.signIn(TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { code: 'email_not_verified', message: 'Email address not verified.' },
    });
    expect(response.headers.getSetCookie()).toEqual([]);
    const mails = h.mailsOf(TEST_EMAIL, 'verify-email');
    expect(mails).toHaveLength(2);
    expect(mails[1]?.links[0]).toContain('callbackURL=%2Fverify-email');
    expect(h.sessions()).toEqual([]);
  });

  it('POST /api/auth/sign-in/email with a wrong password returns 401 invalid_credentials and sends no mail (AC-006)', async () => {
    // Given
    const h = createAuthHarness();
    await h.signUp();

    // When
    const response = await h.signIn(TEST_EMAIL, WRONG_PASSWORD);

    // Then
    expect(response.status).toBe(401);
    expect(ApiError.parse(await response.json()).error.code).toBe('invalid_credentials');
    expect(h.mailsOf(TEST_EMAIL, 'verify-email')).toHaveLength(1);
  });
});

describe('wrong password and unknown email (AC-007)', () => {
  it('POST /api/auth/sign-in/email answers a wrong password and an unknown email identically (AC-007)', async () => {
    // Given
    const { h } = await verifiedHarness();

    // When
    const wrong = await h.signIn(TEST_EMAIL, WRONG_PASSWORD);
    const unknown = await h.signIn(UNKNOWN_EMAIL, WRONG_PASSWORD);

    // Then
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const wrongText = await wrong.text();
    expect(wrongText).toBe(
      '{"error":{"code":"invalid_credentials","message":"Invalid email or password."}}',
    );
    expect(await unknown.text()).toBe(wrongText);
    expect(wrong.headers.getSetCookie()).toEqual([]);
    expect(unknown.headers.getSetCookie()).toEqual([]);
    expect(headersWithoutVolatile(unknown)).toEqual(headersWithoutVolatile(wrong));
  });

  it('POST /api/auth/sign-in/email with a 3 character wrong password returns 401, not a validation error (AC-007)', async () => {
    // Given
    const { h } = await verifiedHarness();

    // When
    const response = await h.signIn(TEST_EMAIL, 'abc');

    // Then
    expect(response.status).toBe(401);
    expect(ApiError.parse(await response.json()).error.code).toBe('invalid_credentials');
  });

  it.each([
    ['an empty password', { email: TEST_EMAIL, password: '' }, 'password'],
    ['a 129 character password', { email: TEST_EMAIL, password: 'p'.repeat(129) }, 'password'],
    ['an invalid email', { email: 'nope', password: 'x' }, 'email'],
    ['rememberMe', { email: TEST_EMAIL, password: 'x', rememberMe: true }, ''],
    ['callbackURL', { email: TEST_EMAIL, password: 'x', callbackURL: '/' }, ''],
  ])(
    'POST /api/auth/sign-in/email with %s returns 400 validation_failed (AC-007)',
    async (_name, payload, path) => {
      // Given
      const h = createAuthHarness();

      // When
      const response = await h.post(SIGN_IN_PATH, payload);

      // Then
      expect(response.status).toBe(400);
      const error = ApiError.parse(await response.json()).error;
      expect(error.code).toBe('validation_failed');
      expect(error.details?.map((detail) => detail.path)).toEqual([path]);
    },
  );

  it.each([
    ['1 code point', 'q'],
    ['128 code points', 'q'.repeat(128)],
  ])(
    'POST /api/auth/sign-in/email with a password of %s reaches the check: 200 when correct, 401 when wrong (AC-007)',
    async (_name, password) => {
      // Given
      const { h } = await verifiedHarness();
      h.sqlite
        .prepare('UPDATE auth_identities SET password = ?')
        .run(await hashPasswordNfkc(password));

      // When
      const correct = await h.signIn(TEST_EMAIL, password);
      const wrong = await h.signIn(TEST_EMAIL, `${password.slice(1)}x`);

      // Then
      expect(correct.status).toBe(200);
      expect(wrong.status).toBe(401);
      expect(ApiError.parse(await wrong.json()).error.code).toBe('invalid_credentials');
    },
  );
});

describe('sign-in to a verified account and the session cookie (AC-008)', () => {
  it('POST /api/auth/sign-in/email returns 200 {} with exactly one httpOnly lax cookie (AC-008)', async () => {
    // Given
    const { h } = await verifiedHarness();

    // When
    const response = await h.signIn(TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    const cookie = parseSetCookie(cookies[0] ?? '');
    expect(cookie.name).toBe('synapse.session_token');
    expect(cookie.attributes.get('path')).toBe('/');
    expect(cookie.attributes.get('max-age')).toBe('2592000');
    expect(cookie.attributes.has('httponly')).toBe(true);
    expect(cookie.attributes.get('samesite')).toBe('Lax');
    expect(cookie.attributes.has('secure')).toBe(false);
  });

  it('POST /api/auth/sign-in/email twice gives different cookie values and two sessions (AC-008)', async () => {
    // Given
    const { h, cookie: first } = await verifiedHarness();

    // When
    const a = await h.signIn(TEST_EMAIL, TEST_PASSWORD);
    const b = await h.signIn(TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(sessionCookiePair(a)).not.toBe(sessionCookiePair(b));
    expect(sessionCookiePair(a)).not.toBe(first);
    expect(h.sessions()).toHaveLength(3);
  });

  it('POST /api/auth/sign-in/email in production sets a Secure __Secure- prefixed cookie (AC-008)', async () => {
    // Given
    const { h } = await verifiedHarness({ nodeEnv: 'production' });

    // When
    const response = await h.signIn(TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toHaveLength(1);
    const cookie = onlyCookie(response);
    expect(cookie.name).toBe('__Secure-synapse.session_token');
    expect(cookie.attributes.has('secure')).toBe(true);
    expect(cookie.attributes.has('httponly')).toBe(true);
    expect(cookie.attributes.get('samesite')).toBe('Lax');
    expect(cookie.attributes.get('path')).toBe('/');
    expect(cookie.attributes.get('max-age')).toBe('2592000');
  });

  it.each([
    ['no Origin', null],
    ['another origin', 'https://evil.example'],
  ])(
    'POST /api/auth/sign-in/email with %s returns 403 origin_rejected and creates no session (AC-008)',
    async (_name, origin) => {
      // Given
      const { h } = await verifiedHarness();
      const before = h.sessions().length;

      // When
      const response = await h.signIn(TEST_EMAIL, TEST_PASSWORD, { origin });

      // Then
      expect(response.status).toBe(403);
      expect(ApiError.parse(await response.json()).error.code).toBe('origin_rejected');
      expect(h.sessions()).toHaveLength(before);
    },
  );
});

describe('sign-out (AC-009)', () => {
  it('POST /api/auth/sign-out with a session returns 200 {}, clears the cookie, deletes the session and ends /api/me (AC-009)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();

    // When
    const response = await h.post(SIGN_OUT_PATH, {}, { headers: { Cookie: cookie } });

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    const cleared = parseSetCookie(response.headers.getSetCookie()[0] ?? '');
    expect(cleared.name).toBe('synapse.session_token');
    expect(cleared.attributes.get('max-age')).toBe('0');
    expect(h.sessions()).toEqual([]);
    const me = await h.get(ME_PATH, cookie);
    expect(me.status).toBe(401);
  });

  it.each([
    ['an empty body', undefined],
    ['an empty object', {}],
  ])(
    'POST /api/auth/sign-out without a cookie and %s returns 200 {} with a clearing cookie (AC-009)',
    async (_name, body) => {
      // Given
      const h = createAuthHarness();

      // When
      const response = await h.post(SIGN_OUT_PATH, body);

      // Then
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('{}');
      expect(
        parseSetCookie(response.headers.getSetCookie()[0] ?? '').attributes.get('max-age'),
      ).toBe('0');
    },
  );

  it('POST /api/auth/sign-out with a cookie for a deleted session returns 200 {} (AC-009)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();
    h.sqlite.prepare('DELETE FROM auth_sessions').run();

    // When
    const response = await h.post(SIGN_OUT_PATH, {}, { headers: { Cookie: cookie } });

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    const cleared = response.headers
      .getSetCookie()
      .map(parseSetCookie)
      .filter((cookie) => cookie.name === 'synapse.session_token');
    expect(cleared).toHaveLength(1);
    expect(cleared[0]?.attributes.get('max-age')).toBe('0');
  });

  it('POST /api/auth/sign-out with a body that has a key returns 400 validation_failed (AC-009)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();

    // When
    const response = await h.post(
      SIGN_OUT_PATH,
      { callbackURL: '/' },
      { headers: { Cookie: cookie } },
    );

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
    expect(h.sessions()).toHaveLength(1);
  });

  it('POST /api/auth/sign-out without Origin returns 403 origin_rejected and the session keeps working (AC-009)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();

    // When
    const response = await h.post(SIGN_OUT_PATH, {}, { origin: null, headers: { Cookie: cookie } });

    // Then
    expect(response.status).toBe(403);
    expect(ApiError.parse(await response.json()).error.code).toBe('origin_rejected');
    expect((await h.get(ME_PATH, cookie)).status).toBe(200);
  });
});

describe('GET /api/me and session lifetime (AC-010)', () => {
  it('GET /api/me with a session returns 200 matching meResponse with no-store and the stored expiry (AC-010)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();

    // When
    const response = await h.get(ME_PATH, cookie);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = meResponse.parse(await response.json());
    const [session] = h.sessions();
    expect(body.user.id).toBe(session?.user_id);
    expect(body.sessionExpiresAt).toBe(new Date(session?.expires_at ?? 0).toISOString());
    const lifetime = (session?.expires_at ?? 0) - Date.now();
    expect(Math.abs(lifetime - 30 * DAY_MS)).toBeLessThan(60_000);
  });

  it('GET /api/me without a cookie returns 401 unauthenticated with no-store (AC-010)', async () => {
    // Given
    const h = createAuthHarness();

    // When
    const response = await h.get(ME_PATH);

    // Then
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(UNAUTHENTICATED);
  });

  it('GET /api/me with an expired session returns 401 unauthenticated (AC-010)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();
    setExpiry(h, Date.now() - 1000);

    // When
    const response = await h.get(ME_PATH, cookie);

    // Then
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHENTICATED);
  });

  it('GET /api/me with a cookie whose signature is altered returns 401 unauthenticated (AC-010)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();
    const value = cookie.slice(cookie.indexOf('=') + 1);
    const altered = `synapse.session_token=${tamperLastSegment(decodeURIComponent(value))}`;

    // When
    const response = await h.get(ME_PATH, altered);

    // Then
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHENTICATED);
  });

  it('GET /api/me with a session last refreshed over a day ago moves expires_at forward and sets the cookie (AC-010)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();
    const old = Date.now() - 2 * DAY_MS;
    setExpiry(h, old + 30 * DAY_MS, old);

    // When
    const response = await h.get(ME_PATH, cookie);

    // Then
    expect(response.status).toBe(200);
    const [session] = h.sessions();
    expect(Math.abs((session?.expires_at ?? 0) - (Date.now() + 30 * DAY_MS))).toBeLessThan(60_000);
    expect(sessionCookiePair(response)).toMatch(/^synapse\.session_token=/);
  });

  it('GET /api/me shows only the user of the session cookie (AC-010)', async () => {
    // Given
    const { h, cookie } = await verifiedHarness();
    await h.createVerifiedUser('grace@example.com');

    // When
    const response = await h.get(ME_PATH, cookie);

    // Then
    expect(meResponse.parse(await response.json()).user.email).toBe(TEST_EMAIL);
  });
});
