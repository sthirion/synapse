import { describe, expect, it } from 'vitest';
import { ApiError, passwordRejectedError } from '@synapse/shared';
import {
  CHANGE_PASSWORD_PATH,
  NEW_PASSWORD,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  SECOND_PASSWORD,
  TEST_EMAIL,
  TEST_PASSWORD,
  UNAUTHENTICATED_BODY,
  WRONG_PASSWORD,
  adaWithSession as adaWithSessionIn,
  adaWithSessions,
  changePasswordBody,
  createAuthHarness,
  hibpStub,
  meOf,
  passwordHashOf,
  sessionCookiePair,
  trackHarnesses,
  withCookie,
  type AuthHarness,
  type AuthHarnessOptions,
} from './test-support.js';

const BREACHED_PASSWORD = 'breached-staple-Jx39-battery';
// An entry of the bundled common list (15+ code points).
const COMMON_ENTRY = 'passwordpassword';
const LONG_EMAIL = 'ada.lovelace.countess@example.com';
const LONG_LOCAL_PART = 'ada.lovelace.countess';
const LONG_NAME = 'Ada Countess of Lovelace';
const MESSAGE_LEAK = 'INVALID_PASSWORD';

/** A password of exactly `length` code points that is neither common nor guessable. */
const passwordOf = (length: number): string => 'Zq4-Lm9x'.repeat(20).slice(0, length);
const PASSWORD_14 = passwordOf(14);
const PASSWORD_15 = passwordOf(15);
const PASSWORD_128 = passwordOf(128);
const PASSWORD_129 = passwordOf(129);
/** `ﬁ` is one code point that NFKC turns into two. */
const LIGATURE = '\uFB01';
/** 6 + 2 = 8 raw, 14 after NFKC: too short only when the count follows NFKC (and not when it is raw). */
const NFKC_14 = `${LIGATURE.repeat(6)}Zq`;
/** 7 + 1 = 8 raw (too short if counted raw), 15 after NFKC (accepted). */
const NFKC_15 = `${LIGATURE.repeat(7)}Z`;
const NFKC_129 = `${LIGATURE.repeat(60)}Zq4-Lm9xK`;
const NFKC_128 = `${LIGATURE.repeat(60)}Zq4-Lm9x`;

// AC-016: no address or password in any log line or body of any test here.
const track = trackHarnesses([
  PASSWORD_14,
  PASSWORD_15,
  PASSWORD_128,
  PASSWORD_129,
  NFKC_14,
  NFKC_15,
  NFKC_129,
  NFKC_128,
  TEST_EMAIL,
  OTHER_EMAIL,
  LONG_EMAIL,
  LONG_LOCAL_PART,
  LONG_NAME,
  TEST_PASSWORD,
  WRONG_PASSWORD,
  NEW_PASSWORD,
  SECOND_PASSWORD,
  OTHER_PASSWORD,
  BREACHED_PASSWORD,
  COMMON_ENTRY,
  MESSAGE_LEAK,
]);

const adaWithSession = (options: AuthHarnessOptions = {}) => adaWithSessionIn(track, options);
const harness = (): AuthHarness => track(createAuthHarness());

async function expectRejected(response: Response, reason: string): Promise<void> {
  expect(response.status).toBe(400);
  const json: unknown = await response.json();
  expect(ApiError.parse(json).error.code).toBe('password_rejected');
  expect(passwordRejectedError.parse(json).error.details).toEqual([
    { path: 'newPassword', message: reason },
  ]);
}

const change = (h: AuthHarness, cookie: string, current: string, next: string) =>
  h.post(CHANGE_PASSWORD_PATH, changePasswordBody(current, next), withCookie(cookie));

describe('POST /api/auth/change-password with a wrong current password (AC-001)', () => {
  it('returns 400 invalid_current_password and leaves the stored hash unchanged', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const hash = passwordHashOf(h);

    // When
    const response = await change(h, cookie, WRONG_PASSWORD, NEW_PASSWORD);

    // Then
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: 'invalid_current_password', message: 'Current password is incorrect.' },
    });
    expect(passwordHashOf(h)).toBe(hash);
  });

  it('keeps sessions A and B signed in', async () => {
    // Given
    const { h, cookie, cookieB } = await adaWithSessions(track);

    // When
    await change(h, cookie, WRONG_PASSWORD, NEW_PASSWORD);

    // Then
    expect((await meOf(h, cookie)).status).toBe(200);
    expect((await meOf(h, cookieB)).status).toBe(200);
  });

  it('leaks no library code and logs no auth_library_error', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await change(h, cookie, WRONG_PASSWORD, NEW_PASSWORD);

    // Then
    expect(await response.text()).not.toContain(MESSAGE_LEAK);
    expect(h.lines.some((line) => line.includes('auth_library_error'))).toBe(false);
  });

  it('sets no cookie and keeps the old password working at sign-in', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await change(h, cookie, WRONG_PASSWORD, NEW_PASSWORD);

    // Then
    expect(response.headers.getSetCookie()).toEqual([]);
    expect((await h.signIn(TEST_EMAIL, TEST_PASSWORD)).status).toBe(200);
  });

  it('with Bob\u2019s correct password also returns 400 invalid_current_password (AC-014)', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
    const bobHash = passwordHashOf(h, OTHER_EMAIL);

    // When
    const response = await change(h, cookie, OTHER_PASSWORD, NEW_PASSWORD);

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('invalid_current_password');
    expect(passwordHashOf(h, OTHER_EMAIL)).toBe(bobHash);
  });
});

describe('POST /api/auth/change-password with the correct current password (AC-002)', () => {
  it('returns 200 {} with a new session cookie that works', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await change(h, cookie, TEST_PASSWORD, NEW_PASSWORD);

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    const fresh = sessionCookiePair(response);
    expect(fresh).toBeDefined();
    expect(fresh).not.toBe(cookie);
    expect((await meOf(h, fresh ?? '')).status).toBe(200);
  });

  it('signs out session B and the caller\u2019s previous token with 401 unauthenticated', async () => {
    // Given
    const { h, cookie, cookieB } = await adaWithSessions(track);

    // When
    await change(h, cookie, TEST_PASSWORD, NEW_PASSWORD);

    // Then
    for (const stale of [cookieB, cookie]) {
      const me = await meOf(h, stale);
      expect(me.status).toBe(401);
      expect(await me.json()).toEqual(UNAUTHENTICATED_BODY);
    }
  });

  it('leaves exactly one session for Ada', async () => {
    // Given
    const { h, cookie } = await adaWithSessions(track);

    // When
    await change(h, cookie, TEST_PASSWORD, NEW_PASSWORD);

    // Then
    expect(h.sessions()).toHaveLength(1);
  });

  it('lets Ada sign in with the new password and refuses the old one with 401 invalid_credentials', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await change(h, cookie, TEST_PASSWORD, NEW_PASSWORD);

    // When
    const withNew = await h.signIn(TEST_EMAIL, NEW_PASSWORD);
    const withOld = await h.signIn(TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(withNew.status).toBe(200);
    expect(withOld.status).toBe(401);
    expect(ApiError.parse(await withOld.json()).error.code).toBe('invalid_credentials');
  });

  it('changes the stored hash and does not touch another account', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
    const adaHash = passwordHashOf(h);
    const otherHash = passwordHashOf(h, OTHER_EMAIL);

    // When
    await change(h, cookie, TEST_PASSWORD, NEW_PASSWORD);

    // Then
    expect(passwordHashOf(h)).not.toBe(adaHash);
    expect(passwordHashOf(h, OTHER_EMAIL)).toBe(otherHash);
  });

  it.each<[string, Record<string, unknown>]>([
    ['revokeOtherSessions missing', { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD }],
    ['revokeOtherSessions false', { ...changePasswordBody(), revokeOtherSessions: false }],
    ['an extra userId', { ...changePasswordBody(), userId: 'someone-else' }],
    ['an extra email', { ...changePasswordBody(), email: OTHER_EMAIL }],
  ])(
    'with %s returns 400 validation_failed, changes nothing and skips the library',
    async (_name, body) => {
      // Given
      const { h, cookie } = await adaWithSession();
      const hash = passwordHashOf(h);
      const calls = h.libraryCalls;

      // When
      const response = await h.post(CHANGE_PASSWORD_PATH, body, withCookie(cookie));

      // Then
      expect(response.status).toBe(400);
      expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
      expect(passwordHashOf(h)).toBe(hash);
      expect(h.libraryCalls).toBe(calls);
      expect((await meOf(h, cookie)).status).toBe(200);
    },
  );
});

describe('POST /api/auth/change-password applies the password policy (AC-003)', () => {
  it.each<[string, string]>([
    ['an entry of the common list', COMMON_ENTRY],
    ['the account email', LONG_EMAIL],
    ['the email local part', LONG_LOCAL_PART],
    ['the display name', LONG_NAME],
  ])('with %s as the new password returns 400 password_rejected common', async (_name, next) => {
    // Given
    const h = harness();
    const cookie = sessionCookiePair(
      await h.createVerifiedUser(LONG_EMAIL, TEST_PASSWORD, LONG_NAME),
    );
    const hash = passwordHashOf(h, LONG_EMAIL);

    // When
    const response = await change(h, cookie ?? '', TEST_PASSWORD, next);

    // Then
    await expectRejected(response, 'common');
    expect(passwordHashOf(h, LONG_EMAIL)).toBe(hash);
  });

  it('with a breached new password returns 400 password_rejected breached', async () => {
    // Given
    const { h, cookie } = await adaWithSession({
      hibp: { enabled: true, fetch: hibpStub([BREACHED_PASSWORD]) },
    });
    const hash = passwordHashOf(h);

    // When
    const response = await change(h, cookie, TEST_PASSWORD, BREACHED_PASSWORD);

    // Then
    await expectRejected(response, 'breached');
    expect(passwordHashOf(h)).toBe(hash);
  });

  it('with a 14 code point new password returns password_rejected too_short, not validation_failed', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await change(h, cookie, TEST_PASSWORD, PASSWORD_14);

    // Then
    await expectRejected(response, 'too_short');
  });

  it('with a 129 code point new password returns password_rejected too_long', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await change(h, cookie, TEST_PASSWORD, PASSWORD_129);

    // Then
    await expectRejected(response, 'too_long');
  });

  it.each<[number, string]>([
    [15, PASSWORD_15],
    [128, PASSWORD_128],
  ])('with a %i code point new password returns 200 and signs in', async (_length, password) => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await change(h, cookie, TEST_PASSWORD, password);

    // Then
    expect(response.status).toBe(200);
    expect((await h.signIn(TEST_EMAIL, password)).status).toBe(200);
  });

  it('counts code points after NFKC at the bottom: 14 after NFKC are too_short and 15 (8 raw) are accepted', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const tooShort = await change(h, cookie, TEST_PASSWORD, NFKC_14);
    const accepted = await change(h, cookie, TEST_PASSWORD, NFKC_15);

    // Then
    await expectRejected(tooShort, 'too_short');
    expect(accepted.status).toBe(200);
  });

  it('counts code points after NFKC at the top: 128 are accepted and 129 are too_long', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const tooLong = await change(h, cookie, TEST_PASSWORD, NFKC_129);
    const accepted = await change(h, cookie, TEST_PASSWORD, NFKC_128);

    // Then
    await expectRejected(tooLong, 'too_long');
    expect(accepted.status).toBe(200);
  });

  it('with a wrong current password and a breached new password answers password_rejected, hash unchanged', async () => {
    // Given
    const { h, cookie } = await adaWithSession({
      hibp: { enabled: true, fetch: hibpStub([BREACHED_PASSWORD]) },
    });
    const hash = passwordHashOf(h);

    // When
    const response = await change(h, cookie, WRONG_PASSWORD, BREACHED_PASSWORD);

    // Then
    await expectRejected(response, 'breached');
    expect(passwordHashOf(h)).toBe(hash);
  });

  it('with a wrong current password and a too short new password answers password_rejected', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await change(h, cookie, WRONG_PASSWORD, PASSWORD_14);

    // Then
    await expectRejected(response, 'too_short');
  });

  it('asks the breach service about an acceptable length and not about a too short one', async () => {
    // Given
    const { h, cookie } = await adaWithSession({
      hibp: { enabled: true, fetch: hibpStub([]) },
    });
    const afterSignUp = h.hibpCalls.length;
    await change(h, cookie, TEST_PASSWORD, PASSWORD_14);
    const afterShort = h.hibpCalls.length;

    // When
    const response = await change(h, cookie, TEST_PASSWORD, NEW_PASSWORD);

    // Then
    expect(afterShort).toBe(afterSignUp);
    expect(response.status).toBe(200);
    expect(h.hibpCalls.length - afterShort).toBe(1);
  });

  it('never sends the new password to the breach service, only a hash prefix', async () => {
    // Given
    const { h, cookie } = await adaWithSession({
      hibp: { enabled: true, fetch: hibpStub([]) },
    });

    // When
    await change(h, cookie, TEST_PASSWORD, NEW_PASSWORD);

    // Then
    expect(h.hibpCalls.at(-1)?.url).not.toContain(NEW_PASSWORD);
    expect(h.hibpCalls.at(-1)?.url).toMatch(/\/range\/[0-9A-F]{5}$/);
  });
});
