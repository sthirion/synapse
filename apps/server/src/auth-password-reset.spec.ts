import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, passwordRejectedError } from '@synapse/shared';
import {
  CHANGE_PASSWORD_PATH,
  LINK_QUERY,
  NEW_EMAIL,
  changePasswordBody,
  requestChangeEmail,
  withCookie,
  NEW_PASSWORD,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  REQUEST_RESET_PATH,
  RESET_PAGE_PATH,
  RESET_PASSWORD_PATH,
  SECOND_PASSWORD,
  SIGN_IN_PATH,
  TEST_EMAIL,
  TEST_ORIGIN,
  TEST_PASSWORD,
  TEST_START,
  UNKNOWN_EMAIL,
  createAuthHarness,
  flush,
  headersWithoutVolatile,
  hibpStub,
  meOf,
  requestResetToken as requestToken,
  resetLinkOf,
  resetRequestBody,
  sessionCookiePair,
  trackHarnesses,
  waitForMails,
  type AuthHarness,
  type AuthHarnessOptions,
  type PostExtra,
} from './test-support.js';

const BREACHED_PASSWORD = 'breached-staple-Jx39-battery';
// An entry of the bundled common list (15+ code points).
const COMMON_ENTRY = 'passwordpassword';
const LONG_EMAIL = 'ada.lovelace.countess@example.com';
const LONG_LOCAL_PART = 'ada.lovelace.countess';
const LONG_NAME = 'Ada Countess of Lovelace';
const UNKNOWN_TOKEN = 'not-a-real-token';
const INVALID_TOKEN_BODY = {
  error: { code: 'invalid_token', message: 'The reset link is invalid or has expired.' },
};
const ERROR_LOCATION = `${RESET_PAGE_PATH}?error=INVALID_TOKEN`;
const THIRTY_MINUTES_MS = 1_800_000;
const CLOCK_DRIFT_TOLERANCE_MS = 1_000;
const TOKEN_MAX_LENGTH = 256;

// AC-012: no address or password in any log line or body of any test here.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  UNKNOWN_EMAIL,
  LONG_EMAIL,
  LONG_LOCAL_PART,
  LONG_NAME,
  NEW_EMAIL,
  NEW_PASSWORD,
  SECOND_PASSWORD,
  BREACHED_PASSWORD,
  COMMON_ENTRY,
]);

function harness(options: AuthHarnessOptions = {}): AuthHarness {
  return track(createAuthHarness(options));
}

const resetMails = (h: AuthHarness, email = TEST_EMAIL) => h.mailsOf(email, 'reset-password');

const reset = (h: AuthHarness, token: string, newPassword = NEW_PASSWORD, extra?: PostExtra) =>
  h.post(RESET_PASSWORD_PATH, { newPassword, token }, extra);

const followLink = (h: AuthHarness, token: string, query = LINK_QUERY) =>
  h.get(`${RESET_PASSWORD_PATH}/${token}?${query}`);

const hashOf = (h: AuthHarness, email: string): string | undefined =>
  h.queryAll<{ password: string }>(
    'SELECT i.password AS password FROM auth_identities i JOIN users u ON u.id = i.user_id WHERE u.email = ?',
    email,
  )[0]?.password;

const sessionCountOf = (h: AuthHarness, email: string): number =>
  h.queryAll(
    'SELECT s.id FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE u.email = ?',
    email,
  ).length;

async function expectInvalidToken(response: Response): Promise<void> {
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual(INVALID_TOKEN_BODY);
}

async function expectRejected(response: Response, reason: string): Promise<void> {
  expect(response.status).toBe(400);
  const json: unknown = await response.json();
  expect(ApiError.parse(json).error.code).toBe('password_rejected');
  expect(passwordRejectedError.parse(json).error.details).toEqual([
    { path: 'newPassword', message: reason },
  ]);
}

async function detailPaths(response: Response): Promise<string[]> {
  const body = ApiError.parse(await response.json());
  return (body.error.details ?? []).map((detail) => detail.path).sort();
}

const signInStatus = async (h: AuthHarness, email: string, password: string): Promise<number> =>
  (await h.signIn(email, password)).status;

/** A verified Ada with one session and a reset token that was requested for her. */
async function adaWithToken(options: AuthHarnessOptions = {}) {
  const h = harness(options);
  const cookie = sessionCookiePair(await h.createVerifiedUser());
  const token = await requestToken(h);
  return { h, token, cookie: cookie ?? '' };
}

describe('POST /api/auth/request-password-reset answers alike for known and unknown emails (AC-001)', () => {
  it('with a known verified email returns 200 {} and mails exactly one reset-password message with one link', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();

    // When
    const response = await h.post(REQUEST_RESET_PATH, resetRequestBody(TEST_EMAIL));

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=UTF-8');
    expect(response.headers.getSetCookie()).toEqual([]);
    const [message, ...others] = await waitForMails(h, TEST_EMAIL, 'reset-password', 1);
    expect(others).toEqual([]);
    expect(message?.subject).toBe('Reset your password');
    expect(message?.links).toHaveLength(1);
    expect(message?.links[0]).toMatch(
      new RegExp(`^${TEST_ORIGIN}/api/auth/reset-password/[A-Za-z0-9_-]+\\?${LINK_QUERY}$`),
    );
  });

  it('with an unknown email returns the same status, body bytes and headers as a known one and mails nothing', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();
    const known = await h.post(REQUEST_RESET_PATH, resetRequestBody(TEST_EMAIL));
    await waitForMails(h, TEST_EMAIL, 'reset-password', 1);

    // When
    const unknown = await h.post(REQUEST_RESET_PATH, resetRequestBody(UNKNOWN_EMAIL));
    await flush();

    // Then
    expect(unknown.status).toBe(known.status);
    expect(await unknown.text()).toBe(await known.text());
    expect(headersWithoutVolatile(unknown)).toEqual(headersWithoutVolatile(known));
    expect(h.mailsOf(UNKNOWN_EMAIL)).toEqual([]);
    expect(h.sent.filter((message) => message.kind === 'reset-password')).toHaveLength(1);
  });

  it('with surrounding spaces and capitals mails the account address', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();

    // When
    const response = await h.post(REQUEST_RESET_PATH, resetRequestBody(' ADA@Example.com '));

    // Then
    expect(response.status).toBe(200);
    expect(await waitForMails(h, TEST_EMAIL, 'reset-password', 1)).toHaveLength(1);
  });

  it('with an unverified account answers and mails like a verified one', async () => {
    // Given
    const h = harness();
    await h.signUp();

    // When
    const response = await h.post(REQUEST_RESET_PATH, resetRequestBody(TEST_EMAIL));

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(await waitForMails(h, TEST_EMAIL, 'reset-password', 1)).toHaveLength(1);
  });

  it('for two accounts mails each address only its own message', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');

    // When
    await requestToken(h, TEST_EMAIL);
    await requestToken(h, OTHER_EMAIL);

    // Then
    expect(resetMails(h, TEST_EMAIL)).toHaveLength(1);
    expect(resetMails(h, OTHER_EMAIL)).toHaveLength(1);
    expect(resetLinkOf(h, TEST_EMAIL).token).not.toBe(resetLinkOf(h, OTHER_EMAIL).token);
  });
});

describe('POST /api/auth/request-password-reset validates its body before the library (AC-002)', () => {
  const valid = resetRequestBody(TEST_EMAIL);

  it.each<[string, unknown, string[]]>([
    ['an invalid email', { ...valid, email: 'not-an-email' }, ['email']],
    ['a missing email', { redirectTo: RESET_PAGE_PATH }, ['email']],
    ['a missing redirectTo', { email: TEST_EMAIL }, ['redirectTo']],
    ['a foreign redirectTo', { ...valid, redirectTo: 'https://evil.example/x' }, ['redirectTo']],
    ['a protocol-relative redirectTo', { ...valid, redirectTo: '//evil' }, ['redirectTo']],
    ['another local redirectTo', { ...valid, redirectTo: '/somewhere' }, ['redirectTo']],
    ['an extra field', { ...valid, extra: 1 }, ['']],
    ['an empty object', {}, ['email', 'redirectTo']],
  ])('with %s returns 400 validation_failed and mails nothing', async (_name, body, paths) => {
    // Given
    const h = harness();
    await h.createVerifiedUser();
    const calls = h.libraryCalls;

    // When
    const response = await h.post(REQUEST_RESET_PATH, body);
    await flush();

    // Then
    expect(response.status).toBe(400);
    const json = response.clone();
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
    expect(await detailPaths(json)).toEqual(paths);
    expect(h.libraryCalls).toBe(calls);
    expect(resetMails(h)).toEqual([]);
  });

  it.each<[string, string, string]>([
    ['a non-JSON body', '{"email":', 'application/json'],
    ['a JSON body with another Content-Type', JSON.stringify(valid), 'text/plain'],
  ])(
    'with %s returns 400 validation_failed for the whole body',
    async (_name, body, contentType) => {
      // Given
      const h = harness();
      await h.createVerifiedUser();
      const calls = h.libraryCalls;

      // When
      const response = await h.post(REQUEST_RESET_PATH, body, { contentType });
      await flush();

      // Then
      expect(response.status).toBe(400);
      expect(ApiError.parse(await response.clone().json()).error.code).toBe('validation_failed');
      expect(await detailPaths(response)).toEqual(['']);
      expect(h.libraryCalls).toBe(calls);
      expect(resetMails(h)).toEqual([]);
    },
  );

  it('without an Origin header returns 403 origin_rejected and mails nothing', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();

    // When
    const response = await h.post(REQUEST_RESET_PATH, valid, { origin: null });
    await flush();

    // Then
    expect(response.status).toBe(403);
    expect(ApiError.parse(await response.json()).error.code).toBe('origin_rejected');
    expect(resetMails(h)).toEqual([]);
  });

  it('with a foreign Origin returns 403 origin_rejected and mails nothing', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();

    // When
    const response = await h.post(REQUEST_RESET_PATH, valid, { origin: 'http://evil.example' });
    await flush();

    // Then
    expect(response.status).toBe(403);
    expect(resetMails(h)).toEqual([]);
  });
});

describe('GET /api/auth/reset-password/:token redirects to the reset page (AC-005)', () => {
  it('with a valid token returns 302 to exactly /reset-password?token=<token> without a cookie', async () => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    const response = await followLink(h, token);

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${RESET_PAGE_PATH}?token=${token}`);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('with the mailed link path follows to the token page', async () => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    const response = await h.get(resetLinkOf(h, TEST_EMAIL).path);

    // Then
    expect(response.headers.get('Location')).toBe(`${RESET_PAGE_PATH}?token=${token}`);
  });

  it('with a valid token does not consume it: the token still resets the password once', async () => {
    // Given
    const { h, token } = await adaWithToken();
    await followLink(h, token);
    await followLink(h, token);

    // When
    const response = await reset(h, token);

    // Then
    expect(response.status).toBe(200);
  });

  it.each<[string, (token: string) => string]>([
    ['an unknown token', () => `${UNKNOWN_TOKEN}?${LINK_QUERY}`],
    [
      'a tampered token',
      (token) => `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}?${LINK_QUERY}`,
    ],
    ['a token of 257 characters', () => `${'z'.repeat(TOKEN_MAX_LENGTH + 1)}?${LINK_QUERY}`],
    ['a token with other characters', () => `bad%20token?${LINK_QUERY}`],
    [
      'a foreign callbackURL',
      (token) => `${token}?callbackURL=${encodeURIComponent('https://evil.example')}`,
    ],
    [
      'a protocol-relative callbackURL',
      (token) => `${token}?callbackURL=${encodeURIComponent('//evil.example')}`,
    ],
    [
      'another local callbackURL',
      (token) => `${token}?callbackURL=${encodeURIComponent('/other')}`,
    ],
    ['no callbackURL', (token) => token],
    ['two callbackURL values', (token) => `${token}?${LINK_QUERY}&${LINK_QUERY}`],
  ])('with %s returns 302 to /reset-password?error=INVALID_TOKEN', async (_name, build) => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    const response = await h.get(`${RESET_PASSWORD_PATH}/${build(token)}`);

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(ERROR_LOCATION);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('with an unknown token of 256 characters is looked up by the library and returns 302 to the error page', async () => {
    // Given
    const h = harness();
    const calls = h.libraryCalls;

    // When
    const response = await followLink(h, 'z'.repeat(TOKEN_MAX_LENGTH));

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(ERROR_LOCATION);
    expect(h.libraryCalls).toBe(calls + 1);
  });

  it('with a used token returns 302 to /reset-password?error=INVALID_TOKEN', async () => {
    // Given
    const { h, token } = await adaWithToken();
    await reset(h, token);

    // When
    const response = await followLink(h, token);

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(ERROR_LOCATION);
  });
});

describe('the 30 minute lifetime of a reset token (AC-005, AC-008, AC-010)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(TEST_START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('POST /api/auth/reset-password exactly 30 minutes after the request still returns 200', async () => {
    // Given
    const { h, token } = await adaWithToken();
    vi.setSystemTime(TEST_START + THIRTY_MINUTES_MS);

    // When
    const response = await reset(h, token);

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/reset-password 30 minutes and 1 ms after the request returns 400 invalid_token and changes nothing', async () => {
    // Given
    const { h, token, cookie } = await adaWithToken();
    const hash = hashOf(h, TEST_EMAIL);
    vi.setSystemTime(TEST_START + THIRTY_MINUTES_MS + 1);

    // When
    const response = await reset(h, token);

    // Then
    await expectInvalidToken(response);
    expect(hashOf(h, TEST_EMAIL)).toBe(hash);
    expect((await meOf(h, cookie)).status).toBe(200);
  });

  it('POST /api/auth/reset-password with an expired token and the old password still signs in with the old password', async () => {
    // Given
    const { h, token } = await adaWithToken();
    vi.setSystemTime(TEST_START + THIRTY_MINUTES_MS + 1000);
    await reset(h, token);

    // When
    const status = await signInStatus(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(status).toBe(200);
  });

  it('GET /api/auth/reset-password/:token exactly 30 minutes after the request still redirects to the token page', async () => {
    // Given
    const { h, token } = await adaWithToken();
    vi.setSystemTime(TEST_START + THIRTY_MINUTES_MS);

    // When
    const response = await followLink(h, token);

    // Then
    expect(response.headers.get('Location')).toBe(`${RESET_PAGE_PATH}?token=${token}`);
  });

  it('GET /api/auth/reset-password/:token 30 minutes and 1 ms after the request redirects to the error page', async () => {
    // Given
    const { h, token } = await adaWithToken();
    vi.setSystemTime(TEST_START + THIRTY_MINUTES_MS + 1);

    // When
    const response = await followLink(h, token);

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(ERROR_LOCATION);
  });

  it('POST /api/auth/reset-password with an expired token and the account email as password answers invalid_token, not password_rejected', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser(LONG_EMAIL, TEST_PASSWORD, LONG_NAME);
    const token = await requestToken(h, LONG_EMAIL);
    vi.setSystemTime(TEST_START + THIRTY_MINUTES_MS + 1);

    // When
    const response = await reset(h, token, LONG_EMAIL);

    // Then
    await expectInvalidToken(response);
  });
});

describe('POST /api/auth/reset-password sets the new password (AC-006)', () => {
  it('with a valid token returns 200 {} without a cookie, the new password signs in and the old one does not', async () => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    const response = await reset(h, token);

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await signInStatus(h, TEST_EMAIL, NEW_PASSWORD)).toBe(200);
    const old = await h.signIn(TEST_EMAIL, TEST_PASSWORD);
    expect(old.status).toBe(401);
    expect(ApiError.parse(await old.json()).error.code).toBe('invalid_credentials');
  });

  it('with a used token returns 400 invalid_token and the first password keeps working', async () => {
    // Given
    const { h, token } = await adaWithToken();
    await reset(h, token, NEW_PASSWORD);

    // When
    const response = await reset(h, token, SECOND_PASSWORD);

    // Then
    await expectInvalidToken(response);
    expect(await signInStatus(h, TEST_EMAIL, NEW_PASSWORD)).toBe(200);
    expect(await signInStatus(h, TEST_EMAIL, SECOND_PASSWORD)).toBe(401);
  });

  it('with the token only in the query string returns 400 invalid_token and changes nothing', async () => {
    // Given
    const { h, token } = await adaWithToken();
    const hash = hashOf(h, TEST_EMAIL);

    // When
    const response = await h.post(`${RESET_PASSWORD_PATH}?token=${token}`, {
      newPassword: NEW_PASSWORD,
      token: UNKNOWN_TOKEN,
    });

    // Then
    await expectInvalidToken(response);
    expect(hashOf(h, TEST_EMAIL)).toBe(hash);
  });

  it('with two concurrent calls on one token lets exactly one succeed and only its password sign in', async () => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    const responses = await Promise.all([
      reset(h, token, NEW_PASSWORD),
      reset(h, token, SECOND_PASSWORD),
    ]);

    // Then
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    const [winner, loser] = responses[0]?.status === 200 ? [0, 1] : [1, 0];
    await expectInvalidToken(responses[loser] as Response);
    const passwords = [NEW_PASSWORD, SECOND_PASSWORD];
    expect(await signInStatus(h, TEST_EMAIL, passwords[winner] as string)).toBe(200);
    expect(await signInStatus(h, TEST_EMAIL, passwords[loser] as string)).toBe(401);
  });

  it('for an unverified account succeeds but sign-in still answers 403 email_not_verified', async () => {
    // Given
    const h = harness();
    await h.signUp();
    const token = await requestToken(h);

    // When
    const response = await reset(h, token);

    // Then
    expect(response.status).toBe(200);
    const signIn = await h.signIn(TEST_EMAIL, NEW_PASSWORD);
    expect(signIn.status).toBe(403);
    expect(ApiError.parse(await signIn.json()).error.code).toBe('email_not_verified');
  });

  it("with Ada's token leaves Grace's password unchanged", async () => {
    // Given
    const { h, token } = await adaWithToken();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
    const graceHash = hashOf(h, OTHER_EMAIL);

    // When
    await reset(h, token);

    // Then
    expect(hashOf(h, OTHER_EMAIL)).toBe(graceHash);
    expect(await signInStatus(h, OTHER_EMAIL, OTHER_PASSWORD)).toBe(200);
  });

  it('rejects an older token of the same account after a newer one was used', async () => {
    // Given
    const { h, token: older } = await adaWithToken();
    const newer = await requestToken(h);

    // When
    const first = await reset(h, newer, NEW_PASSWORD);
    const second = await reset(h, older, SECOND_PASSWORD);

    // Then
    expect([first.status, second.status]).toEqual([200, 400]);
  });

  it('rejects a reset token issued before a signed-in password change', async () => {
    // Given
    const { h, token } = await adaWithToken();
    const cookie = sessionCookiePair(await h.signIn(TEST_EMAIL, TEST_PASSWORD)) ?? '';
    const changed = await h.post(CHANGE_PASSWORD_PATH, changePasswordBody(), withCookie(cookie));

    // When
    const response = await reset(h, token, SECOND_PASSWORD);

    // Then
    expect(changed.status).toBe(200);
    await expectInvalidToken(response);
  });

  it('rejects a reset token issued before the account changed its email', async () => {
    // Given
    const { h, token } = await adaWithToken();
    const cookie = sessionCookiePair(await h.signIn(TEST_EMAIL, TEST_PASSWORD)) ?? '';
    const { approve, verifyPath } = await requestChangeEmail(h, cookie);
    await h.approveEmail(approve, cookie);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
    await h.get(verifyPath());

    // When
    const response = await reset(h, token, SECOND_PASSWORD);

    // Then
    await expectInvalidToken(response);
  });
});

describe('POST /api/auth/reset-password revokes the sessions of the account (AC-007)', () => {
  it('with a valid token rejects both earlier sessions and leaves no session row for the account', async () => {
    // Given
    const h = harness();
    const first = sessionCookiePair(await h.createVerifiedUser()) ?? '';
    const second = sessionCookiePair(await h.signIn(TEST_EMAIL, TEST_PASSWORD)) ?? '';
    const token = await requestToken(h);
    expect(sessionCountOf(h, TEST_EMAIL)).toBe(2);

    // When
    const response = await reset(h, token);

    // Then
    expect(response.status).toBe(200);
    for (const cookie of [first, second]) {
      const me = await meOf(h, cookie);
      expect(me.status).toBe(401);
      expect(ApiError.parse(await me.json()).error.code).toBe('unauthenticated');
    }
    expect(sessionCountOf(h, TEST_EMAIL)).toBe(0);
  });

  it("with a valid token keeps another account's session", async () => {
    // Given
    const { h, token } = await adaWithToken();
    const bob = sessionCookiePair(await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace'));

    // When
    await reset(h, token);

    // Then
    const me = await meOf(h, bob);
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { email: string } }).user.email).toBe(OTHER_EMAIL);
    expect(sessionCountOf(h, OTHER_EMAIL)).toBe(1);
  });

  it('with a signed-in caller who resets her own password ends that session too', async () => {
    // Given
    const { h, token, cookie } = await adaWithToken();

    // When
    const response = await reset(h, token, NEW_PASSWORD, { headers: { Cookie: cookie } });

    // Then
    expect(response.status).toBe(200);
    expect((await meOf(h, cookie)).status).toBe(401);
  });

  it('with a used token keeps the sessions of the account', async () => {
    // Given
    const { h, token } = await adaWithToken();
    await reset(h, token);
    const cookie = sessionCookiePair(await h.signIn(TEST_EMAIL, NEW_PASSWORD)) ?? '';

    // When
    const response = await reset(h, token, SECOND_PASSWORD);

    // Then
    expect(response.status).toBe(400);
    expect((await meOf(h, cookie)).status).toBe(200);
  });
});

describe('POST /api/auth/reset-password refuses an invalid token and changes nothing (AC-008)', () => {
  it('with an unknown token returns exactly the invalid_token body and keeps hash and sessions', async () => {
    // Given
    const { h, cookie } = await adaWithToken();
    const hash = hashOf(h, TEST_EMAIL);

    // When
    const response = await reset(h, UNKNOWN_TOKEN);

    // Then
    await expectInvalidToken(response);
    expect(hashOf(h, TEST_EMAIL)).toBe(hash);
    expect((await meOf(h, cookie)).status).toBe(200);
  });

  it('with a tampered token returns invalid_token and the real token still works', async () => {
    // Given
    const { h, token } = await adaWithToken();
    const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`;

    // When
    const response = await reset(h, tampered);

    // Then
    await expectInvalidToken(response);
    expect((await reset(h, token)).status).toBe(200);
  });

  it('with a token whose account was deleted returns invalid_token, not a server error, and logs no library error', async () => {
    // Given
    const { h, token } = await adaWithToken();
    h.sqlite.prepare('DELETE FROM users WHERE email = ?').run(TEST_EMAIL);

    // When
    const response = await reset(h, token);

    // Then
    await expectInvalidToken(response);
    expect(h.lines.some((line) => line.includes('auth_library_error'))).toBe(false);
  });

  it('with an unknown token logs no library error and leaks neither token nor id in the body', async () => {
    // Given
    const { h } = await adaWithToken();

    // When
    const response = await reset(h, UNKNOWN_TOKEN);

    // Then
    expect(h.lines.some((line) => line.includes('auth_library_error'))).toBe(false);
    expect(await response.text()).not.toContain(UNKNOWN_TOKEN);
  });
});

describe('POST /api/auth/reset-password applies the password policy (AC-009)', () => {
  const hibp = { enabled: true, fetch: hibpStub([BREACHED_PASSWORD]) };

  it.each<[string, string, string]>([
    ['a common password', COMMON_ENTRY, 'common'],
    ['a breached password', BREACHED_PASSWORD, 'breached'],
    ['14 code points', 'p'.repeat(14), 'too_short'],
    ['129 code points', 'p'.repeat(129), 'too_long'],
    ['65 ligatures that NFKC expands to 130 code points', '\uFB01'.repeat(65), 'too_long'],
    ["Ada's email as password", TEST_EMAIL, 'common'],
  ])(
    'with %s returns 400 password_rejected %s, keeps hash and sessions and leaves the token usable',
    async (_name, password, reason) => {
      // Given
      const { h, token, cookie } = await adaWithToken({ hibp });
      const hash = hashOf(h, TEST_EMAIL);

      // When
      const response = await reset(h, token, password);

      // Then
      await expectRejected(response, reason);
      expect(hashOf(h, TEST_EMAIL)).toBe(hash);
      expect((await meOf(h, cookie)).status).toBe(200);
      expect(await signInStatus(h, TEST_EMAIL, TEST_PASSWORD)).toBe(200);
      expect((await reset(h, token, NEW_PASSWORD)).status).toBe(200);
    },
  );

  it.each<[string, string]>([
    ['128 ASCII code points', 'qzxwvutsrnmlkjh'.repeat(9).slice(0, 128)],
    ['128 emoji code points (256 UTF-16 units)', '\u{1F600}'.repeat(128)],
    ['64 ligatures that NFKC expands to 128 code points', '\uFB01'.repeat(64)],
  ])('with %s succeeds (upper boundary)', async (_name, password) => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    const response = await reset(h, token, password);

    // Then
    expect(response.status).toBe(200);
  });

  it('with 15 code points that are acceptable succeeds (lower boundary)', async () => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    const response = await reset(h, token, 'qzxwvutsrnmlkjh');

    // Then
    expect(response.status).toBe(200);
  });

  it('with an unknown token and a common password returns password_rejected, the policy runs before the token', async () => {
    // Given
    const h = harness();

    // When
    const response = await reset(h, UNKNOWN_TOKEN, COMMON_ENTRY);

    // Then
    await expectRejected(response, 'common');
  });

  it('with a missing token and a too short password returns 400 validation_failed on token', async () => {
    // Given
    const h = harness();

    // When
    const response = await h.post(RESET_PASSWORD_PATH, { newPassword: 'p'.repeat(14) });

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.clone().json()).error.code).toBe('validation_failed');
    expect(await detailPaths(response)).toContain('token');
  });

  it('with a rejected password calls the breach lookup before the token is checked', async () => {
    // Given
    const h = harness({ hibp });

    // When
    await reset(h, UNKNOWN_TOKEN, BREACHED_PASSWORD);

    // Then
    expect(h.hibpCalls).toHaveLength(1);
  });
});

describe('POST /api/auth/reset-password applies the account words (AC-010)', () => {
  async function longAccount() {
    const h = harness();
    await h.createVerifiedUser(LONG_EMAIL, TEST_PASSWORD, LONG_NAME);
    const token = await requestToken(h, LONG_EMAIL);
    return { h, token };
  }

  it.each<[string, string]>([
    ['the email', LONG_EMAIL],
    ['the email in capitals', LONG_EMAIL.toUpperCase()],
    ['the email local part', LONG_LOCAL_PART],
    ['the local part with trailing digits', `${LONG_LOCAL_PART}2024`],
    ['the display name', LONG_NAME],
    ['the display name in capitals without spaces', LONG_NAME.toUpperCase().replaceAll(' ', '')],
  ])(
    'with %s as password and a valid token returns 400 password_rejected common',
    async (_name, password) => {
      // Given
      const { h, token } = await longAccount();

      // When
      const response = await reset(h, token, password);

      // Then
      await expectRejected(response, 'common');
      expect((await reset(h, token, NEW_PASSWORD)).status).toBe(200);
    },
  );

  it.each<[string, string]>([
    ['the email', LONG_EMAIL],
    ['the local part', LONG_LOCAL_PART],
    ['the display name', LONG_NAME],
  ])(
    'with %s as password and an unknown token returns invalid_token like any other password',
    async (_name, password) => {
      // Given
      const { h } = await longAccount();

      // When
      const withWords = await reset(h, UNKNOWN_TOKEN, password);
      const other = await reset(h, UNKNOWN_TOKEN, NEW_PASSWORD);

      // Then
      expect(withWords.status).toBe(400);
      expect(await withWords.json()).toEqual(INVALID_TOKEN_BODY);
      expect(await other.json()).toEqual(INVALID_TOKEN_BODY);
    },
  );

  it('with the email as password and a used token returns invalid_token', async () => {
    // Given
    const { h, token } = await longAccount();
    await reset(h, token, NEW_PASSWORD);

    // When
    const response = await reset(h, token, LONG_EMAIL);

    // Then
    await expectInvalidToken(response);
  });

  it("with another account's email as password and a valid token is accepted", async () => {
    // Given
    const { h, token } = await longAccount();

    // When
    const response = await reset(h, token, 'someone.else.entirely@example.com');

    // Then
    expect(response.status).toBe(200);
  });
});

describe('POST /api/auth/reset-password validates its body before the library (AC-011)', () => {
  it.each<[string, unknown, string[]]>([
    ['a missing token', { newPassword: NEW_PASSWORD }, ['token']],
    ['an empty token', { newPassword: NEW_PASSWORD, token: '' }, ['token']],
    [
      'a token of 257 characters',
      { newPassword: NEW_PASSWORD, token: 'z'.repeat(TOKEN_MAX_LENGTH + 1) },
      ['token'],
    ],
    ['a missing newPassword', { token: UNKNOWN_TOKEN }, ['newPassword']],
    ['a numeric newPassword', { newPassword: 12345, token: UNKNOWN_TOKEN }, ['newPassword']],
    ['an extra field', { newPassword: NEW_PASSWORD, token: UNKNOWN_TOKEN, extra: 1 }, ['']],
  ])(
    'with %s returns 400 validation_failed and does not call the library',
    async (_name, body, paths) => {
      // Given
      const h = harness();
      const calls = h.libraryCalls;

      // When
      const response = await h.post(RESET_PASSWORD_PATH, body);

      // Then
      expect(response.status).toBe(400);
      expect(ApiError.parse(await response.clone().json()).error.code).toBe('validation_failed');
      expect(await detailPaths(response)).toEqual(paths);
      expect(h.libraryCalls).toBe(calls);
    },
  );

  it.each<[string, string, string]>([
    ['a non-JSON body', '{"token":', 'application/json'],
    [
      'a JSON body with another Content-Type',
      JSON.stringify({ newPassword: NEW_PASSWORD, token: UNKNOWN_TOKEN }),
      'application/x-www-form-urlencoded',
    ],
  ])(
    'with %s returns 400 validation_failed for the whole body',
    async (_name, body, contentType) => {
      // Given
      const h = harness();
      const calls = h.libraryCalls;

      // When
      const response = await h.post(RESET_PASSWORD_PATH, body, { contentType });

      // Then
      expect(response.status).toBe(400);
      expect(ApiError.parse(await response.clone().json()).error.code).toBe('validation_failed');
      expect(await detailPaths(response)).toEqual(['']);
      expect(h.libraryCalls).toBe(calls);
    },
  );

  it('with a token of 256 characters passes validation and returns 400 invalid_token', async () => {
    // Given
    const h = harness();

    // When
    const response = await reset(h, 'z'.repeat(TOKEN_MAX_LENGTH));

    // Then
    await expectInvalidToken(response);
  });

  it('with an extra field does not echo the key name', async () => {
    // Given
    const h = harness();

    // When
    const response = await h.post(RESET_PASSWORD_PATH, {
      newPassword: NEW_PASSWORD,
      token: UNKNOWN_TOKEN,
      secretKeyName: 1,
    });

    // Then
    expect(await response.text()).not.toContain('secretKeyName');
  });

  it('with a valid body without an Origin header returns 403 origin_rejected and keeps the password', async () => {
    // Given
    const { h, token } = await adaWithToken();
    const hash = hashOf(h, TEST_EMAIL);

    // When
    const response = await reset(h, token, NEW_PASSWORD, { origin: null });

    // Then
    expect(response.status).toBe(403);
    expect(ApiError.parse(await response.json()).error.code).toBe('origin_rejected');
    expect(hashOf(h, TEST_EMAIL)).toBe(hash);
    expect((await reset(h, token)).status).toBe(200);
  });
});

describe('reset tokens are stored hashed and nothing sensitive is logged (AC-012)', () => {
  it('after a request no auth_verifications column holds the raw token and the row expires 30 minutes after creation', async () => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    const rows = h.queryAll<{
      identifier: string;
      value: string;
      expires_at: number;
      created_at: number;
    }>('SELECT identifier, value, expires_at, created_at FROM auth_verifications');

    // Then
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(
      Object.values(row ?? {})
        .map(String)
        .join('|'),
    ).not.toContain(token);
    expect(row?.identifier).not.toContain('reset-password');
    // The library reads the clock separately for created_at and expires_at, so allow a little drift.
    const lifetimeMs = (row?.expires_at ?? 0) - (row?.created_at ?? 0);
    expect(Math.abs(lifetimeMs - THIRTY_MINUTES_MS)).toBeLessThan(CLOCK_DRIFT_TOLERANCE_MS);
  });

  it('after a reset the verification row of the token is gone', async () => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    await reset(h, token);

    // Then
    expect(h.queryAll('SELECT id FROM auth_verifications')).toEqual([]);
  });

  it('a flow of request, rejected reset and reset logs no address, password, token or reset link', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();
    await h.post(REQUEST_RESET_PATH, resetRequestBody(UNKNOWN_EMAIL));
    const token = await requestToken(h);
    const { url } = resetLinkOf(h, TEST_EMAIL);
    await reset(h, token, COMMON_ENTRY);
    await reset(h, UNKNOWN_TOKEN, NEW_PASSWORD);

    // When
    const success = await reset(h, token, NEW_PASSWORD);
    await reset(h, token, SECOND_PASSWORD);

    // Then
    expect(success.status).toBe(200);
    const text = [...h.lines, ...h.bodies].join('\n').toLowerCase();
    for (const secret of [
      TEST_EMAIL,
      UNKNOWN_EMAIL,
      token,
      url,
      COMMON_ENTRY,
      NEW_PASSWORD,
      SECOND_PASSWORD,
    ]) {
      expect(text).not.toContain(secret.toLowerCase());
    }
  });

  it('following the reset link logs no token', async () => {
    // Given
    const { h, token } = await adaWithToken();

    // When
    await followLink(h, token);
    await followLink(h, UNKNOWN_TOKEN);

    // Then
    expect(h.lines.join('\n')).not.toContain(token);
  });
});

describe('only the three reset routes are mounted (AC-013)', () => {
  it.each<[string, string]>([
    ['GET', '/api/auth/reset-password'],
    ['GET', '/api/auth/reset-password/'],
    ['POST', '/api/auth/reset-password/sometoken'],
    ['GET', '/api/auth/request-password-reset'],
    ['GET', '/api/auth/reset-password/a/b'],
    ['POST', '/api/auth/forget-password'],
    ['POST', '/api/auth/forget-password/reset'],
    ['POST', '/api/auth/set-password'],
    ['POST', '/api/auth/Change-Password'],
    ['GET', '/api/auth/Reset-Password/sometoken'],
  ])('%s %s returns 404 not_found without calling the library', async (method, path) => {
    // Given
    const h = harness();

    // When
    const response = await h.send(path, { method, headers: { Origin: TEST_ORIGIN } });

    // Then
    expect(response.status).toBe(404);
    expect(ApiError.parse(await response.json()).error.code).toBe('not_found');
    expect(h.libraryCalls).toBe(0);
  });

  it('the three documented routes reach the library', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();
    const calls = h.libraryCalls;

    // When
    await h.post(REQUEST_RESET_PATH, resetRequestBody(TEST_EMAIL));
    await followLink(h, UNKNOWN_TOKEN);
    await reset(h, UNKNOWN_TOKEN);

    // Then
    expect(h.libraryCalls - calls).toBe(3);
  });

  it('the sign-in route is unaffected by the reset allowlist change', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();

    // When
    const response = await h.post(SIGN_IN_PATH, { email: TEST_EMAIL, password: TEST_PASSWORD });

    // Then
    expect(response.status).toBe(200);
  });
});
