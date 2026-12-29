import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import {
  ACCOUNT_INVALID_TOKEN,
  APPROVED_CALLBACK,
  CHANGE_EMAIL_CALLBACK,
  CHANGE_EMAIL_PATH,
  NEW_EMAIL,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  TEST_EMAIL,
  TEST_PASSWORD,
  adaWithSession as adaWithSessionIn,
  adaWithSessions,
  changeEmailBody,
  changeEmailLinkOf,
  headersWithoutVolatile,
  meOf,
  meUserOf,
  requestChangeEmail,
  sessionCookiePair,
  settleMails,
  trackHarnesses,
  waitForMails,
  withCookie,
  type AuthHarness,
} from './test-support.js';

const LONG_DOMAIN = `${'b'.repeat(61)}.${'c'.repeat(61)}.${'d'.repeat(61)}.com`;
const EMAIL_254 = `${'a'.repeat(254 - LONG_DOMAIN.length - 1)}@${LONG_DOMAIN}`;
const EMAIL_255 = `${'a'.repeat(243)}@example.com`;

// AC-016: no address or password in any log line or body of any test here.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  NEW_EMAIL,
  EMAIL_254,
  EMAIL_255,
  TEST_PASSWORD,
  OTHER_PASSWORD,
]);

const adaWithSession = () => adaWithSessionIn(track);

const requestChange = (h: AuthHarness, cookie: string, body: unknown = changeEmailBody()) =>
  h.post(CHANGE_EMAIL_PATH, body, withCookie(cookie));

const meUser = meUserOf;

/** Every mail the account flows send, so a test can show that none was added. */
const accountMails = (h: AuthHarness) =>
  h.sent.filter((mail) => mail.kind.startsWith('change-email') || mail.kind === 'account-deleted');

describe('POST /api/auth/change-email asks the current inbox first (AC-005)', () => {
  it('returns 200 {} and mails one change-email-approve with one link to the current address only', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await requestChange(h, cookie);
    await waitForMails(h, TEST_EMAIL, 'change-email-approve', 1);
    await settleMails();

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(h.mailsOf(TEST_EMAIL, 'change-email-approve')).toHaveLength(1);
    expect(h.mailsOf(TEST_EMAIL, 'change-email-approve')[0]?.links).toHaveLength(1);
    expect(h.mailsOf(NEW_EMAIL)).toEqual([]);
    expect(accountMails(h)).toHaveLength(1);
  });

  it('leaves GET /api/me on the old address', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    await requestChange(h, cookie);

    // Then
    expect(await meUser(h, cookie)).toMatchObject({ email: TEST_EMAIL, emailVerified: true });
  });

  it('puts the approve callback in the approve link', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const { approve } = await requestChangeEmail(h, cookie);

    // Then
    expect(new URL(approve.url).searchParams.get('callbackURL')).toBe(APPROVED_CALLBACK);
  });

  it.each<[string, unknown]>([
    ['an invalid email', { newEmail: 'not-an-email', callbackURL: CHANGE_EMAIL_CALLBACK }],
    ['an email of 255 characters', { newEmail: EMAIL_255, callbackURL: CHANGE_EMAIL_CALLBACK }],
    ['no newEmail', { callbackURL: CHANGE_EMAIL_CALLBACK }],
    ['no callbackURL', { newEmail: NEW_EMAIL }],
    ['another callbackURL', { newEmail: NEW_EMAIL, callbackURL: '/account' }],
    ['the approve callbackURL', { newEmail: NEW_EMAIL, callbackURL: APPROVED_CALLBACK }],
    ['an absolute callbackURL', { newEmail: NEW_EMAIL, callbackURL: 'https://evil.example/' }],
    ['an extra userId', { ...changeEmailBody(), userId: 'someone-else' }],
    ['an extra email', { ...changeEmailBody(), email: OTHER_EMAIL }],
    ['a non-string newEmail', { newEmail: 1, callbackURL: CHANGE_EMAIL_CALLBACK }],
  ])('with %s returns 400 validation_failed and sends no mail', async (_name, body) => {
    // Given
    const { h, cookie } = await adaWithSession();
    const before = accountMails(h).length;
    const calls = h.libraryCalls;

    // When
    const response = await requestChange(h, cookie, body);
    await settleMails();

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
    expect(accountMails(h)).toHaveLength(before);
    expect(h.libraryCalls).toBe(calls);
  });

  it('with an email of exactly 254 characters is accepted', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await requestChange(h, cookie, changeEmailBody(EMAIL_254));

    // Then
    expect(EMAIL_254).toHaveLength(254);
    expect(response.status).toBe(200);
  });

  it('with " ADA.New@Example.com " treats it as ada.new@example.com and mails the verify link there later', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const { approve } = await requestChangeEmail(h, cookie, ' ADA.New@Example.com ');

    // When
    await h.approveEmail(approve);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);

    // Then
    expect(h.mailsOf(NEW_EMAIL, 'change-email-verify')).toHaveLength(1);
  });
});

describe('GET /api/auth/verify-email with the approve link (AC-006)', () => {
  it('redirects to /account?email=approved, mails one change-email-verify to the new address only and keeps the old email', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const { approve } = await requestChangeEmail(h, cookie);

    // When
    const response = await h.approveEmail(approve);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
    await settleMails();

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(h.mailsOf(NEW_EMAIL)).toHaveLength(1);
    expect(h.mailsOf(NEW_EMAIL, 'change-email-verify')[0]?.links).toHaveLength(1);
    expect(h.mailsOf(TEST_EMAIL, 'change-email-verify')).toEqual([]);
    expect(await meUser(h, cookie)).toMatchObject({ email: TEST_EMAIL });
  });

  it('works without a session and, once, with the caller\u2019s own session', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const first = (await requestChangeEmail(h, cookie)).approve;

    // When
    const withoutSession = await h.approveEmail(first);
    const second = (await requestChangeEmail(h, cookie, 'ada.other@example.com')).approve;
    const withSession = await h.approveEmail(second, cookie);

    // Then
    expect(withoutSession.status).toBe(200);
    expect(withSession.status).toBe(200);
  });

  it('opening the link only leads to the confirm page: nothing is mailed and it stays usable', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const { approve } = await requestChangeEmail(h, cookie);

    // When
    const opened = await h.get(approve.path);
    await h.get(approve.path);
    await settleMails();

    // Then
    expect(opened.status).toBe(302);
    expect(opened.headers.get('Location')).toBe(
      `/account/confirm-email?token=${encodeURIComponent(approve.token)}`,
    );
    expect(h.mailsOf(NEW_EMAIL)).toEqual([]);
    expect((await h.approveEmail(approve)).status).toBe(200);
  });

  it('a taken address is answered like a free one, and approving it changes nothing', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
    const { approve } = await requestChangeEmail(h, cookie, OTHER_EMAIL);
    const before = accountMails(h).length;

    // When
    const response = await h.approveEmail(approve, cookie);
    await settleMails();

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(accountMails(h)).toHaveLength(before);
    expect(await meUser(h, cookie)).toMatchObject({ email: TEST_EMAIL });
  });

  it('pressed in another user\u2019s session is refused, mails nothing and stays usable for its owner', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const bobCookie =
      sessionCookiePair(await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace')) ?? '';
    const { approve } = await requestChangeEmail(h, cookie);
    const before = accountMails(h).length;

    // When
    const response = await h.approveEmail(approve, bobCookie);
    await settleMails();

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('invalid_token');
    expect(accountMails(h)).toHaveLength(before);
    expect(await meUser(h, cookie)).toMatchObject({ email: TEST_EMAIL });
    expect(await meUser(h, bobCookie)).toMatchObject({ email: OTHER_EMAIL });
    expect((await h.approveEmail(approve, cookie)).status).toBe(200);
  });
});

describe('GET /api/auth/verify-email with the verify link (AC-007)', () => {
  async function approved() {
    const { h, cookie, cookieB } = await adaWithSessions(track);
    const { approve, verifyPath } = await requestChangeEmail(h, cookie);
    await h.approveEmail(approve);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
    return { h, cookie, cookieB, approve, path: verifyPath() };
  }

  it('redirects to /account?email=changed and GET /api/me shows the new verified email', async () => {
    // Given
    const { h, cookie, path } = await approved();

    // When
    const response = await h.get(path);

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(CHANGE_EMAIL_CALLBACK);
    expect(await meUser(h, cookie)).toMatchObject({ email: NEW_EMAIL, emailVerified: true });
  });

  it('signs in with the new email and the unchanged password, and refuses the old email', async () => {
    // Given
    const { h, path } = await approved();
    await h.get(path);

    // When
    const withNew = await h.signIn(NEW_EMAIL, TEST_PASSWORD);
    const withOld = await h.signIn(TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(withNew.status).toBe(200);
    expect(withOld.status).toBe(401);
    expect(ApiError.parse(await withOld.json()).error.code).toBe('invalid_credentials');
  });

  it('keeps sessions A and B valid', async () => {
    // Given
    const { h, cookie, cookieB, path } = await approved();

    // When
    await h.get(path);

    // Then
    expect((await meOf(h, cookie)).status).toBe(200);
    expect((await meOf(h, cookieB)).status).toBe(200);
  });

  it('does not let the new email sign in before the verify link is followed', async () => {
    // Given
    const { h } = await approved();

    // When
    const response = await h.signIn(NEW_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(401);
  });

  it('works without a session', async () => {
    // Given
    const { h, cookie, path } = await approved();

    // When
    const response = await h.get(path);

    // Then
    expect(response.headers.get('Location')).toBe(CHANGE_EMAIL_CALLBACK);
    expect(await meUser(h, cookie)).toMatchObject({ email: NEW_EMAIL });
  });

  it('followed a second time redirects to /account?error=INVALID_TOKEN and the email stays the new one', async () => {
    // Given
    const { h, cookie, path } = await approved();
    await h.get(path);

    // When
    const response = await h.get(path);

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(ACCOUNT_INVALID_TOKEN);
    expect(await meUser(h, cookie)).toMatchObject({ email: NEW_EMAIL });
  });

  it('puts the verify callback and a token of its own in the verify link', async () => {
    // Given
    const { h, approve } = await approved();

    // When
    const verify = changeEmailLinkOf(h, NEW_EMAIL, 'change-email-verify');

    // Then
    expect(new URL(verify.url).searchParams.get('callbackURL')).toBe(CHANGE_EMAIL_CALLBACK);
    expect(verify.token).not.toBe(approve.token);
  });
});

describe('POST /api/auth/change-email does not reveal whether the new address is taken (AC-009)', () => {
  async function adaAndGrace() {
    const { h, cookie } = await adaWithSession();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
    return { h, cookie };
  }

  it('answers a taken address with the same status, body and headers as a free one', async () => {
    // Given
    const { h, cookie } = await adaAndGrace();

    // When
    const free = await requestChange(h, cookie, changeEmailBody(NEW_EMAIL));
    const taken = await requestChange(h, cookie, changeEmailBody(OTHER_EMAIL));

    // Then
    expect(taken.status).toBe(free.status);
    expect(await taken.text()).toBe(await free.text());
    expect(headersWithoutVolatile(taken)).toEqual(headersWithoutVolatile(free));
    expect(taken.status).toBe(200);
  });

  it('asks the current address as for a free one and mails the taken one nothing', async () => {
    // Given
    const { h, cookie } = await adaAndGrace();

    // When
    await requestChange(h, cookie, changeEmailBody(OTHER_EMAIL));
    await waitForMails(h, TEST_EMAIL, 'change-email-approve', 1);
    await settleMails();

    // Then
    expect(h.mailsOf(TEST_EMAIL, 'change-email-approve')).toHaveLength(1);
    expect(accountMails(h)).toHaveLength(1);
    expect(h.queryAll<{ email: string }>('SELECT email FROM users ORDER BY email')).toEqual([
      { email: TEST_EMAIL },
      { email: OTHER_EMAIL },
    ]);
  });

  it('treats a taken address in another case or with spaces the same way', async () => {
    // Given
    const { h, cookie } = await adaAndGrace();
    const reference = await requestChange(h, cookie, changeEmailBody(OTHER_EMAIL));

    // When
    const response = await requestChange(h, cookie, changeEmailBody(' GRACE@Example.com '));
    await settleMails();

    // Then
    expect(await response.text()).toBe(await reference.text());
    expect(h.mailsOf(OTHER_EMAIL).filter((mail) => mail.kind.startsWith('change-email'))).toEqual(
      [],
    );
  });

  it.each([TEST_EMAIL, 'ADA@EXAMPLE.COM', '  Ada@Example.com '])(
    'with the current address as %j returns 400 validation_failed on newEmail without calling the library or mailing',
    async (newEmail) => {
      // Given
      const { h, cookie } = await adaWithSession();
      const calls = h.libraryCalls;
      const before = accountMails(h).length;

      // When
      const response = await requestChange(h, cookie, changeEmailBody(newEmail));
      await settleMails();

      // Then
      expect(response.status).toBe(400);
      const body = ApiError.parse(await response.json());
      expect(body.error.code).toBe('validation_failed');
      expect(body.error.details?.[0]?.path).toBe('newEmail');
      expect(h.libraryCalls).toBe(calls);
      expect(accountMails(h)).toHaveLength(before);
    },
  );
});
