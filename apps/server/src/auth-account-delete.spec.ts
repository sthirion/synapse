import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import { createMailService } from './mail/mail-service.js';
import { createOutboxTransport } from './mail/outbox-transport.js';
import {
  DAY_MS,
  DELETE_USER_PATH,
  NEW_PASSWORD,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  TEST_EMAIL,
  TEST_PASSWORD,
  UNAUTHENTICATED_BODY,
  WRONG_PASSWORD,
  adaWithSessions as adaWithSessionsIn,
  logEntries,
  meOf,
  parseSetCookie,
  rowCountsOf,
  sessionCookiePair,
  settleMails,
  trackHarnesses,
  waitForMails,
  withCookie,
  type AuthHarness,
  type AuthHarnessOptions,
} from './test-support.js';

// AC-016: no address or password in any log line or body of any test here.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  TEST_PASSWORD,
  WRONG_PASSWORD,
  NEW_PASSWORD,
  OTHER_PASSWORD,
]);

const adaWithSessions = (options: AuthHarnessOptions = {}) => adaWithSessionsIn(track, options);

/** 128 astral code points: 256 UTF-16 units, so a `.length` check would refuse them. */
const ASTRAL_128 = '\u{1F600}'.repeat(128);

const remove = (h: AuthHarness, cookie: string, password: string) =>
  h.post(DELETE_USER_PATH, { password }, withCookie(cookie));

const INTACT = { users: 1, sessions: 2, identities: 1 };
const GONE = { users: 0, sessions: 0, identities: 0 };
const deletedMails = (h: AuthHarness) => h.mailsOf(TEST_EMAIL, 'account-deleted');

describe('POST /api/auth/delete-user with a wrong password (AC-010)', () => {
  it('returns 400 invalid_current_password and keeps the user, sessions and identity', async () => {
    // Given
    const { h, cookie } = await adaWithSessions();

    // When
    const response = await remove(h, cookie, WRONG_PASSWORD);

    // Then
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: 'invalid_current_password', message: 'Current password is incorrect.' },
    });
    expect(rowCountsOf(h)).toEqual(INTACT);
  });

  it('clears no cookie, sends no account-deleted mail and keeps both sessions working', async () => {
    // Given
    const { h, cookie, cookieB } = await adaWithSessions();

    // When
    const response = await remove(h, cookie, WRONG_PASSWORD);
    await settleMails();

    // Then
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(deletedMails(h)).toEqual([]);
    expect((await meOf(h, cookie)).status).toBe(200);
    expect((await meOf(h, cookieB)).status).toBe(200);
  });

  it('with Bob\u2019s correct password returns 400 invalid_current_password and deletes neither account (AC-014)', async () => {
    // Given
    const { h, cookie } = await adaWithSessions();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');

    // When
    const response = await remove(h, cookie, OTHER_PASSWORD);

    // Then
    expect(ApiError.parse(await response.json()).error.code).toBe('invalid_current_password');
    expect(rowCountsOf(h)).toEqual(INTACT);
    expect(rowCountsOf(h, OTHER_EMAIL)).toEqual({ users: 1, sessions: 1, identities: 1 });
  });

  it.each<[string, unknown]>([
    ['an empty password', { password: '' }],
    ['no password', {}],
    ['a password of 129 code points', { password: 'a'.repeat(129) }],
    ['a non-string password', { password: 123 }],
    ['an extra token', { password: TEST_PASSWORD, token: 'abc' }],
    ['an extra callbackURL', { password: TEST_PASSWORD, callbackURL: '/goodbye' }],
    ['an extra userId', { password: TEST_PASSWORD, userId: 'someone-else' }],
  ])('with %s returns 400 validation_failed and deletes nothing', async (_name, body) => {
    // Given
    const { h, cookie } = await adaWithSessions();
    const calls = h.libraryCalls;

    // When
    const response = await h.post(DELETE_USER_PATH, body, withCookie(cookie));
    await settleMails();

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
    expect(rowCountsOf(h)).toEqual(INTACT);
    expect(h.libraryCalls).toBe(calls);
    expect(deletedMails(h)).toEqual([]);
  });

  it.each<[string, string]>([
    ['128 ASCII code points', 'a'.repeat(128)],
    ['128 astral code points (256 UTF-16 units)', ASTRAL_128],
  ])(
    'with a password of %s reaches the library and answers invalid_current_password',
    async (_name, password) => {
      // Given
      const { h, cookie } = await adaWithSessions();
      const calls = h.libraryCalls;

      // When
      const response = await remove(h, cookie, password);

      // Then
      expect(ApiError.parse(await response.json()).error.code).toBe('invalid_current_password');
      expect(h.libraryCalls).toBe(calls + 1);
    },
  );
});

describe('POST /api/auth/delete-user with the correct password (AC-011)', () => {
  it('returns 200 {} and expires the session cookie', async () => {
    // Given
    const { h, cookie } = await adaWithSessions();

    // When
    const response = await remove(h, cookie, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    const cleared = response.headers
      .getSetCookie()
      .map(parseSetCookie)
      .find((entry) => entry.name.endsWith('session_token'));
    expect(cleared?.value).toBe('');
    expect(cleared?.attributes.get('max-age')).toBe('0');
  });

  it('removes Ada\u2019s rows in users, auth_sessions (A and B) and auth_identities', async () => {
    // Given
    const { h, cookie } = await adaWithSessions();
    expect(rowCountsOf(h)).toEqual(INTACT);

    // When
    await remove(h, cookie, TEST_PASSWORD);

    // Then
    expect(rowCountsOf(h)).toEqual(GONE);
    expect(h.sessions()).toEqual([]);
  });

  it('answers 401 unauthenticated for both sessions and refuses her credentials', async () => {
    // Given
    const { h, cookie, cookieB } = await adaWithSessions();

    // When
    await remove(h, cookie, TEST_PASSWORD);

    // Then
    for (const stale of [cookie, cookieB]) {
      const me = await meOf(h, stale);
      expect(me.status).toBe(401);
      expect(await me.json()).toEqual(UNAUTHENTICATED_BODY);
    }
    const signIn = await h.signIn(TEST_EMAIL, TEST_PASSWORD);
    expect(signIn.status).toBe(401);
    expect(ApiError.parse(await signIn.json()).error.code).toBe('invalid_credentials');
  });

  it('sends exactly one account-deleted mail to Ada\u2019s address, without a link', async () => {
    // Given
    const { h, cookie } = await adaWithSessions();

    // When
    await remove(h, cookie, TEST_PASSWORD);
    await waitForMails(h, TEST_EMAIL, 'account-deleted', 1);
    await settleMails();

    // Then
    expect(deletedMails(h)).toHaveLength(1);
    expect(deletedMails(h)[0]?.links).toEqual([]);
  });

  it('deletes a session created more than one day earlier', async () => {
    // Given
    const { h, cookie } = await adaWithSessions();
    h.sqlite.prepare('UPDATE auth_sessions SET created_at = ?').run(Date.now() - 2 * DAY_MS);

    // When
    const response = await remove(h, cookie, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
    expect(rowCountsOf(h)).toEqual(GONE);
  });

  it('leaves another account untouched', async () => {
    // Given
    const { h, cookie } = await adaWithSessions();
    const bobCookie = sessionCookiePair(
      await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace'),
    );

    // When
    await remove(h, cookie, TEST_PASSWORD);

    // Then
    expect(rowCountsOf(h, OTHER_EMAIL)).toEqual({ users: 1, sessions: 1, identities: 1 });
    expect((await meOf(h, bobCookie ?? '')).status).toBe(200);
  });

  it('still answers 200 and deletes when the mail transport fails, logging only kind and userId', async () => {
    // Given
    let failing = false;
    const { h, cookie } = await adaWithSessions({
      mail: (logger, outbox) => {
        const outboxTransport = createOutboxTransport(outbox, logger, undefined, false);
        return createMailService(
          {
            send: (message) =>
              failing
                ? Promise.reject(new Error(`smtp down for ${message.to}`))
                : outboxTransport.send(message),
          },
          logger,
        );
      },
    });
    const [user] = h.queryAll<{ id: string }>('SELECT id FROM users');
    failing = true;

    // When
    const response = await remove(h, cookie, TEST_PASSWORD);
    await settleMails();

    // Then
    expect(response.status).toBe(200);
    expect(rowCountsOf(h)).toEqual(GONE);
    expect(logEntries(h, 'mail_send_failed')).toEqual([
      {
        time: expect.any(String) as unknown,
        level: 'warn',
        msg: 'mail_send_failed',
        kind: 'account-deleted',
        userId: user?.id,
      },
    ]);
  });

  it('lets the same address sign up again as a new account', async () => {
    // Given
    const { h, cookie } = await adaWithSessions();
    const [oldUser] = h.queryAll<{ id: string }>('SELECT id FROM users');
    await remove(h, cookie, TEST_PASSWORD);

    // When
    const response = await h.createVerifiedUser(TEST_EMAIL, NEW_PASSWORD);

    // Then
    expect(response.status).toBe(302);
    const [newUser] = h.queryAll<{ id: string }>(
      'SELECT id FROM users WHERE email = ?',
      TEST_EMAIL,
    );
    expect(newUser?.id).not.toBe(oldUser?.id);
    expect((await h.signIn(TEST_EMAIL, NEW_PASSWORD)).status).toBe(200);
    expect((await h.signIn(TEST_EMAIL, TEST_PASSWORD)).status).toBe(401);
  });
});
