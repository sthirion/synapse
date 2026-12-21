import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@synapse/shared';
import { requireUser } from './auth/require-user.js';
import type { Logger } from './logger.js';
import { createMailService } from './mail/mail-service.js';
import {
  ME_PATH,
  OTHER_PASSWORD,
  RESEND_PATH,
  SIGN_IN_PATH,
  SIGN_OUT_PATH,
  SIGN_UP_PATH,
  TEST_AUTH_SECRET,
  TEST_EMAIL,
  TEST_ORIGIN,
  TEST_PASSWORD,
  UNKNOWN_EMAIL,
  VERIFY_PATH,
  WRONG_PASSWORD,
  createAuthHarness,
  sessionCookiePair,
  tamperLastSegment,
  type AuthHarness,
} from './test-support.js';

const failingMail = (mode: 'reject' | 'throw') => (logger: Logger) =>
  createMailService(
    {
      send: () => {
        if (mode === 'throw') throw new Error(`smtp down for ${TEST_EMAIL}`);
        return Promise.reject(new Error(`smtp down for ${TEST_EMAIL}`));
      },
    },
    logger,
  );

describe('route allowlist and origin check (AC-012)', () => {
  it.each([
    ['GET', '/api/auth/get-session'],
    ['GET', '/api/auth/ok'],
    ['GET', '/api/auth/list-sessions'],
    ['POST', '/api/auth/update-user/'],
    ['GET', '/api/auth/delete-user/callback'],
    ['POST', '/api/auth/set-password'],
    ['POST', '/api/auth/sign-in/social'],
    ['GET', SIGN_IN_PATH],
    ['POST', `${SIGN_OUT_PATH}/`],
    ['POST', '/api/auth/Sign-Out'],
    ['POST', '/api/auth/sign-in%2Femail'],
    ['GET', '/api/auth'],
  ])('%s %s with the right Origin returns 404 not_found (AC-012)', async (method, path) => {
    // Given
    const h = createAuthHarness();

    // When
    const response = await h.send(path, { method, headers: { Origin: TEST_ORIGIN } });

    // Then
    expect(response.status).toBe(404);
    expect(ApiError.parse(await response.json()).error.code).toBe('not_found');
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it.each([SIGN_UP_PATH, SIGN_IN_PATH, SIGN_OUT_PATH, RESEND_PATH, VERIFY_PATH, '/api/auth/ok'])(
    'POST %s without Origin returns 403 origin_rejected (AC-012)',
    async (path) => {
      // Given
      const h = createAuthHarness();

      // When
      const response = await h.post(path, {}, { origin: null });

      // Then
      expect(response.status).toBe(403);
      expect(ApiError.parse(await response.json()).error.code).toBe('origin_rejected');
    },
  );
});

describe('body validation before the library (AC-013)', () => {
  it.each([
    ['text/plain', 'text/plain'],
    ['a form body', 'application/x-www-form-urlencoded'],
  ])(
    'POST sign-up with Content-Type %s returns 400 validation_failed and creates nothing (AC-013)',
    async (_name, contentType) => {
      // Given
      const h = createAuthHarness();
      const body = JSON.stringify({
        email: TEST_EMAIL,
        password: TEST_PASSWORD,
        name: 'Ada',
        callbackURL: '/verify-email',
      });

      // When
      const response = await h.post(SIGN_UP_PATH, body, { contentType });

      // Then
      expect(response.status).toBe(400);
      expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
      expect(h.queryAll('SELECT * FROM users')).toEqual([]);
      expect(h.sent).toEqual([]);
    },
  );

  it('POST sign-up with a body over 100 KB returns 413 payload_too_large (AC-013)', async () => {
    // Given
    const h = createAuthHarness();

    // When
    const response = await h.post(SIGN_UP_PATH, `{"x":"${'a'.repeat(102_500)}"}`);

    // Then
    expect(response.status).toBe(413);
    expect(ApiError.parse(await response.json()).error.code).toBe('payload_too_large');
  });
});

describe('requireUser on a registered route (AC-011)', () => {
  function protectedHarness() {
    const seen: unknown[] = [];
    const h = createAuthHarness({
      routes: (app, auth) =>
        app.get('/api/test-protected', requireUser(auth), (c) => {
          seen.push({ user: c.get('user'), session: c.get('session') });
          return c.json({ ok: true });
        }),
    });
    return { h, seen };
  }

  it('GET a protected route without a session returns 401 unauthenticated and does not run the handler (AC-011)', async () => {
    // Given
    const { h, seen } = protectedHarness();

    // When
    const response = await h.get('/api/test-protected');

    // Then
    expect(response.status).toBe(401);
    expect(ApiError.parse(await response.json()).error.code).toBe('unauthenticated');
    expect(seen).toEqual([]);
  });

  it('GET a protected route with a session gives the handler the user and session (AC-011)', async () => {
    // Given
    const { h, seen } = protectedHarness();
    const cookie = sessionCookiePair(await h.createVerifiedUser());

    // When
    const response = await h.get('/api/test-protected', cookie);

    // Then
    expect(response.status).toBe(200);
    expect(seen).toEqual([
      {
        user: expect.objectContaining({ email: TEST_EMAIL, displayName: 'Ada' }) as unknown,
        session: expect.objectContaining({ expiresAt: expect.any(Date) }) as unknown,
      },
    ]);
  });
});

const logLines = (h: AuthHarness, msg: string): Record<string, unknown>[] =>
  h.lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line['msg'] === msg);

describe('mail failures do not change responses (AC-018)', () => {
  it.each(['reject', 'throw'] as const)(
    'sign-up, resend and unverified sign-in keep their answers when the transport %ss (AC-018)',
    async (mode) => {
      // Given
      const h = createAuthHarness({ mail: failingMail(mode) });

      // When
      const signUp = await h.signUp();
      const resend = await h.post(RESEND_PATH, { email: TEST_EMAIL, callbackURL: '/verify-email' });
      const signIn = await h.signIn(TEST_EMAIL, TEST_PASSWORD);

      // Then
      expect(signUp.status).toBe(200);
      expect(await signUp.text()).toBe('{}');
      expect(resend.status).toBe(200);
      expect(await resend.text()).toBe('{}');
      expect(signIn.status).toBe(403);
      expect(ApiError.parse(await signIn.json()).error.code).toBe('email_not_verified');
    },
  );

  it.each(['reject', 'throw'] as const)(
    'logs exactly one mail_send_failed warn with only kind and userId per failed send when the transport %ss (AC-018)',
    async (mode) => {
      // Given
      const h = createAuthHarness({ mail: failingMail(mode) });

      // When
      await h.signUp();
      await h.post(RESEND_PATH, { email: TEST_EMAIL, callbackURL: '/verify-email' });
      await h.signIn(TEST_EMAIL, TEST_PASSWORD);

      // Then
      await vi.waitFor(() => expect(logLines(h, 'mail_send_failed')).toHaveLength(3));
      const [user] = h.queryAll<{ id: string }>('SELECT id FROM users');
      for (const failure of logLines(h, 'mail_send_failed')) {
        expect(failure).toEqual({
          time: expect.any(String) as unknown,
          level: 'warn',
          msg: 'mail_send_failed',
          kind: 'verify-email',
          userId: user?.id,
        });
      }
      expect(h.lines.join('').toLowerCase()).not.toContain(TEST_EMAIL);
    },
  );
});

describe('the shared outbox (AC-018)', () => {
  it('a sign-up through the harness app is returned by GET /api/dev/outbox (AC-018)', async () => {
    // Given
    const h = createAuthHarness();
    await h.signUp();

    // When
    const response = await h.get(`/api/dev/outbox?to=${encodeURIComponent(TEST_EMAIL)}`);

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('verify-email');
  });
});

describe('no secrets or personal data in logs (AC-019)', () => {
  const secretsOf = (h: AuthHarness, extra: string[]): string[] =>
    [
      TEST_EMAIL,
      UNKNOWN_EMAIL,
      TEST_PASSWORD,
      OTHER_PASSWORD,
      WRONG_PASSWORD,
      TEST_AUTH_SECRET,
      ...extra,
      ...h.sessions().map((session) => session.token),
    ].filter(Boolean);

  function expectNoSecrets(h: AuthHarness, extra: string[]): void {
    const logs = h.lines.join('\n').toLowerCase();
    for (const secret of secretsOf(h, extra)) expect(logs).not.toContain(secret.toLowerCase());
  }

  it('a full flow logs no email, password, verification token, session cookie value or secret (AC-019)', async () => {
    // Given
    const h = createAuthHarness();
    await h.signUp();
    await h.signUp({ password: OTHER_PASSWORD });
    await h.post(RESEND_PATH, { email: TEST_EMAIL, callbackURL: '/verify-email' });
    await h.signIn(TEST_EMAIL, TEST_PASSWORD);
    await h.signUp({ email: 'not-an-email-Wq81', password: 'short-Xy77' });
    await h.post(SIGN_IN_PATH, '{"email":');
    const { token, path } = h.verifyLink(TEST_EMAIL);
    await h.get(`${VERIFY_PATH}?token=${tamperLastSegment(token)}&callbackURL=%2Fverify-email`);
    const verified = await h.get(path);
    await h.get(path);
    await h.signIn(TEST_EMAIL, WRONG_PASSWORD);
    await h.signIn(UNKNOWN_EMAIL, TEST_PASSWORD);
    const signedIn = await h.signIn(TEST_EMAIL, TEST_PASSWORD);
    await h.get(ME_PATH, sessionCookiePair(signedIn));
    await h.post(SIGN_OUT_PATH, {}, { headers: { Cookie: sessionCookiePair(signedIn) ?? '' } });
    await h.get(ME_PATH);

    // When
    await vi.waitFor(() => expect(logLines(h, 'mail_captured')).toHaveLength(h.sent.length));
    const cookieValues = [verified, signedIn].map(
      (response) => sessionCookiePair(response)?.split('=')[1] ?? '',
    );

    // Then
    expect(h.sent.length).toBeGreaterThanOrEqual(4);
    expect(logLines(h, 'request').length).toBeGreaterThan(0);
    expectNoSecrets(h, [
      token,
      'not-an-email-Wq81',
      'short-Xy77',
      ...cookieValues,
      ...cookieValues.map(decodeURIComponent),
    ]);
  });

  it('a flow whose mail transport fails logs no email or user data either (AC-019)', async () => {
    // Given
    const h = createAuthHarness({ mail: failingMail('reject') });
    await h.signUp();
    await h.signUp();

    // When
    await vi.waitFor(() => expect(logLines(h, 'mail_send_failed')).toHaveLength(2));

    // Then
    expectNoSecrets(h, []);
  });
});
