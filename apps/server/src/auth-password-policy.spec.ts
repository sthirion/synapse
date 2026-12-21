import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, passwordRejectedError } from '@synapse/shared';
import type { AuthGateway } from './auth/auth.js';
import {
  SIGN_IN_PATH,
  TEST_EMAIL,
  TEST_NAME,
  TEST_ORIGIN,
  TEST_PASSWORD,
  UNKNOWN_EMAIL,
  createAuthHarness,
  headersWithoutVolatile,
  sessionCookiePair,
  type AuthHarness,
  type AuthHarnessOptions,
} from './test-support.js';

// An entry of the bundled common list (15+ code points, lower case).
const COMMON_ENTRY = 'passwordpassword';
// Passes every local rule; used wherever a clean password is needed.
const CLEAN_PASSWORD = 'clean-staple-Zk93-battery';
const BREACHED_PASSWORD = 'ﬁne-breached-Zk93-staple';
const RANGE_URL = 'https://api.pwnedpasswords.com/range/';
const CHANGE_PASSWORD_PATH = '/api/auth/change-password';
const RESET_PASSWORD_PATH = '/api/auth/reset-password';

type Reason = 'too_short' | 'too_long' | 'common' | 'breached';

const sha1 = (password: string): string =>
  createHash('sha1').update(password.normalize('NFKC'), 'utf8').digest('hex').toUpperCase();
const prefixOf = (password: string): string => sha1(password).slice(0, 5);
const suffixOf = (password: string): string => sha1(password).slice(5);
const points = (value: string): number => [...value.normalize('NFKC')].length;

/** A stub range API: answers the given count for each listed password, plus padding and noise. */
function hibpStub(hits: Record<string, number>, suffixCase: 'upper' | 'lower' = 'upper') {
  return (url: string): Promise<Response> => {
    const prefix = url.slice(RANGE_URL.length);
    const lines = ['0'.repeat(35) + ':0', 'not a range line', `${'F'.repeat(34)}:3`];
    for (const [password, count] of Object.entries(hits)) {
      if (prefixOf(password) !== prefix) continue;
      const suffix = suffixCase === 'upper' ? suffixOf(password) : suffixOf(password).toLowerCase();
      lines.push(`${suffix}:${count}`);
    }
    return Promise.resolve(new Response(lines.join('\r\n'), { status: 200 }));
  };
}

const enabled = (hits: Record<string, number> = {}): AuthHarnessOptions => ({
  hibp: { enabled: true, fetch: hibpStub(hits) },
});

interface UserRow {
  id: string;
}
interface IdentityRow {
  password: string;
}
const userRows = (h: AuthHarness) => h.queryAll<UserRow>('SELECT id FROM users');
const identityRows = (h: AuthHarness) =>
  h.queryAll<IdentityRow>('SELECT password FROM auth_identities');

interface LogLine {
  level: string;
  msg: string;
  [key: string]: unknown;
}
const hibpWarnings = (h: AuthHarness): LogLine[] =>
  h.lines
    .map((line) => JSON.parse(line) as LogLine)
    .filter((entry) => entry.msg === 'hibp_unavailable');

/** The `name=value` session cookie of a response; fails the setup when there is none. */
function requireCookie(response: Response): string {
  const cookie = sessionCookiePair(response);
  if (!cookie) throw new Error('setup: the response set no session cookie');
  return cookie;
}

/** AC-002: no password form, hash or range prefix in any log line or the given response bodies. */
function expectNoPasswordData(h: AuthHarness, password: string, bodies: string[]): void {
  // The prefix is searched in upper case, so it must hold a letter A to F to be told apart from a lower-case id.
  expect(prefixOf(password)).toMatch(/^[0-9A-F]{5}$/);
  expect(prefixOf(password)).toMatch(/[A-F]/);
  const everything = [...h.lines, ...bodies].join('\n');
  const hash = sha1(password);
  const forbidden = [
    password,
    password.normalize('NFKC'),
    hash,
    hash.toLowerCase(),
    suffixOf(password),
    prefixOf(password),
  ];
  for (const value of forbidden) expect(everything).not.toContain(value);
}

/** AC-002 and AC-010: the one error shape and nothing created. */
async function expectRejected(
  h: AuthHarness,
  response: Response,
  reason: Reason,
  path: 'password' | 'newPassword' = 'password',
): Promise<void> {
  expect(response.status).toBe(400);
  const json: unknown = await response.json();
  const body = passwordRejectedError.parse(json);
  expect(ApiError.parse(json).error.code).toBe('password_rejected');
  expect(body.error.details).toHaveLength(1);
  expect(body.error.details[0]).toEqual({ path, message: reason });
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(userRows(h)).toEqual([]);
  expect(identityRows(h)).toEqual([]);
  expect(h.sent).toEqual([]);
}

describe('length in code points after NFKC (story 11 AC-001)', () => {
  it.each<[string, string, Reason]>([
    ['14 ASCII code points', 'p'.repeat(14), 'too_short'],
    ['14 emoji code points', '😀'.repeat(14), 'too_short'],
    ['13 letters and e + U+0301 that NFKC composes to 14', `${'p'.repeat(13)}e\u0301`, 'too_short'],
    ['4 x U+FB03 and 2 letters (14 after NFKC)', `${'ﬃ'.repeat(4)}xy`, 'too_short'],
    ['129 ASCII code points', 'p'.repeat(129), 'too_long'],
    ['129 emoji code points (258 UTF-16 units)', '😀'.repeat(129), 'too_long'],
    ['43 x U+FB03 (43 units, 129 after NFKC)', 'ﬃ'.repeat(43), 'too_long'],
  ])(
    'POST /api/auth/sign-up/email with %s returns 400 password_rejected %s (AC-001, AC-002)',
    async (_name, password, reason) => {
      // Given
      const h = createAuthHarness(enabled());

      // When
      const response = await h.signUp({ password });

      // Then
      await expectRejected(h, response, reason);
      expect(h.hibpCalls).toHaveLength(0);
    },
  );

  it.each([
    ['15 ASCII code points', 'q'.repeat(15)],
    ['128 ASCII code points', 'q'.repeat(128)],
    ['15 emoji code points (30 UTF-16 units)', '😀'.repeat(15)],
    ['128 emoji code points (256 UTF-16 units)', '😀'.repeat(128)],
    ['5 x U+FB03 (15 after NFKC)', 'ﬃ'.repeat(5)],
  ])('POST /api/auth/sign-up/email with %s returns 200 {} (AC-001)', async (_name, password) => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.signUp({ password });

    // Then
    expect(points(password)).toBeGreaterThanOrEqual(15);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(userRows(h)).toHaveLength(1);
  });

  it('POST /api/auth/sign-up/email with 14 code points and an unknown key returns 400 validation_failed (AC-001)', async () => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.signUp({ password: 'p'.repeat(14), image: 'x' });

    // Then
    expect(response.status).toBe(400);
    const body = ApiError.parse(await response.json());
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.details?.map((detail) => detail.path).sort()).toEqual(['', 'password']);
    expect(userRows(h)).toEqual([]);
    expect(h.hibpCalls).toHaveLength(0);
  });

  it('POST /api/auth/sign-up/email with 14 code points and an invalid email returns 400 validation_failed (AC-001)', async () => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.signUp({ password: 'p'.repeat(14), email: 'not-an-email' });

    // Then
    const body = ApiError.parse(await response.json());
    expect(response.status).toBe(400);
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.details?.map((detail) => detail.path).sort()).toEqual(['email', 'password']);
  });

  it('POST /api/auth/sign-up/email with a numeric password returns 400 validation_failed (AC-001)', async () => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.signUp({ password: 123456789012345 });

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
  });
});

describe('common list and context words (story 11 AC-003, AC-004)', () => {
  it.each([
    ['the list entry', COMMON_ENTRY],
    ['the entry in upper case', COMMON_ENTRY.toUpperCase()],
    ['the entry with spaces inserted', COMMON_ENTRY.replace(/(.{4})/g, '$1 ')],
    ['the entry followed by 2024!!', `${COMMON_ENTRY}2024!!`],
    ['the entry in upper case followed by 2024!!', `${COMMON_ENTRY.toUpperCase()}2024!!`],
    ['the word synapse with digits and symbols', 'synapse 2026 !!!!!!'],
    ['the word Synapse followed by spaces', 'Synapse          '],
  ])(
    'POST /api/auth/sign-up/email with %s returns 400 password_rejected common and makes no HIBP call (AC-003, AC-004)',
    async (_name, password) => {
      // Given
      const h = createAuthHarness(enabled({ [password]: 9 }));

      // When
      const response = await h.signUp({ password });

      // Then
      await expectRejected(h, response, 'common');
      expect(h.hibpCalls).toHaveLength(0);
      expect(hibpWarnings(h)).toEqual([]);
    },
  );

  it.each([
    ['the display name with a number and symbols', 'Ada Lovelace 1815!!!'],
    ['the email in upper case', 'ADA.LOVELACE@EXAMPLE.COM'],
    ['the email local part with a year and symbols', 'ada.lovelace-2024-!!'],
  ])(
    'POST /api/auth/sign-up/email for ada.lovelace@example.com with %s returns 400 common (AC-004)',
    async (_name, password) => {
      // Given
      const h = createAuthHarness(enabled());

      // When
      const response = await h.signUp({
        email: 'ada.lovelace@example.com',
        name: 'Ada Lovelace',
        password,
      });

      // Then
      await expectRejected(h, response, 'common');
      expect(h.hibpCalls).toHaveLength(0);
    },
  );

  it('POST /api/auth/sign-up/email accepts a password that only contains a context word (AC-004)', async () => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.signUp({ password: 'synapse rocks on stage' });

    // Then
    expect(response.status).toBe(200);
    expect(h.hibpCalls).toHaveLength(1);
  });

  it('POST /api/auth/sign-up/email with a numeric display name and an all-digit password is not rejected by an empty core (AC-003, AC-004)', async () => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.signUp({ name: '007', password: '2468013579246801357' });

    // Then
    expect(response.status).toBe(200);
    expect(userRows(h)).toHaveLength(1);
  });
});

describe('breached passwords through the HIBP range API (story 11 AC-005, AC-006)', () => {
  it('POST /api/auth/sign-up/email with a password the range lists above zero returns 400 breached after one request (AC-005)', async () => {
    // Given
    const h = createAuthHarness(enabled({ [BREACHED_PASSWORD]: 42 }));

    // When
    const response = await h.signUp({ password: BREACHED_PASSWORD });

    // Then
    await expectRejected(h, response, 'breached');
    expect(h.hibpCalls).toHaveLength(1);
    const [call] = h.hibpCalls;
    expect(call?.url).toBe(`${RANGE_URL}${prefixOf(BREACHED_PASSWORD)}`);
    expect(call?.method).toBe('GET');
    expect(call?.headers['add-padding']).toBe('true');
    expect(call?.headers['user-agent']).toBe('synapse');
    expect(Object.keys(call?.headers ?? {}).sort()).toEqual(['add-padding', 'user-agent']);
    expect(call?.body).toBeUndefined();
    expect(call?.signal).toBeDefined();
  });

  it('POST /api/auth/sign-up/email compares the returned suffix case-insensitively (AC-005)', async () => {
    // Given
    const h = createAuthHarness({
      hibp: { enabled: true, fetch: hibpStub({ [BREACHED_PASSWORD]: 7 }, 'lower') },
    });

    // When
    const response = await h.signUp({ password: BREACHED_PASSWORD });

    // Then
    await expectRejected(h, response, 'breached');
  });

  it('POST /api/auth/sign-up/email sends the prefix of the NFKC form, not of the submitted text (AC-005)', async () => {
    // Given
    const h = createAuthHarness(enabled());
    const submitted = BREACHED_PASSWORD;

    // When
    await h.signUp({ password: submitted });

    // Then
    expect(submitted).not.toBe(submitted.normalize('NFKC'));
    expect(h.hibpCalls[0]?.url).toBe(`${RANGE_URL}${prefixOf(submitted.normalize('NFKC'))}`);
  });

  it('POST /api/auth/sign-up/email accepts a password listed with count 0 (AC-006)', async () => {
    // Given
    const h = createAuthHarness(enabled({ [BREACHED_PASSWORD]: 0 }));

    // When
    const response = await h.signUp({ password: BREACHED_PASSWORD });

    // Then
    expect(response.status).toBe(200);
    expect(h.hibpCalls).toHaveLength(1);
  });

  it('POST /api/auth/sign-up/email accepts a password whose suffix is absent and ignores malformed lines (AC-005, AC-006)', async () => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.signUp({ password: BREACHED_PASSWORD });

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(h.hibpCalls).toHaveLength(1);
  });
});

describe('HIBP failure fails open (story 11 AC-007)', () => {
  const failures: [string, AuthHarnessOptions, Record<string, unknown>][] = [
    [
      'a call that settles only when aborted (timeout)',
      {
        hibp: {
          enabled: true,
          timeoutMs: 50,
          fetch: (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            }),
        },
      },
      { reason: 'timeout' },
    ],
    [
      'a network error',
      { hibp: { enabled: true, fetch: () => Promise.reject(new TypeError('fetch failed')) } },
      { reason: 'network' },
    ],
    [
      'a status 500',
      {
        hibp: { enabled: true, fetch: () => Promise.resolve(new Response('', { status: 500 })) },
      },
      { reason: 'status', status: 500 },
    ],
  ];

  it.each(failures)(
    'POST /api/auth/sign-up/email with %s returns 200 and logs one hibp_unavailable warning (AC-007)',
    async (_name, options, fields) => {
      // Given
      const h = createAuthHarness(options);

      // When
      const response = await h.signUp({ password: BREACHED_PASSWORD });

      // Then
      expect(response.status).toBe(200);
      expect(userRows(h)).toHaveLength(1);
      const warnings = hibpWarnings(h);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ level: 'warn', msg: 'hibp_unavailable', ...fields });
      const allowed = new Set(['time', 'level', 'msg', 'reason', 'status', 'requestId']);
      expect(Object.keys(warnings[0] ?? {}).filter((key) => !allowed.has(key))).toEqual([]);
      expect(h.hibpCalls).toHaveLength(1);
    },
  );

  it('POST /api/auth/sign-up/email aborts the HIBP request when the timeout elapses (AC-007)', async () => {
    // Given
    const h = createAuthHarness({
      hibp: {
        enabled: true,
        timeoutMs: 50,
        fetch: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      },
    });

    // When
    const response = await h.signUp({ password: BREACHED_PASSWORD });

    // Then
    expect(response.status).toBe(200);
    expect(h.hibpCalls).toHaveLength(1);
    expect(h.hibpCalls[0]?.signal?.aborted).toBe(true);
  });

  it('POST /api/auth/sign-up/email with a locally rejected password logs no hibp_unavailable warning (AC-007)', async () => {
    // Given
    const h = createAuthHarness({
      hibp: { enabled: true, fetch: () => Promise.reject(new TypeError('fetch failed')) },
    });

    // When
    const response = await h.signUp({ password: COMMON_ENTRY });

    // Then
    await expectRejected(h, response, 'common');
    expect(hibpWarnings(h)).toEqual([]);
    expect(h.hibpCalls).toHaveLength(0);
  });
});

describe('HIBP_ENABLED (story 11 AC-008)', () => {
  it('POST /api/auth/sign-up/email with HIBP disabled makes no call and logs no warning (AC-008)', async () => {
    // Given
    const fetchStub = vi.fn(() => Promise.reject(new Error('must not be called')));
    const h = createAuthHarness({ hibp: { enabled: false, fetch: fetchStub } });

    // When
    const response = await h.signUp({ password: BREACHED_PASSWORD });

    // Then
    expect(response.status).toBe(200);
    expect(h.hibpCalls).toHaveLength(0);
    expect(fetchStub).not.toHaveBeenCalled();
    expect(hibpWarnings(h)).toEqual([]);
  });

  it('POST /api/auth/sign-up/email in the test environment without the setting makes no HIBP call (AC-008)', async () => {
    // Given
    const h = createAuthHarness();

    // When
    const response = await h.signUp({ password: BREACHED_PASSWORD });

    // Then
    expect(h.config.hibpEnabled).toBe(false);
    expect(response.status).toBe(200);
    expect(h.hibpCalls).toHaveLength(0);
  });
});

describe('precedence and short-circuit (story 11 AC-009)', () => {
  it('POST /api/auth/sign-up/email with a password that is too short and common answers too_short without a call (AC-009)', async () => {
    // Given
    const h = createAuthHarness(enabled({ synapse: 5 }));

    // When
    const response = await h.signUp({ password: 'synapse' });

    // Then
    await expectRejected(h, response, 'too_short');
    expect(h.hibpCalls).toHaveLength(0);
  });

  it('POST /api/auth/sign-up/email with a password that is common and breached answers common without a call (AC-009)', async () => {
    // Given
    const h = createAuthHarness(enabled({ [COMMON_ENTRY]: 100 }));

    // When
    const response = await h.signUp({ password: COMMON_ENTRY });

    // Then
    await expectRejected(h, response, 'common');
    expect(h.hibpCalls).toHaveLength(0);
  });

  it('POST /api/auth/sign-up/email with a password that passes every local rule makes exactly one HIBP call (AC-009)', async () => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.signUp({ password: CLEAN_PASSWORD });

    // Then
    expect(response.status).toBe(200);
    expect(h.hibpCalls).toHaveLength(1);
  });
});

describe('no password data in logs or bodies (story 11 AC-002, AC-005)', () => {
  const cases: [string, string, AuthHarnessOptions][] = [
    ['a breached password', BREACHED_PASSWORD, enabled({ [BREACHED_PASSWORD]: 42 })],
    ['a short password', 'short-Xy77-qqq', enabled()],
    ['a common password', `${COMMON_ENTRY}2024!!`, enabled()],
    [
      'an accepted password when HIBP fails',
      BREACHED_PASSWORD,
      { hibp: { enabled: true, fetch: () => Promise.reject(new TypeError('fetch failed')) } },
    ],
  ];

  it.each(cases)(
    'POST /api/auth/sign-up/email with %s leaves no password, NFKC form, SHA-1 or prefix in any log line or body (AC-002)',
    async (_name, password, options) => {
      // Given
      const h = createAuthHarness(options);

      // When
      await h.signUp({ password });

      // Then
      expectNoPasswordData(h, password, h.bodies);
    },
  );
});

describe('sign-up rejection does not reveal a known email (story 11 AC-011)', () => {
  const hitPassword = BREACHED_PASSWORD;
  const kinds: [string, string, Reason][] = [
    ['too_short', 'p'.repeat(14), 'too_short'],
    ['too_long', 'p'.repeat(129), 'too_long'],
    ['common', COMMON_ENTRY, 'common'],
    ['breached', hitPassword, 'breached'],
  ];

  it.each(kinds)(
    'POST /api/auth/sign-up/email with a %s password answers a known and an unknown email identically (AC-011)',
    async (_name, password, reason) => {
      // Given
      const h = createAuthHarness(enabled({ [hitPassword]: 42 }));
      const setup = await h.signUp({ email: TEST_EMAIL, password: TEST_PASSWORD });
      expect(setup.status).toBe(200);
      const sentBefore = h.sent.length;

      // When
      const known = await h.signUp({ email: TEST_EMAIL, password });
      const unknown = await h.signUp({ email: UNKNOWN_EMAIL, password });

      // Then
      expect(known.status).toBe(400);
      expect(unknown.status).toBe(known.status);
      const body = passwordRejectedError.parse(await known.clone().json());
      expect(body.error.details[0]).toEqual({ path: 'password', message: reason });
      expect(await unknown.text()).toBe(await known.text());
      expect(headersWithoutVolatile(unknown)).toEqual(headersWithoutVolatile(known));
      expect(h.sent).toHaveLength(sentBefore);
      expect(h.mailsOf(TEST_EMAIL, 'already-registered')).toEqual([]);
      expect(h.mailsOf(UNKNOWN_EMAIL)).toEqual([]);
    },
  );

  it('POST /api/auth/sign-up/email with an accepted password for a known email still answers 200 {} and sends already-registered (AC-011)', async () => {
    // Given
    const h = createAuthHarness(enabled());
    await h.signUp({ email: TEST_EMAIL, password: TEST_PASSWORD });

    // When
    const response = await h.signUp({ email: TEST_EMAIL, password: CLEAN_PASSWORD });

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(h.mailsOf(TEST_EMAIL, 'already-registered')).toHaveLength(1);
  });
});

describe('the hook on the library handler (story 11 AC-010)', () => {
  /** Builds a harness and captures the gateway the app uses, to call `handler` directly. */
  function withGateway(options: AuthHarnessOptions): { h: AuthHarness; auth: () => AuthGateway } {
    let gateway: AuthGateway | undefined;
    const h = createAuthHarness({
      ...options,
      routes: (_app, auth) => {
        gateway = auth;
      },
    });
    return {
      h,
      auth: () => {
        if (!gateway) throw new Error('gateway not captured');
        return gateway;
      },
    };
  }

  const direct = (
    auth: AuthGateway,
    path: string,
    body: unknown,
    cookie?: string,
  ): Promise<Response> =>
    auth.handler(
      new Request(`${TEST_ORIGIN}${path}`, {
        method: 'POST',
        headers: {
          Origin: TEST_ORIGIN,
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
    );

  it('POST /reset-password through the handler with a common newPassword and a made-up token answers 400 PASSWORD_REJECTED_COMMON (AC-010)', async () => {
    // Given
    const { h, auth } = withGateway(enabled());
    await h.createVerifiedUser();
    const before = identityRows(h);
    const callsBefore = h.hibpCalls.length;

    // When
    const response = await direct(auth(), RESET_PASSWORD_PATH, {
      newPassword: COMMON_ENTRY,
      token: 'not-a-real-token',
    });

    // Then
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'PASSWORD_REJECTED_COMMON' });
    expect(identityRows(h)).toEqual(before);
    expect(h.hibpCalls).toHaveLength(callsBefore);
  });

  it('POST /reset-password through the handler with a breached newPassword answers 400 PASSWORD_REJECTED_BREACHED (AC-010)', async () => {
    // Given
    const { h, auth } = withGateway(enabled({ [BREACHED_PASSWORD]: 3 }));
    await h.createVerifiedUser();
    const before = identityRows(h);
    const callsBefore = h.hibpCalls.length;

    // When
    const response = await direct(auth(), RESET_PASSWORD_PATH, {
      newPassword: BREACHED_PASSWORD,
      token: 'not-a-real-token',
    });

    // Then
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'PASSWORD_REJECTED_BREACHED' });
    expect(h.hibpCalls).toHaveLength(callsBefore + 1);
    expect(identityRows(h)).toEqual(before);
  });

  it('POST /reset-password through the handler with a breached newPassword leaves no password data in the body or logs (AC-002, AC-010)', async () => {
    // Given
    const { h, auth } = withGateway(enabled({ [BREACHED_PASSWORD]: 3 }));

    // When
    const response = await direct(auth(), RESET_PASSWORD_PATH, {
      newPassword: BREACHED_PASSWORD,
      token: 'not-a-real-token',
    });

    // Then
    const text = await response.text();
    expect(response.status).toBe(400);
    expectNoPasswordData(h, BREACHED_PASSWORD, [text]);
  });

  it('POST /change-password through the handler with a breached newPassword leaves no password data in the body or logs (AC-002, AC-010)', async () => {
    // Given
    const { h, auth } = withGateway(enabled({ [BREACHED_PASSWORD]: 3 }));
    const cookie = requireCookie(await h.createVerifiedUser());

    // When
    const response = await direct(
      auth(),
      CHANGE_PASSWORD_PATH,
      { newPassword: BREACHED_PASSWORD, currentPassword: TEST_PASSWORD },
      cookie,
    );

    // Then
    const text = await response.text();
    expect(response.status).toBe(400);
    expectNoPasswordData(h, BREACHED_PASSWORD, [text]);
  });

  it.each([
    ['common', COMMON_ENTRY, {}, 'PASSWORD_REJECTED_COMMON'],
    ['the signed-in user own email', TEST_EMAIL, {}, 'PASSWORD_REJECTED_COMMON'],
    ['breached', BREACHED_PASSWORD, { [BREACHED_PASSWORD]: 11 }, 'PASSWORD_REJECTED_BREACHED'],
    ['too short', 'p'.repeat(14), {}, 'PASSWORD_REJECTED_TOO_SHORT'],
    ['too long', 'p'.repeat(129), {}, 'PASSWORD_REJECTED_TOO_LONG'],
  ])(
    'POST /change-password through the handler with a session and a %s newPassword answers 400 with its own code, hash unchanged (AC-010)',
    async (_name, newPassword, hits, code) => {
      // Given
      const { h, auth } = withGateway(enabled(hits));
      const cookie = requireCookie(await h.createVerifiedUser());
      const before = identityRows(h);

      // When
      const response = await direct(
        auth(),
        CHANGE_PASSWORD_PATH,
        { newPassword, currentPassword: TEST_PASSWORD },
        cookie,
      );

      // Then
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code });
      expect(identityRows(h)).toEqual(before);
    },
  );

  it('POST /change-password through the handler rejects the signed-in display name as common (AC-004, AC-010)', async () => {
    // Given
    const { h, auth } = withGateway(enabled());
    const cookie = requireCookie(
      await h.createVerifiedUser(TEST_EMAIL, TEST_PASSWORD, 'Ada Lovelace'),
    );

    // When
    const response = await direct(
      auth(),
      CHANGE_PASSWORD_PATH,
      { newPassword: 'Ada Lovelace 1815!!!', currentPassword: TEST_PASSWORD },
      cookie,
    );

    // Then
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'PASSWORD_REJECTED_COMMON' });
  });

  it('POST /change-password through the handler without a session answers the library 401 and makes no HIBP call (AC-010)', async () => {
    // Given
    const { h, auth } = withGateway(enabled());

    // When
    const response = await direct(auth(), CHANGE_PASSWORD_PATH, {
      newPassword: CLEAN_PASSWORD,
      currentPassword: TEST_PASSWORD,
    });

    // Then
    expect(response.status).toBe(401);
    expect(h.hibpCalls).toHaveLength(0);
  });

  it('POST /change-password through the public app without a session answers 401 unauthenticated and makes no HIBP call (AC-010)', async () => {
    // Given
    const h = createAuthHarness(enabled());

    // When
    const response = await h.post(CHANGE_PASSWORD_PATH, {
      newPassword: COMMON_ENTRY,
      token: 'x',
    });

    // Then
    expect(response.status).toBe(401);
    expect(ApiError.parse(await response.json()).error.code).toBe('unauthenticated');
    expect(h.hibpCalls).toHaveLength(0);
  });

  it('POST /api/auth/sign-up/email runs the password policy once, so the sign-in spy can see a real call (AC-010)', async () => {
    // Given
    const h = createAuthHarness(enabled());
    const check = vi.spyOn(h.passwordPolicy, 'check');

    // When
    const response = await h.signUp({ password: CLEAN_PASSWORD });

    // Then
    expect(response.status).toBe(200);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('POST /api/auth/sign-in/email never runs the password policy (AC-010)', async () => {
    // Given
    const h = createAuthHarness(enabled());
    await h.createVerifiedUser();
    const callsBefore = h.hibpCalls.length;
    const check = vi.spyOn(h.passwordPolicy, 'check');

    // When
    const response = await h.post(SIGN_IN_PATH, { email: TEST_EMAIL, password: COMMON_ENTRY });

    // Then
    expect(response.status).toBe(401);
    expect(check).not.toHaveBeenCalled();
    expect(h.hibpCalls).toHaveLength(callsBefore);
  });

  it('POST /api/auth/sign-in/email with the account password succeeds without a policy check (AC-010)', async () => {
    // Given
    const h = createAuthHarness(enabled());
    await h.createVerifiedUser(TEST_EMAIL, TEST_PASSWORD, TEST_NAME);
    const check = vi.spyOn(h.passwordPolicy, 'check');

    // When
    const response = await h.signIn(TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
    expect(check).not.toHaveBeenCalled();
  });
});
