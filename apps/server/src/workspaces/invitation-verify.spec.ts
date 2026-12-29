import { randomBytes } from 'node:crypto';
import {
  inviteVerifyCallback,
  invitationPreviewResponse,
  workspaceResponse,
} from '@synapse/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RESEND_PATH,
  SIGN_UP_PATH,
  TEST_AUTH_SECRET,
  TEST_ORIGIN,
  TEST_PASSWORD,
  UNKNOWN_EMAIL,
  VERIFY_PATH,
  createAuthHarness,
  forgeVerificationToken,
  onlyCookie,
  sessionCookiePair,
  settleMails,
  tamperLastSegment,
  trackHarnesses,
  waitForMails,
  type AuthHarness,
} from '../test-support.js';

const RUN = randomBytes(4).toString('hex');
const INVITEE = `ada-${RUN}@example.com`;
const OWNER = `olive-${RUN}@example.com`;
// The invitee address is a legitimate part of the invitation preview body, so only the logs are
// searched for it (see the log assertions below).
const trackLeaks = trackHarnesses([TEST_PASSWORD, OWNER]);

const harnesses: AuthHarness[] = [];
const track = <Tracked extends AuthHarness>(h: Tracked): Tracked => {
  harnesses.push(h);
  return trackLeaks(h);
};

// AC-17: no log line of any test holds the invitee address, the run marker, the callback token or an address.
afterEach(() => {
  const texts = harnesses.map((h) => h.lines.join('\n'));
  harnesses.length = 0;
  for (const text of texts) {
    expect(text).not.toContain(INVITEE);
    expect(text).not.toContain(RUN);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\./);
  }
});

/** The token inside a callback is not looked up, so any 43 base64url characters will do. */
const TOKEN = randomBytes(32).toString('base64url');
const INVITE_CALLBACK = inviteVerifyCallback(TOKEN);
const NEXT = `%2Finvite%2F${TOKEN}`;
const unix = (): number => Math.floor(Date.now() / 1000);

const linkOf = (token: string, ...callbacks: string[]): string => {
  const parts = token === '' ? [] : [`token=${encodeURIComponent(token)}`];
  for (const callback of callbacks) parts.push(`callbackURL=${encodeURIComponent(callback)}`);
  return `${VERIFY_PATH}?${parts.join('&')}`;
};

const signUpBody = (callbackURL: string, email = INVITEE) => ({
  email,
  password: TEST_PASSWORD,
  name: `Ada-${RUN}`,
  callbackURL,
});

const emailVerified = (h: AuthHarness, email = INVITEE): number | undefined =>
  h.queryAll<{ email_verified: number }>(
    'SELECT email_verified FROM users WHERE email = ?',
    email,
  )[0]?.email_verified;

const userCount = (h: AuthHarness, email = INVITEE): number | undefined =>
  h.queryAll<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE email = ?', email)[0]?.n;

/** The callbackURL values of the newest verification mail link of an address. */
function mailedCallbacks(h: AuthHarness, email = INVITEE): string[] {
  const link = h.mailsOf(email, 'verify-email').at(-1)?.links[0] ?? '';
  return new URL(link).searchParams.getAll('callbackURL');
}

describe('AC-18 the verification callback accepts the invite callback', () => {
  it('AC-18 POST /api/auth/sign-up/email with an invite callback creates an unverified account and mails once', async () => {
    // Given
    const h = track(createAuthHarness());

    // When
    const response = await h.post(SIGN_UP_PATH, signUpBody(INVITE_CALLBACK));

    // Then
    expect(response.status).toBe(200);
    expect(emailVerified(h)).toBe(0);
    expect(await waitForMails(h, INVITEE, 'verify-email', 1)).toHaveLength(1);
  });

  it('AC-18 POST /api/auth/send-verification-email with an invite callback answers like the plain callback and mails again', async () => {
    // Given
    const h = track(createAuthHarness());
    expect((await h.post(SIGN_UP_PATH, signUpBody('/verify-email'))).status).toBe(200);
    await waitForMails(h, INVITEE, 'verify-email', 1);

    // When
    const response = await h.post(RESEND_PATH, { email: INVITEE, callbackURL: INVITE_CALLBACK });

    // Then
    expect(response.status).toBe(200);
    expect(await waitForMails(h, INVITEE, 'verify-email', 2)).toHaveLength(2);
  });

  const REFUSED: [string, string][] = [
    ['a token of 44 characters', `/verify-email?next=%2Finvite%2F${'a'.repeat(44)}`],
    ['a token with a plus sign', `/verify-email?next=%2Finvite%2F${'a'.repeat(42)}+`],
    ['a lowercase %2f', `/verify-email?next=%2finvite%2f${TOKEN}`],
    ['double encoding', `/verify-email?next=%252Finvite%252F${TOKEN}`],
    ['an extra parameter', `${INVITE_CALLBACK}&x=1`],
    ['another next target', '/verify-email?next=%2Faccount'],
    ['an absolute URL', `${TEST_ORIGIN}${INVITE_CALLBACK}`],
  ];

  it.each(REFUSED)(
    'AC-18 POST /api/auth/sign-up/email with %s answers 400 validation_failed, creates no account and sends no mail',
    async (_name, callback) => {
      // Given
      const h = track(createAuthHarness());

      // When
      const response = await h.post(SIGN_UP_PATH, signUpBody(callback));

      // Then
      expect(response.status).toBe(400);
      const body = (await response.json()) as {
        error: { code: string; details?: { path: string }[] };
      };
      expect(body.error.code).toBe('validation_failed');
      expect(body.error.details?.map((detail) => detail.path)).toEqual(['callbackURL']);
      expect(userCount(h)).toBe(0);
      await settleMails();
      expect(h.sent).toEqual([]);
    },
  );

  it.each(REFUSED)(
    'AC-18 POST /api/auth/send-verification-email with %s answers 400 validation_failed and sends no mail',
    async (_name, callback) => {
      // Given
      const h = track(createAuthHarness());
      expect((await h.post(SIGN_UP_PATH, signUpBody('/verify-email'))).status).toBe(200);
      await waitForMails(h, INVITEE, 'verify-email', 1);

      // When
      const response = await h.post(RESEND_PATH, { email: INVITEE, callbackURL: callback });

      // Then
      expect(response.status).toBe(400);
      const body = (await response.json()) as {
        error: { code: string; details?: { path: string }[] };
      };
      expect(body.error.code).toBe('validation_failed');
      expect(body.error.details?.map((detail) => detail.path)).toEqual(['callbackURL']);
      await settleMails();
      expect(h.mailsOf(INVITEE, 'verify-email')).toHaveLength(1);
    },
  );
});

describe('AC-19 the verification mail carries the invite callback', () => {
  it('AC-19 a sign-up with an invite callback mails one link with exactly one callbackURL equal to it', async () => {
    // Given
    const h = track(createAuthHarness());

    // When
    expect((await h.post(SIGN_UP_PATH, signUpBody(INVITE_CALLBACK))).status).toBe(200);
    const [mail] = await waitForMails(h, INVITEE, 'verify-email', 1);

    // Then
    expect(mail?.links).toHaveLength(1);
    const link = mail?.links[0] ?? '';
    expect(link.startsWith(`${TEST_ORIGIN}/api/auth/verify-email?token=`)).toBe(true);
    expect(link.endsWith(`&callbackURL=${encodeURIComponent(INVITE_CALLBACK)}`)).toBe(true);
    expect(mailedCallbacks(h)).toEqual([INVITE_CALLBACK]);
  });

  it('AC-19 a resend with an invite callback mails a link with that callback', async () => {
    // Given
    const h = track(createAuthHarness());
    expect((await h.post(SIGN_UP_PATH, signUpBody('/verify-email'))).status).toBe(200);
    await waitForMails(h, INVITEE, 'verify-email', 1);

    // When
    expect(
      (await h.post(RESEND_PATH, { email: INVITEE, callbackURL: INVITE_CALLBACK })).status,
    ).toBe(200);
    await waitForMails(h, INVITEE, 'verify-email', 2);

    // Then
    expect(mailedCallbacks(h)).toEqual([INVITE_CALLBACK]);
  });

  it('AC-19 the plain callback keeps today link', async () => {
    // Given
    const h = track(createAuthHarness());

    // When
    expect((await h.post(SIGN_UP_PATH, signUpBody('/verify-email'))).status).toBe(200);
    const [mail] = await waitForMails(h, INVITEE, 'verify-email', 1);

    // Then
    expect(mail?.links[0]?.endsWith('&callbackURL=%2Fverify-email')).toBe(true);
    expect(mailedCallbacks(h)).toEqual(['/verify-email']);
  });

  it('AC-19 the mail of a sign-in by an unverified invitee returns to the plain callback (known limitation)', async () => {
    // Given
    const h = track(createAuthHarness());
    expect((await h.post(SIGN_UP_PATH, signUpBody(INVITE_CALLBACK))).status).toBe(200);
    await waitForMails(h, INVITEE, 'verify-email', 1);

    // When
    const response = await h.signIn(INVITEE, TEST_PASSWORD);
    await waitForMails(h, INVITEE, 'verify-email', 2);

    // Then
    expect(response.status).toBe(403);
    expect(mailedCallbacks(h)).toEqual(['/verify-email']);
  });
});

describe('AC-20 following the link returns to the invitation', () => {
  async function signedUp(callback = INVITE_CALLBACK) {
    const h = track(createAuthHarness());
    expect((await h.post(SIGN_UP_PATH, signUpBody(callback))).status).toBe(200);
    await waitForMails(h, INVITEE, 'verify-email', 1);
    return h;
  }

  it('AC-20 a valid link leads to the password page with next kept, and confirming signs the invitee in', async () => {
    // Given
    const h = await signedUp();
    const link = h.verifyLink(INVITEE);

    // When
    const opened = await h.get(link.path);
    const verifiedOnOpen = emailVerified(h);
    const confirmed = await h.confirmEmail(INVITEE);

    // Then
    expect(opened.status).toBe(302);
    expect(opened.headers.get('Location')).toBe(
      `/verify-email?token=${encodeURIComponent(link.token)}&next=${NEXT}`,
    );
    expect(opened.headers.getSetCookie()).toEqual([]);
    expect(verifiedOnOpen).toBe(0);
    expect(confirmed.status).toBe(200);
    expect(emailVerified(h)).toBe(1);
    const cookie = onlyCookie(confirmed);
    expect(cookie.name).toBe('synapse.session_token');
    expect(cookie.attributes.get('path')).toBe('/');
  });

  it('AC-20 the invitee lands on the invitation page of the token and can then see and accept the invitation', async () => {
    // Given
    const h = track(createAuthHarness());
    const owner =
      sessionCookiePair(await h.createVerifiedUser(OWNER, TEST_PASSWORD, `Olive-${RUN}`)) ?? '';
    const created = await h.post(
      '/api/workspaces',
      { name: `Team-${RUN}` },
      { headers: { Cookie: owner } },
    );
    expect(created.status).toBe(201);
    const workspaceId = workspaceResponse.parse(await created.json()).workspace.id;
    const invited = await h.post(
      `/api/workspaces/${workspaceId}/invitations`,
      { email: INVITEE, role: 'viewer' },
      { headers: { Cookie: owner } },
    );
    expect(invited.status).toBe(201);
    const [invitation] = await waitForMails(h, INVITEE, 'workspace-invitation', 1);
    const token = (invitation?.links[0] ?? '').slice(`${TEST_ORIGIN}/invite/`.length);
    expect(token).toHaveLength(43);
    expect((await h.post(SIGN_UP_PATH, signUpBody(inviteVerifyCallback(token)))).status).toBe(200);
    await waitForMails(h, INVITEE, 'verify-email', 1);

    // When
    const opened = await h.get(h.verifyLink(INVITEE).path);
    const verified = await h.confirmEmail(INVITEE);

    // Then
    expect(verified.status).toBe(200);
    const location = opened.headers.get('Location') ?? '';
    expect(new URL(location, TEST_ORIGIN).searchParams.get('next')).toBe(`/invite/${token}`);
    const session = sessionCookiePair(verified) ?? '';
    const preview = await h.get(`/api/invitations/${token}`, session);
    expect(preview.status).toBe(200);
    expect(invitationPreviewResponse.parse(await preview.json()).email).toBe(INVITEE);
    const accepted = await h.post(
      '/api/invitations/accept',
      { token },
      { headers: { Cookie: session } },
    );
    expect(accepted.status).toBe(200);
    const text = h.lines.join('\n');
    expect(text).not.toContain(token);
    expect(text).not.toContain(INVITEE);
  });

  const unixNow = (): { issuedAt: number; expiresAt: number } => ({
    issuedAt: unix(),
    expiresAt: unix() + 3600,
  });

  it.each([
    [
      'TOKEN_EXPIRED',
      () =>
        forgeVerificationToken({
          secret: TEST_AUTH_SECRET,
          email: INVITEE,
          issuedAt: unix() - 86_401 - 60,
          expiresAt: unix() - 60,
        }),
    ],
    ['INVALID_TOKEN', (h: AuthHarness) => tamperLastSegment(h.verifyLink(INVITEE).token)],
  ] as const)(
    'AC-20 a link the library refuses with %s answers 302 to the error location with next kept',
    async (code, tokenOf) => {
      // Given
      const h = await signedUp();

      // When
      const response = await h.get(linkOf(tokenOf(h), INVITE_CALLBACK));

      // Then
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe(`/verify-email?error=${code}&next=${NEXT}`);
      expect(response.headers.getSetCookie()).toEqual([]);
    },
  );

  it('AC-20 a link for an account that does not exist is refused when the password is sent', async () => {
    // Given
    const h = await signedUp();
    const token = forgeVerificationToken({
      secret: TEST_AUTH_SECRET,
      email: UNKNOWN_EMAIL,
      ...unixNow(),
    });

    // When
    const response = await h.post(VERIFY_PATH, { token, password: TEST_PASSWORD });

    // Then
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('AC-20 a change-email token with the invite callback answers 302 to INVALID_TOKEN with next and the library is not called', async () => {
    // Given
    const h = await signedUp();
    const head = Buffer.from('{"alg":"HS256"}').toString('base64url');
    const claims = Buffer.from('{"requestType":"change-email-confirmation"}').toString('base64url');
    const calls = h.libraryCalls;

    // When
    const response = await h.get(linkOf(`${head}.${claims}.AAAA`, INVITE_CALLBACK));

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`/verify-email?error=INVALID_TOKEN&next=${NEXT}`);
    expect(h.libraryCalls).toBe(calls);
  });

  it.each([
    ['no token', `${VERIFY_PATH}?callbackURL=${encodeURIComponent(INVITE_CALLBACK)}`],
    [
      'two tokens',
      `${VERIFY_PATH}?token=a&token=b&callbackURL=${encodeURIComponent(INVITE_CALLBACK)}`,
    ],
    [
      'a token over 2048 characters',
      `${VERIFY_PATH}?token=${'a'.repeat(2049)}&callbackURL=${encodeURIComponent(INVITE_CALLBACK)}`,
    ],
  ])(
    'AC-20 %s with the invite callback answers 302 to INVALID_TOKEN with next and the library is not called',
    async (_name, path) => {
      // Given
      const h = await signedUp();
      const calls = h.libraryCalls;

      // When
      const response = await h.get(path);

      // Then
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe(
        `/verify-email?error=INVALID_TOKEN&next=${NEXT}`,
      );
      expect(h.libraryCalls).toBe(calls);
    },
  );

  it.each([
    [
      'a callback of 44 characters',
      (token: string) => linkOf(token, `/verify-email?next=%2Finvite%2F${'a'.repeat(44)}`),
    ],
    [
      'a double encoded callback',
      (token: string) => linkOf(token, `/verify-email?next=%252Finvite%252F${TOKEN}`),
    ],
    [
      'a callback with an extra parameter',
      (token: string) => linkOf(token, `${INVITE_CALLBACK}&x=1`),
    ],
    [
      'two callbackURL parameters',
      (token: string) => linkOf(token, INVITE_CALLBACK, INVITE_CALLBACK),
    ],
  ])(
    'AC-20 %s answers 302 to INVALID_TOKEN without next and the library is not called',
    async (_name, pathOf) => {
      // Given
      const h = await signedUp();
      const calls = h.libraryCalls;

      // When
      const response = await h.get(pathOf(h.verifyLink(INVITEE).token));

      // Then
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe('/verify-email?error=INVALID_TOKEN');
      expect(h.libraryCalls).toBe(calls);
      expect(emailVerified(h)).toBe(0);
    },
  );

  it('AC-20 the logs of the whole flow hold no token and no query string', async () => {
    // Given
    const h = await signedUp();
    const link = h.verifyLink(INVITEE);

    // When
    const followed = await h.get(link.path);

    // Then
    expect(followed.status).toBe(302);
    const text = h.lines.join('\n');
    expect(text).not.toContain(link.token);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('callbackURL');
  });
});
