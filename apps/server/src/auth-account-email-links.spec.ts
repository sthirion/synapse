import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_INVALID_TOKEN,
  APPROVED_CALLBACK,
  CHANGE_EMAIL_CALLBACK,
  DAY_MS,
  NEW_EMAIL,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  SIGN_UP_INVALID_TOKEN,
  TEST_EMAIL,
  TEST_PASSWORD,
  TEST_START,
  VERIFY_PATH,
  changeEmailLinkOf,
  createAuthHarness,
  findLeaks,
  meOf,
  meUserOf,
  requestChangeEmail,
  sessionCookiePair,
  settleMails,
  tamperLastSegment,
  trackHarnesses,
  waitForMails,
  type AuthHarness,
} from './test-support.js';

const SIGN_UP_CALLBACK = '/verify-email';
const MAX_TOKEN_LENGTH = 2048;

// AC-016: no address or password in any log line or body of any test here. The tokens of a flow
// are checked per test in `expectRefusedBeforeLibrary`.
const track = trackHarnesses([TEST_EMAIL, OTHER_EMAIL, NEW_EMAIL, TEST_PASSWORD, OTHER_PASSWORD]);

/**
 * A token of exactly `length` characters whose claims carry the change-email `requestType`, so only
 * the length cap (and not the type check) can refuse it before the library.
 */
function approveShapedToken(length: number): string {
  const head = Buffer.from('{"alg":"HS256"}').toString('base64url');
  const claims = Buffer.from('{"requestType":"change-email-confirmation"}').toString('base64url');
  return `${head}.${claims}.${'A'.repeat(length - head.length - claims.length - 2)}`;
}

const linkOf = (token: string, ...callbacks: string[]): string => {
  const parts = token === '' ? [] : [`token=${encodeURIComponent(token)}`];
  for (const callback of callbacks) parts.push(`callbackURL=${encodeURIComponent(callback)}`);
  return `${VERIFY_PATH}?${parts.join('&')}`;
};

interface Flow {
  h: AuthHarness;
  cookie: string;
  approveToken: string;
  verifyToken: string;
  signUpToken: string;
}

/**
 * Ada with a signed-in session, an approved change to the new address (so both change-email tokens
 * exist) and an unverified Grace (whose sign-up token has no `requestType`).
 */
async function flow(): Promise<Flow> {
  const h = track(createAuthHarness());
  const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
  const { approve } = await requestChangeEmail(h, cookie);
  await h.approveEmail(approve);
  await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
  await h.signUp({ email: OTHER_EMAIL, password: OTHER_PASSWORD, name: 'Grace' });
  await settleMails();
  return {
    h,
    cookie,
    approveToken: approve.token,
    verifyToken: changeEmailLinkOf(h, NEW_EMAIL, 'change-email-verify').token,
    signUpToken: h.verifyLink(OTHER_EMAIL).token,
  };
}

const userRows = (h: AuthHarness) =>
  h.queryAll<{ email: string; email_verified: number }>(
    'SELECT email, email_verified FROM users ORDER BY email',
  );

/** Follows a link and checks that nothing changed: no library call, no mail, same rows. */
async function expectRefusedBeforeLibrary(f: Flow, path: string, location: string) {
  const calls = f.h.libraryCalls;
  const mails = f.h.sent.length;
  const rows = userRows(f.h);

  const response = await f.h.get(path);
  await settleMails();

  expect(response.status).toBe(302);
  expect(response.headers.get('Location')).toBe(location);
  expect(f.h.libraryCalls).toBe(calls);
  expect(f.h.sent).toHaveLength(mails);
  expect(userRows(f.h)).toEqual(rows);
  expect(findLeaks(f.h, [f.approveToken, f.verifyToken, f.signUpToken])).toEqual([]);
}

describe('GET /api/auth/verify-email with a broken change-email link (AC-008)', () => {
  it.each<['approve' | 'verify', string]>([
    ['approve', APPROVED_CALLBACK],
    ['verify', CHANGE_EMAIL_CALLBACK],
  ])(
    'with a tampered %s token redirects to /account?error=INVALID_TOKEN and changes nothing',
    async (kind, callback) => {
      // Given
      const f = await flow();
      const token = kind === 'approve' ? f.approveToken : f.verifyToken;
      const mails = f.h.sent.length;

      // When
      const response = await f.h.get(linkOf(tamperLastSegment(token), callback));
      await settleMails();

      // Then
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe(ACCOUNT_INVALID_TOKEN);
      expect(f.h.sent).toHaveLength(mails);
      expect(userRows(f.h)).toContainEqual({ email: TEST_EMAIL, email_verified: 1 });
    },
  );

  it.each<[string, (f: Flow) => string]>([
    ['no token', () => linkOf('', APPROVED_CALLBACK)],
    [
      'a repeated token',
      (f) =>
        `${linkOf(f.approveToken, APPROVED_CALLBACK)}&token=${encodeURIComponent(f.approveToken)}`,
    ],
    [
      'an approve-shaped token over 2048 characters',
      () => linkOf(approveShapedToken(MAX_TOKEN_LENGTH + 1), APPROVED_CALLBACK),
    ],
  ])(
    'with %s redirects to /account?error=INVALID_TOKEN without calling the library',
    async (_name, build) => {
      // Given
      const f = await flow();

      // When / Then
      await expectRefusedBeforeLibrary(f, build(f), ACCOUNT_INVALID_TOKEN);
    },
  );

  it('with a forged approve token of exactly 2048 characters is refused before the library', async () => {
    // Given
    const f = await flow();
    const calls = f.h.libraryCalls;

    // When
    const response = await f.h.get(linkOf(approveShapedToken(MAX_TOKEN_LENGTH), APPROVED_CALLBACK));

    // Then
    expect(response.headers.get('Location')).toBe(ACCOUNT_INVALID_TOKEN);
    expect(f.h.libraryCalls).toBe(calls);
  });

  it.each<[string, string]>([
    ['a missing', ''],
    ['a repeated', 'twice'],
  ])(
    'with %s callbackURL and a change-email token redirects to /account?error=INVALID_TOKEN',
    async (_name, mode) => {
      // Given
      const f = await flow();
      const callbacks = mode === 'twice' ? [APPROVED_CALLBACK, APPROVED_CALLBACK] : [];

      // When / Then
      await expectRefusedBeforeLibrary(
        f,
        linkOf(f.approveToken, ...callbacks),
        ACCOUNT_INVALID_TOKEN,
      );
      await expectRefusedBeforeLibrary(
        f,
        linkOf(f.verifyToken, ...callbacks),
        ACCOUNT_INVALID_TOKEN,
      );
    },
  );

  it('with two different callbackURLs and a change-email token redirects to /account?error=INVALID_TOKEN', async () => {
    // Given
    const f = await flow();

    // When / Then
    await expectRefusedBeforeLibrary(
      f,
      linkOf(f.verifyToken, CHANGE_EMAIL_CALLBACK, APPROVED_CALLBACK),
      ACCOUNT_INVALID_TOKEN,
    );
  });

  it.each<[string, string[]]>([
    ['a missing', []],
    ['a repeated', [SIGN_UP_CALLBACK, SIGN_UP_CALLBACK]],
  ])(
    'with %s callbackURL and a sign-up token redirects to /verify-email?error=INVALID_TOKEN',
    async (_name, callbacks) => {
      // Given
      const f = await flow();

      // When / Then
      await expectRefusedBeforeLibrary(
        f,
        linkOf(f.signUpToken, ...callbacks),
        SIGN_UP_INVALID_TOKEN,
      );
    },
  );

  it.each(['/account?email=other', '/account', '/somewhere', 'https://evil.example/'])(
    'with a change-email token and the one unknown callback %s redirects to /verify-email?error=INVALID_TOKEN without the library',
    async (callback) => {
      // Given
      const f = await flow();

      // When / Then
      await expectRefusedBeforeLibrary(f, linkOf(f.approveToken, callback), SIGN_UP_INVALID_TOKEN);
      await expectRefusedBeforeLibrary(f, linkOf(f.verifyToken, callback), SIGN_UP_INVALID_TOKEN);
    },
  );

  it.each<[string, 'approveToken' | 'verifyToken' | 'signUpToken', string, string]>([
    ['an approve token', 'approveToken', CHANGE_EMAIL_CALLBACK, ACCOUNT_INVALID_TOKEN],
    ['a verify token', 'verifyToken', APPROVED_CALLBACK, ACCOUNT_INVALID_TOKEN],
    ['a sign-up token', 'signUpToken', APPROVED_CALLBACK, ACCOUNT_INVALID_TOKEN],
    ['a sign-up token', 'signUpToken', CHANGE_EMAIL_CALLBACK, ACCOUNT_INVALID_TOKEN],
    ['an approve token', 'approveToken', SIGN_UP_CALLBACK, SIGN_UP_INVALID_TOKEN],
    ['a verify token', 'verifyToken', SIGN_UP_CALLBACK, SIGN_UP_INVALID_TOKEN],
  ])(
    'with %s and callback %s answers the callback\u2019s error location, no library call, no mail',
    async (_name, token, callback, location) => {
      // Given
      const f = await flow();

      // When / Then
      await expectRefusedBeforeLibrary(f, linkOf(f[token], callback), location);
    },
  );

  it('keeps sign-up verification links working exactly as before', async () => {
    // Given
    const f = await flow();

    // When
    const opened = await f.h.get(f.h.verifyLink(OTHER_EMAIL).path);
    const confirmed = await f.h.confirmEmail(OTHER_EMAIL, OTHER_PASSWORD);

    // Then
    expect(opened.headers.get('Location')).toMatch(/^\/verify-email\?token=/);
    expect(confirmed.status).toBe(200);
    expect(userRows(f.h)).toContainEqual({ email: OTHER_EMAIL, email_verified: 1 });
  });

  it('with the new address taken between approval and verification redirects to /account?error=INVALID_TOKEN, not 500', async () => {
    // Given
    const f = await flow();
    await f.h.createVerifiedUser(NEW_EMAIL, OTHER_PASSWORD, 'Hopper');
    const rows = userRows(f.h);

    // When
    const response = await f.h.get(linkOf(f.verifyToken, CHANGE_EMAIL_CALLBACK));

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(ACCOUNT_INVALID_TOKEN);
    expect(userRows(f.h)).toEqual(rows);
    expect((await meOf(f.h, f.cookie)).status).toBe(200);
  });

  it('with a link whose token belongs to a deleted account never leaves the allowed locations', async () => {
    // Given
    const f = await flow();
    f.h.sqlite.prepare('DELETE FROM users WHERE email = ?').run(TEST_EMAIL);

    // When
    const response = await f.h.get(linkOf(f.verifyToken, CHANGE_EMAIL_CALLBACK));

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/account?error=USER_NOT_FOUND');
  });
});

describe('the 24 hour lifetime of a change-email link (AC-008)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(TEST_START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function pending() {
    const h = track(createAuthHarness());
    const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
    const { approve, verifyPath } = await requestChangeEmail(h, cookie);
    return { h, cookie, approve, verifyPath };
  }

  it('an approve link followed 2 s before 24 h still redirects to approved', async () => {
    // Given
    const { h, approve } = await pending();
    vi.setSystemTime(TEST_START + DAY_MS - 2000);

    // When
    const response = await h.approveEmail(approve);

    // Then
    expect(response.status).toBe(200);
  });

  it('an approve link opened 2 s after 24 h redirects to /account?error=TOKEN_EXPIRED, is refused and mails nothing', async () => {
    // Given
    const { h, cookie, approve } = await pending();
    vi.setSystemTime(TEST_START + DAY_MS + 2000);

    // When
    const opened = await h.get(approve.path);
    const pressed = await h.approveEmail(approve);
    await settleMails();

    // Then
    expect(opened.headers.get('Location')).toBe('/account?error=TOKEN_EXPIRED');
    expect(pressed.status).toBe(400);
    expect(h.mailsOf(NEW_EMAIL)).toEqual([]);
    expect((await meUserOf(h, cookie))['email']).toBe(TEST_EMAIL);
  });

  it('a verify link followed 2 s after its 24 h redirects to /account?error=TOKEN_EXPIRED and keeps the old email', async () => {
    // Given
    const { h, cookie, approve, verifyPath } = await pending();
    await h.approveEmail(approve);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
    const path = verifyPath();
    vi.setSystemTime(TEST_START + DAY_MS + 2000);

    // When
    const response = await h.get(path);

    // Then
    expect(response.headers.get('Location')).toBe('/account?error=TOKEN_EXPIRED');
    expect((await meUserOf(h, cookie))['email']).toBe(TEST_EMAIL);
  });

  it('a verify link followed 2 s before 24 h still changes the email', async () => {
    // Given
    const { h, approve, verifyPath } = await pending();
    await h.approveEmail(approve);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
    const path = verifyPath();
    vi.setSystemTime(TEST_START + DAY_MS - 2000);

    // When
    const response = await h.get(path);

    // Then
    expect(response.headers.get('Location')).toBe(CHANGE_EMAIL_CALLBACK);
  });

  it('a verify link mailed late lives 24 h from the approval, not from the request', async () => {
    // Given
    const { h, approve } = await pending();
    vi.setSystemTime(TEST_START + DAY_MS - 2000);
    await h.approveEmail(approve);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
    const verify = changeEmailLinkOf(h, NEW_EMAIL, 'change-email-verify');
    vi.setSystemTime(TEST_START + DAY_MS + 3_600_000);

    // When
    const response = await h.get(verify.path);

    // Then
    expect(response.headers.get('Location')).toBe(CHANGE_EMAIL_CALLBACK);
  });
});
