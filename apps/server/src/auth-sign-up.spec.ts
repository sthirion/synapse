import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import {
  OTHER_PASSWORD,
  RESEND_PATH,
  SIGN_UP_PATH,
  TEST_EMAIL,
  TEST_ORIGIN,
  TEST_PASSWORD,
  createAuthHarness,
  headersWithoutVolatile,
  type AuthHarness,
} from './test-support.js';

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  email_verified: number;
}

interface IdentityRow {
  provider_id: string;
  account_id: string;
  password: string;
}

const users = (h: AuthHarness) => h.queryAll<UserRow>('SELECT * FROM users');
const identities = (h: AuthHarness) => h.queryAll<IdentityRow>('SELECT * FROM auth_identities');

describe('sign-up with a new email (AC-001)', () => {
  it('POST /api/auth/sign-up/email with a valid body returns 200 {} and no cookie (AC-001)', async () => {
    // Given
    const h = createAuthHarness();

    // When
    const response = await h.signUp({ email: ' Ada@Example.COM ', name: ' Ada ' });

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('POST /api/auth/sign-up/email stores a normalized, unverified user with the trimmed display name (AC-001, AC-020)', async () => {
    // Given
    const h = createAuthHarness();

    // When
    await h.signUp({ email: ' Ada@Example.COM ', name: ' Ada ' });

    // Then
    expect(users(h)).toEqual([
      expect.objectContaining({ email: 'ada@example.com', display_name: 'Ada', email_verified: 0 }),
    ]);
  });

  it('POST /api/auth/sign-up/email stores one credential identity with a scrypt hash that is not the password (AC-001)', async () => {
    // Given
    const h = createAuthHarness();
    const password = `ﬁne-${TEST_PASSWORD}`;

    // When
    await h.signUp({ password });

    // Then
    const [user] = users(h);
    expect(identities(h)).toEqual([
      expect.objectContaining({ provider_id: 'credential', account_id: user?.id }),
    ]);
    const hash = identities(h)[0]?.password ?? '';
    expect(hash).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
    expect(hash).not.toContain(password);
    expect(hash).not.toContain(password.normalize('NFKC'));
    expect(hash).not.toBe(password);
  });

  it('POST /api/auth/sign-up/email sends one verify-email message with the single fixed-shape link (AC-001)', async () => {
    // Given
    const h = createAuthHarness();

    // When
    await h.signUp();

    // Then
    const messages = h.mailsOf(TEST_EMAIL);
    expect(messages.map((message) => message.kind)).toEqual(['verify-email']);
    const [link] = messages[0]?.links ?? [];
    expect(messages[0]?.links).toHaveLength(1);
    expect(link).toMatch(
      new RegExp(
        `^${TEST_ORIGIN}/api/auth/verify-email\\?token=[\\w-]+\\.[\\w-]+\\.[\\w-]+&callbackURL=%2Fverify-email$`,
      ),
    );
  });

  const email254 = `${'x'.repeat(242)}@example.com`;
  it.each([
    ['a password of 15 code points', { password: 'p'.repeat(15) }, TEST_EMAIL],
    ['a password of 128 code points', { password: 'p'.repeat(128) }, TEST_EMAIL],
    ['a name of 50 code points after trimming', { name: ` ${'N'.repeat(50)} ` }, TEST_EMAIL],
    ['an email of 254 characters', { email: email254 }, email254],
  ])('POST /api/auth/sign-up/email accepts %s (AC-001)', async (_name, overrides, email) => {
    // Given
    const h = createAuthHarness();

    // When
    const response = await h.signUp(overrides);

    // Then
    expect(response.status).toBe(200);
    expect(users(h)).toHaveLength(1);
    expect(h.mailsOf(email, 'verify-email')).toHaveLength(1);
  });

  const cases: [string, Record<string, unknown>, string][] = [
    ['an invalid email', { email: 'not-an-email-Wq81' }, 'email'],
    ['an email of 255 characters', { email: `${'x'.repeat(243)}@example.com` }, 'email'],
    ['an empty name', { name: '' }, 'name'],
    ['a whitespace-only name', { name: '   ' }, 'name'],
    ['a name of 51 code points', { name: 'N'.repeat(51) }, 'name'],
    ['a name with a control character', { name: 'Ada\u0007Lovelace' }, 'name'],
    ['a missing callbackURL', { callbackURL: undefined }, 'callbackURL'],
    ['a callbackURL that is not /verify-email', { callbackURL: '/elsewhere' }, 'callbackURL'],
    ['an unknown key image', { image: 'https://example.com/a.png' }, ''],
    ['an unknown key rememberMe', { rememberMe: false }, ''],
  ];

  it.each(cases)(
    'POST /api/auth/sign-up/email with %s returns 400 validation_failed and creates nothing (AC-001)',
    async (_name, overrides, path) => {
      // Given
      const h = createAuthHarness();

      // When
      const response = await h.signUp(overrides);

      // Then
      expect(response.status).toBe(400);
      const body = ApiError.parse(await response.json());
      expect(body.error.code).toBe('validation_failed');
      expect(body.error.details?.map((detail) => detail.path)).toEqual([path]);
      expect(users(h)).toEqual([]);
      expect(identities(h)).toEqual([]);
      expect(h.sent).toEqual([]);
    },
  );

  it.each([
    ['a password of 14 code points', 'p'.repeat(14), 'too_short'],
    ['a password of 129 code points', 'p'.repeat(129), 'too_long'],
  ])(
    'POST /api/auth/sign-up/email with %s returns 400 password_rejected and creates nothing (story 11 AC-001)',
    async (_name, password, reason) => {
      // Given
      const h = createAuthHarness();

      // When
      const response = await h.signUp({ password });

      // Then
      expect(response.status).toBe(400);
      const body = ApiError.parse(await response.json());
      expect(body.error.code).toBe('password_rejected');
      expect(body.error.details).toEqual([{ path: 'password', message: reason }]);
      expect(users(h)).toEqual([]);
      expect(identities(h)).toEqual([]);
      expect(h.sent).toEqual([]);
    },
  );

  it.each([
    ['a body that is not JSON', '{"email":'],
    ['no body', undefined],
  ])(
    'POST /api/auth/sign-up/email with %s returns 400 validation_failed and sends no mail (AC-001)',
    async (_name, body) => {
      // Given
      const h = createAuthHarness();

      // When
      const response = await h.post(SIGN_UP_PATH, body);

      // Then
      expect(response.status).toBe(400);
      expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
      expect(users(h)).toEqual([]);
      expect(h.sent).toEqual([]);
    },
  );

  it('POST /api/auth/sign-up/email never echoes the submitted values in the details (AC-001)', async () => {
    // Given
    const h = createAuthHarness();

    // When
    const response = await h.signUp({
      email: 'not-an-email-Wq81',
      name: '',
      password: 'short-Xy77',
      extra: 'LEAKED-Vb23',
    });

    // Then
    const text = await response.text();
    expect(response.status).toBe(400);
    for (const value of ['not-an-email-Wq81', 'short-Xy77', 'LEAKED-Vb23']) {
      expect(text).not.toContain(value);
    }
  });
});

describe('sign-up with a known email (AC-002)', () => {
  it('POST /api/auth/sign-up/email for a known email answers like a new one: same status, body and headers (AC-002)', async () => {
    // Given
    const h = createAuthHarness();
    const first = await h.signUp();

    // When
    const second = await h.signUp({
      email: ' ADA@example.com ',
      password: OTHER_PASSWORD,
      name: 'Other',
    });

    // Then
    expect(second.status).toBe(first.status);
    expect(await second.text()).toBe(await first.text());
    expect(headersWithoutVolatile(second)).toEqual(headersWithoutVolatile(first));
    expect(second.headers.getSetCookie()).toEqual([]);
  });

  it.each([
    ['unverified', false],
    ['verified', true],
  ])(
    'POST /api/auth/sign-up/email for a %s account changes nothing and sends one already-registered message (AC-002)',
    async (_name, verify) => {
      // Given
      const h = createAuthHarness();
      if (verify) await h.createVerifiedUser();
      else await h.signUp();
      const usersBefore = users(h);
      const identitiesBefore = identities(h);
      const sessionsBefore = h.sessions().length;

      // When
      await h.signUp({
        email: 'ADA@example.com ',
        password: OTHER_PASSWORD,
        name: 'Other',
      });

      // Then
      expect(users(h)).toEqual(usersBefore);
      expect(identities(h)).toEqual(identitiesBefore);
      expect(h.sessions()).toHaveLength(sessionsBefore);
      const notices = h.mailsOf(TEST_EMAIL, 'already-registered');
      expect(notices).toHaveLength(1);
      expect(notices[0]?.links).toEqual([
        `${TEST_ORIGIN}/signin`,
        `${TEST_ORIGIN}/forgot-password`,
      ]);
      expect(h.mailsOf(TEST_EMAIL, 'verify-email')).toHaveLength(1);
    },
  );

  it('POST /api/auth/sign-up/email for a known email writes no line with the address (AC-002)', async () => {
    // Given
    const h = createAuthHarness();
    await h.signUp();
    h.lines.length = 0;

    // When
    await h.signUp({ email: 'ADA@example.com ' });

    // Then
    expect(h.lines.length).toBeGreaterThan(0);
    expect(h.lines.join('').toLowerCase()).not.toContain(TEST_EMAIL);
  });
});

describe('NFKC passwords and token storage (AC-016, AC-017)', () => {
  it('sign-up with a ﬁ ligature password then sign-in with fi returns 200 (AC-016)', async () => {
    // Given
    const h = createAuthHarness();
    const ligature = 'ﬁre-and-ice-Zk93-xx';
    await h.createVerifiedUser(TEST_EMAIL, ligature);

    // When
    const response = await h.signIn(TEST_EMAIL, ligature.replace('ﬁ', 'fi'));

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toHaveLength(1);
  });

  it.each([
    ['8 x U+FB00 (8 UTF-16 units, 16 code points after NFKC)', 'ﬀ'.repeat(8), 'f'.repeat(16)],
    [
      '384 conjoining jamo (128 syllables after NFKC)',
      '\u1100\u1161\u11A8'.repeat(128),
      '각'.repeat(128),
    ],
  ])(
    'sign-up with %s succeeds and signs in with the composed form (AC-016)',
    async (_name, password, composed) => {
      // Given
      const h = createAuthHarness();
      const verified = await h.createVerifiedUser(TEST_EMAIL, password);
      expect(verified.status).toBe(302);

      // When
      const response = await h.signIn(TEST_EMAIL, composed);

      // Then
      expect(response.status).toBe(200);
    },
  );

  it('no verification JWT or session token appears in auth_verifications, auth_sessions columns or any response body (AC-017)', async () => {
    // Given
    const h = createAuthHarness();
    await h.signUp();
    await h.signIn(TEST_EMAIL, TEST_PASSWORD);
    await h.post(RESEND_PATH, {
      email: TEST_EMAIL,
      callbackURL: '/verify-email',
    });
    const tokens = h.mailsOf(TEST_EMAIL, 'verify-email').map((message) => {
      const url = new URL(message.links[0] ?? '');
      return url.searchParams.get('token') ?? '';
    });
    const verified = await h.get(h.verifyLink(TEST_EMAIL).path);
    await h.signIn(TEST_EMAIL, TEST_PASSWORD);

    // When
    const values = [
      ...h.queryAll<Record<string, unknown>>('SELECT * FROM auth_verifications'),
      ...h.queryAll<Record<string, unknown>>('SELECT * FROM auth_sessions'),
    ].flatMap((row) => Object.values(row).map(String));
    const sessionTokens = h.sessions().map((session) => session.token);

    // Then
    expect(verified.status).toBe(302);
    expect(tokens.length).toBeGreaterThanOrEqual(2);
    for (const token of tokens) {
      expect(token.split('.')).toHaveLength(3);
      expect(values).not.toContain(token);
    }
    expect(sessionTokens.length).toBeGreaterThanOrEqual(2);
    for (const token of sessionTokens) {
      for (const body of h.bodies) expect(body).not.toContain(token);
    }
    for (const token of tokens) {
      for (const body of h.bodies) expect(body).not.toContain(token);
    }
  });
});
