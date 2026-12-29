import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import {
  ACCOUNT_ROUTES,
  CHANGE_EMAIL_PATH,
  CHANGE_PASSWORD_PATH,
  NEW_EMAIL,
  NEW_PASSWORD,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  SIGN_OUT_PATH,
  TEST_EMAIL,
  TEST_ORIGIN,
  TEST_PASSWORD,
  UNAUTHENTICATED_BODY,
  WRONG_PASSWORD,
  adaWithSession as adaWithSessionIn,
  changePasswordBody,
  hibpStub,
  meOf,
  passwordHashOf,
  requestChangeEmail,
  rowCountsOf,
  settleMails,
  trackHarnesses,
  validAccountBody,
  withCookie,
  type AuthHarness,
} from './test-support.js';

const BREACHED_PASSWORD = 'breached-staple-Vc29-battery';

// AC-016: no address or password in any log line or body of any test here.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  NEW_EMAIL,
  TEST_PASSWORD,
  WRONG_PASSWORD,
  NEW_PASSWORD,
  OTHER_PASSWORD,
  BREACHED_PASSWORD,
]);

const adaWithSession = () =>
  adaWithSessionIn(track, { hibp: { enabled: true, fetch: hibpStub([BREACHED_PASSWORD]) } });

/** What a refused request must leave alone. */
function snapshot(h: AuthHarness) {
  return {
    users: h.queryAll('SELECT id, email, display_name, email_verified FROM users ORDER BY email'),
    hash: passwordHashOf(h),
    rows: rowCountsOf(h),
    mails: h.sent.length,
  };
}

describe('the four account routes need a live session (AC-012)', () => {
  const states = ['no session', 'an expired session', 'a signed-out session'] as const;

  async function cookieFor(h: AuthHarness, cookie: string, state: (typeof states)[number]) {
    if (state === 'an expired session') {
      h.sqlite.prepare('UPDATE auth_sessions SET expires_at = ?').run(Date.now() - 1000);
      return cookie;
    }
    if (state === 'a signed-out session') {
      await h.post(SIGN_OUT_PATH, undefined, withCookie(cookie));
      return cookie;
    }
    return undefined;
  }

  const bodies: [string, (path: string) => unknown][] = [
    ['a valid body', validAccountBody],
    ['an invalid body', () => ({ unexpected: true })],
    ['an unparseable body', () => '{"broken": '],
  ];

  describe.each(ACCOUNT_ROUTES)('POST %s', (path) => {
    it.each(
      states.flatMap((state) => bodies.map(([label, body]) => [state, label, body] as const)),
    )(
      'with %s and %s returns 401 unauthenticated before validation, with no mail, library call or breach lookup',
      async (state, _label, body) => {
        // Given
        const { h, cookie } = await adaWithSession();
        const sent = await cookieFor(h, cookie, state);
        const before = snapshot(h);
        const calls = h.libraryCalls;
        const lookups = h.hibpCalls.length;
        const reference = await meOf(h, '');

        // When
        const response = await h.post(path, body(path), sent ? withCookie(sent) : {});
        await settleMails();

        // Then
        expect(response.status).toBe(401);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual(UNAUTHENTICATED_BODY);
        expect(text).toBe(await reference.text());
        expect(h.libraryCalls).toBe(calls);
        expect(h.hibpCalls).toHaveLength(lookups);
        expect(h.sent).toHaveLength(before.mails);
        expect(snapshot(h).users).toEqual(before.users);
      },
    );
  });

  it('POST /api/auth/change-password with a signed-out session and a breached password does not ask the breach service', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await h.post(SIGN_OUT_PATH, undefined, withCookie(cookie));
    const lookups = h.hibpCalls.length;

    // When
    const response = await h.post(
      CHANGE_PASSWORD_PATH,
      changePasswordBody(TEST_PASSWORD, BREACHED_PASSWORD),
      withCookie(cookie),
    );

    // Then
    expect(response.status).toBe(401);
    expect(h.hibpCalls).toHaveLength(lookups);
  });
});

describe('the four account routes check the Origin (AC-013)', () => {
  describe.each(ACCOUNT_ROUTES)('POST %s', (path) => {
    it.each<[string, string | null]>([
      ['no Origin', null],
      ['a foreign Origin', 'https://evil.example'],
      ['a look-alike Origin', `${TEST_ORIGIN}.evil.example`],
    ])('with %s returns 403 origin_rejected and changes nothing', async (_name, origin) => {
      // Given
      const { h, cookie } = await adaWithSession();
      const before = snapshot(h);

      // When
      const response = await h.post(path, validAccountBody(path), withCookie(cookie, { origin }));
      await settleMails();

      // Then
      expect(response.status).toBe(403);
      expect(ApiError.parse(await response.json()).error.code).toBe('origin_rejected');
      expect(snapshot(h)).toEqual(before);
      expect((await meOf(h, cookie)).status).toBe(200);
    });
  });

  it('GET on an approve link only leads to the confirm page, also with a foreign Origin, and the press on it is Origin-checked', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const { approve } = await requestChangeEmail(h, cookie);

    // When
    const opened = await h.send(approve.path, { headers: { Origin: 'https://evil.example' } });
    const pressed = await h.post(
      '/api/auth/approve-email-change',
      { token: approve.token },
      { origin: 'https://evil.example' },
    );

    // Then
    expect(opened.status).toBe(302);
    expect(opened.headers.get('Location')).toMatch(/^\/account\/confirm-email\?token=/);
    expect(pressed.status).toBe(403);
    expect((await h.approveEmail(approve)).status).toBe(200);
  });
});

describe('each account route acts only on the caller\u2019s own account (AC-014)', () => {
  describe.each(ACCOUNT_ROUTES)('POST %s', (path) => {
    it.each<[string, Record<string, unknown>]>([
      ['userId', { userId: 'someone-else' }],
      ['id', { id: 'someone-else' }],
      ['email', { email: OTHER_EMAIL }],
    ])(
      'with an extra %s field returns 400 validation_failed and leaves the other account alone',
      async (_name, extra) => {
        // Given
        const { h, cookie } = await adaWithSession();
        await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
        const before = snapshot(h);
        const bobHash = passwordHashOf(h, OTHER_EMAIL);
        const calls = h.libraryCalls;
        const body = { ...(validAccountBody(path) as Record<string, unknown>), ...extra };

        // When
        const response = await h.post(path, body, withCookie(cookie));
        await settleMails();

        // Then
        expect(response.status).toBe(400);
        expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
        expect(h.libraryCalls).toBe(calls);
        expect(passwordHashOf(h, OTHER_EMAIL)).toBe(bobHash);
        expect(rowCountsOf(h, OTHER_EMAIL)).toEqual({ users: 1, sessions: 1, identities: 1 });
        expect(snapshot(h)).toEqual(before);
      },
    );
  });
});

describe('only the account routes of the library are mounted (AC-017)', () => {
  it.each<[string, string]>([
    ['GET', '/api/auth/delete-user/callback'],
    ['POST', '/api/auth/delete-user/callback'],
    ['POST', '/api/auth/set-password'],
    ['POST', '/api/auth/revoke-sessions'],
    ['POST', '/api/auth/revoke-session'],
    ['POST', '/api/auth/revoke-other-sessions'],
    ['GET', '/api/auth/list-sessions'],
    ['POST', '/api/auth/update-user/'],
    ['POST', '/api/auth/change-password/'],
    ['POST', '/api/auth/Change-Password'],
    ['POST', '/api/auth/UPDATE-USER'],
    ['POST', '/api/auth/Change-Email'],
    ['POST', '/api/auth/Delete-User'],
    ['GET', '/api/auth/change-password'],
    ['GET', '/api/auth/update-user'],
    ['GET', '/api/auth/change-email'],
    ['GET', '/api/auth/delete-user'],
    ['POST', '/api/auth/change-email/verify'],
    ['POST', '/api/auth/update-user/x'],
  ])('%s %s returns 404 not_found without calling the library', async (method, path) => {
    // Given
    const { h, cookie } = await adaWithSession();
    const calls = h.libraryCalls;
    const before = snapshot(h);

    // When
    const response = await h.send(path, {
      method,
      headers: { Origin: TEST_ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });

    // Then
    expect(response.status).toBe(404);
    expect(ApiError.parse(await response.json()).error.code).toBe('not_found');
    expect(h.libraryCalls).toBe(calls);
    expect(snapshot(h)).toEqual(before);
  });

  it.each(ACCOUNT_ROUTES)('POST %s reaches the library', async (path) => {
    // Given
    const { h, cookie } = await adaWithSession();
    const calls = h.libraryCalls;

    // When
    await h.post(path, validAccountBody(path), withCookie(cookie));

    // Then
    expect(h.libraryCalls).toBeGreaterThan(calls);
  });

  it('PUT /api/auth/change-email returns 404 without calling the library', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const calls = h.libraryCalls;

    // When
    const response = await h.send(CHANGE_EMAIL_PATH, {
      method: 'PUT',
      headers: { Origin: TEST_ORIGIN, Cookie: cookie },
    });

    // Then
    expect(response.status).toBe(404);
    expect(h.libraryCalls).toBe(calls);
  });
});
