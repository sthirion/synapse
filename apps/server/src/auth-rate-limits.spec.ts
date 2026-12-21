import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import {
  OTHER_EMAIL,
  RESEND_PATH,
  SIGN_IN_PATH,
  SIGN_OUT_PATH,
  TEST_EMAIL,
  TEST_IP,
  TEST_PASSWORD,
  VERIFY_PATH,
  WRONG_PASSWORD,
  createAuthHarness,
  findLeaks,
  forwardedFor,
  resendBody,
  trackHarnesses,
  type AuthHarness,
  type AuthHarnessOptions,
} from './test-support.js';
import { SIGN_IN_RATE_RULE, SIGN_UP_RATE_RULE } from './auth/limits.js';

const IP_A = TEST_IP;
const IP_B = '203.0.113.8';
const IP_C = '203.0.113.9';
const SIGN_IN_KEY = `${IP_A}|/sign-in/email`;
const SECONDS = 1000;
/** A rewind that stays well inside the window, so the shrinking Retry-After is observable. */
const REWIND_SECONDS = SIGN_IN_RATE_RULE.window / 6;
/** Signing out without a session and verifying without a token: the library's own answers. */
const SIGN_OUT_STATUS = 200;
const VERIFY_WITHOUT_TOKEN_STATUS = 302;

// AC-012: no line or body of any test here holds an email, an IP or a limiter key.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  IP_A,
  IP_B,
  IP_C,
  WRONG_PASSWORD,
  '127.0.0.1',
]);

function expectRetryAfterWithin(response: Response, windowSeconds: number) {
  const header = response.headers.get('Retry-After');
  expect(header).toMatch(/^\d+$/);
  expect(Number(header)).toBeGreaterThanOrEqual(1);
  expect(Number(header)).toBeLessThanOrEqual(windowSeconds);
}

function harness(options: AuthHarnessOptions = {}): AuthHarness {
  return track(createAuthHarness({ limits: 'on', ...options }));
}

describe('the leak scan used by every rate-limit spec (AC-012)', () => {
  const clean = { lines: ['{"msg":"request"}'], bodies: ['{}'] };

  it('findLeaks on a recorded log without any needle returns nothing', () => {
    // Given
    const recorded = clean;

    // When
    const leaks = findLeaks(recorded, [TEST_EMAIL, IP_A]);

    // Then
    expect(leaks).toEqual([]);
  });

  it.each([
    ['an email in another case', { lines: [`user ${TEST_EMAIL.toUpperCase()}`], bodies: [] }],
    ['a given IP', { lines: [], bodies: [`from ${IP_A}`] }],
    ['an IP of createIpSource', { lines: ['ip 198.51.100.4'], bodies: [] }],
    ['a limiter key', { lines: [`key ${'a1'.repeat(32)}`], bodies: [] }],
  ])('findLeaks on a log with %s reports it', (_name, recorded) => {
    // Given
    const needles = [TEST_EMAIL, IP_A];

    // When
    const leaks = findLeaks(recorded, needles);

    // Then
    expect(leaks).not.toEqual([]);
  });
});

const signInFrom = (h: AuthHarness, ip: string, email = TEST_EMAIL, password = WRONG_PASSWORD) =>
  h.signIn(email, password, forwardedFor(ip));

async function exhaustSignIns(h: AuthHarness, ip: string, count = SIGN_IN_RATE_RULE.max) {
  const statuses: number[] = [];
  for (let index = 0; index < count; index += 1) {
    statuses.push((await signInFrom(h, ip)).status);
  }
  return statuses;
}

function rateRow(h: AuthHarness, key: string) {
  return h.queryAll<{ key: string; count: number; last_request: number }>(
    'SELECT key, count, last_request FROM auth_rate_limits WHERE key = ?',
    key,
  );
}

const moveWindowBack = (h: AuthHarness, key: string, milliseconds: number) =>
  h.sqlite
    .prepare('UPDATE auth_rate_limits SET last_request = last_request - ? WHERE key = ?')
    .run(milliseconds, key);

describe('sign-in is limited to 5 per minute per IP (AC-001)', () => {
  it('POST /api/auth/sign-in/email as the sixth request in a minute from one IP returns 429 rate_limited with Retry-After and verifies no password (AC-001)', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();
    const sessionsBefore = h.sessions().length;
    for (let index = 0; index < SIGN_IN_RATE_RULE.max; index += 1) {
      await signInFrom(h, IP_A, TEST_EMAIL, TEST_PASSWORD);
    }
    const sessionsAfterFive = h.sessions().length;

    // When
    const response = await signInFrom(h, IP_A, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(429);
    expect(ApiError.parse(await response.json()).error.code).toBe('rate_limited');
    const retryAfter = Number(response.headers.get('Retry-After'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(SIGN_IN_RATE_RULE.window);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(sessionsAfterFive).toBe(sessionsBefore + SIGN_IN_RATE_RULE.max);
    expect(h.sessions()).toHaveLength(sessionsAfterFive);
  });

  it('POST /api/auth/sign-in/email answers the first five with their normal answers whatever the password (AC-001)', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();
    const passwords = [
      TEST_PASSWORD,
      WRONG_PASSWORD,
      TEST_PASSWORD,
      WRONG_PASSWORD,
      WRONG_PASSWORD,
    ];

    // When
    const statuses: number[] = [];
    for (const password of passwords) {
      statuses.push((await signInFrom(h, IP_A, TEST_EMAIL, password)).status);
    }

    // Then
    expect(statuses).toEqual([200, 401, 200, 401, 401]);
  });

  it('POST /api/auth/sign-in/email from another IP after five from the first is not limited (AC-001)', async () => {
    // Given
    const h = harness();
    await exhaustSignIns(h, IP_A);

    // When
    const response = await signInFrom(h, IP_B);

    // Then
    expect(response.status).toBe(401);
  });

  it('POST /api/auth/sign-up/email after five sign-ins from the same IP is not limited because counters are per path (AC-001)', async () => {
    // Given
    const h = harness();
    await exhaustSignIns(h, IP_A);

    // When
    const response = await h.signUp({}, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email 61 seconds after the fifth restarts the count at 1 (AC-001)', async () => {
    // Given
    const h = harness();
    await exhaustSignIns(h, IP_A);
    moveWindowBack(h, SIGN_IN_KEY, (SIGN_IN_RATE_RULE.window + 1) * SECONDS);

    // When
    const response = await signInFrom(h, IP_A);

    // Then
    expect(response.status).toBe(401);
    expect(rateRow(h, SIGN_IN_KEY).map((row) => row.count)).toEqual([1]);
  });

  it('POST /api/auth/sign-in/email 59 seconds after the fifth is still limited (AC-001)', async () => {
    // Given
    const h = harness();
    await exhaustSignIns(h, IP_A);
    moveWindowBack(h, SIGN_IN_KEY, (SIGN_IN_RATE_RULE.window - 1) * SECONDS);

    // When
    const response = await signInFrom(h, IP_A);

    // Then
    expect(response.status).toBe(429);
  });

  it('POST /api/auth/sign-in/email with a body that fails validation does not count against the IP limit (AC-001)', async () => {
    // Given
    const h = harness();
    for (let index = 0; index < SIGN_IN_RATE_RULE.max + 1; index += 1) {
      const invalid = await signInFrom(h, IP_A, 'not-an-email');
      expect(invalid.status).toBe(400);
    }

    // When
    const response = await signInFrom(h, IP_A);

    // Then
    expect(response.status).toBe(401);
    expect(rateRow(h, SIGN_IN_KEY).map((row) => row.count)).toEqual([1]);
  });
});

describe('sign-up and resend are limited to 3 per minute per IP (AC-002)', () => {
  it('POST /api/auth/sign-up/email as the fourth request in a minute returns 429 and creates no user, mail, password check or HIBP call (AC-002)', async () => {
    // Given
    const h = harness({ hibp: { enabled: true } });
    for (let index = 0; index < SIGN_UP_RATE_RULE.max; index += 1) {
      const created = await h.signUp({ email: `member${index}@example.com` }, forwardedFor(IP_A));
      expect(created.status).toBe(200);
    }
    const hibpBefore = h.hibpCalls.length;
    const sentBefore = h.sent.length;

    // When
    const response = await h.signUp({ email: OTHER_EMAIL }, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(429);
    expect(ApiError.parse(await response.json()).error.code).toBe('rate_limited');
    expectRetryAfterWithin(response, SIGN_UP_RATE_RULE.window);
    expect(h.queryAll('SELECT id FROM users WHERE email = ?', OTHER_EMAIL)).toEqual([]);
    expect(h.mailsOf(OTHER_EMAIL)).toEqual([]);
    expect(h.sent).toHaveLength(sentBefore);
    expect(h.hibpCalls).toHaveLength(hibpBefore);
  });

  it('POST /api/auth/send-verification-email as the fourth request in a minute from one IP returns 429 and sends no mail (AC-002)', async () => {
    // Given
    const h = harness();
    const emails = ['one', 'two', 'three', 'four'].map((name) => `${name}@example.com`);
    const ips = ['203.0.113.21', '203.0.113.22', '203.0.113.23', '203.0.113.24'];
    for (const [index, email] of emails.entries()) {
      await h.signUp({ email }, forwardedFor(ips[index] ?? IP_C));
    }
    for (const email of emails.slice(0, 3)) {
      const accepted = await h.post(RESEND_PATH, resendBody(email), forwardedFor(IP_A));
      expect(accepted.status).toBe(200);
    }
    const mailsBefore = h.mailsOf('four@example.com', 'verify-email').length;

    // When
    const response = await h.post(RESEND_PATH, resendBody('four@example.com'), forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(429);
    expect(ApiError.parse(await response.json()).error.code).toBe('rate_limited');
    expectRetryAfterWithin(response, SIGN_UP_RATE_RULE.window);
    expect(h.mailsOf('four@example.com', 'verify-email')).toHaveLength(mailsBefore);
  });

  it('POST /api/auth/sign-up/email with bodies that fail validation does not count against the IP limit (AC-002)', async () => {
    // Given
    const h = harness();
    for (let index = 0; index < SIGN_UP_RATE_RULE.max + 1; index += 1) {
      const invalid = await h.signUp({ email: 'not-an-email' }, forwardedFor(IP_A));
      expect(invalid.status).toBe(400);
    }

    // When
    const response = await h.signUp({}, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
  });

  it('POST /api/auth/sign-out after three sign-ups from the same IP is not limited by the sign-up rule (AC-002)', async () => {
    // Given
    const h = harness();
    for (let index = 0; index < SIGN_UP_RATE_RULE.max; index += 1) {
      await h.signUp({ email: `member${index}@example.com` }, forwardedFor(IP_A));
    }

    // When
    const response = await h.post(SIGN_OUT_PATH, undefined, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(SIGN_OUT_STATUS);
  });

  it('GET /api/auth/verify-email after three sign-ups from the same IP is not limited by the sign-up rule (AC-002)', async () => {
    // Given
    const h = harness();
    for (let index = 0; index < SIGN_UP_RATE_RULE.max; index += 1) {
      await h.signUp({ email: `member${index}@example.com` }, forwardedFor(IP_A));
    }

    // When
    const response = await h.send(VERIFY_PATH, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(VERIFY_WITHOUT_TOKEN_STATUS);
  });

  it.each(['/api/auth/request-password-reset', '/api/auth/change-email'])(
    'POST %s still returns 404 not_found through the public app before any limiter runs (AC-002)',
    async (path) => {
      // Given
      const h = harness();

      // When
      const responses: Response[] = [];
      for (let index = 0; index < SIGN_IN_RATE_RULE.max; index += 1) {
        responses.push(await h.post(path, { email: TEST_EMAIL }, forwardedFor(IP_A)));
      }

      // Then
      for (const response of responses) {
        expect(response.status).toBe(404);
        expect(ApiError.parse(await response.json()).error.code).toBe('not_found');
      }
    },
  );
});

describe('the 429 answer carries Retry-After through the rewrite (AC-003)', () => {
  it('POST /api/auth/sign-in/email when limited has one integer Retry-After, no X-Retry-After, an ApiError body and no auth_library_error line (AC-003)', async () => {
    // Given
    const h = harness();
    await exhaustSignIns(h, IP_A);

    // When
    const response = await signInFrom(h, IP_A);

    // Then
    expect(response.status).toBe(429);
    const retryAfterNames = [...response.headers.keys()].filter((name) =>
      /retry-after/i.test(name),
    );
    expect(retryAfterNames).toEqual(['retry-after']);
    expect(response.headers.get('Retry-After')).toMatch(/^\d+$/);
    expect(response.headers.get('X-Retry-After')).toBeNull();
    expect(ApiError.parse(await response.json())).toEqual({
      error: { code: 'rate_limited', message: 'Too many requests.' },
    });
    expect(h.lines.some((line) => line.includes('auth_library_error'))).toBe(false);
  });

  it('POST /api/auth/sign-in/email does not raise Retry-After on a later limited request (AC-003)', async () => {
    // Given
    const h = harness();
    await exhaustSignIns(h, IP_A);
    const first = await signInFrom(h, IP_A);
    moveWindowBack(h, SIGN_IN_KEY, REWIND_SECONDS * SECONDS);

    // When
    const later = await signInFrom(h, IP_A);

    // Then
    expect(first.status).toBe(429);
    expect(later.status).toBe(429);
    // The library derives the value from the stored window; a fallback of 60 would not shrink.
    const laterSeconds = Number(later.headers.get('Retry-After'));
    expect(laterSeconds).toBeLessThanOrEqual(SIGN_IN_RATE_RULE.window - REWIND_SECONDS);
    expect(laterSeconds).toBeLessThan(Number(first.headers.get('Retry-After')));
  });

  it('POST /api/auth/sign-in/email limited by the IP logs only the request line and nothing from the library or limiters (AC-012)', async () => {
    // Given
    const h = harness();
    await exhaustSignIns(h, IP_A);
    const linesBefore = h.lines.length;

    // When
    const response = await signInFrom(h, IP_A);

    // Then
    expect(response.status).toBe(429);
    const added = h.lines
      .slice(linesBefore)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ msg: 'request', path: SIGN_IN_PATH, status: 429 });
  });
});

describe('the client IP key (AC-013)', () => {
  it('POST /api/auth/sign-in/email without X-Forwarded-For shares one 127.0.0.1 bucket across requests (AC-013)', async () => {
    // Given
    const h = harness();
    for (let index = 0; index < SIGN_IN_RATE_RULE.max; index += 1) {
      await h.signIn(TEST_EMAIL, WRONG_PASSWORD);
    }

    // When
    const response = await h.signIn(OTHER_EMAIL, WRONG_PASSWORD);

    // Then
    expect(response.status).toBe(429);
    expect(rateRow(h, '127.0.0.1|/sign-in/email').map((row) => row.count)).toEqual([
      SIGN_IN_RATE_RULE.max,
    ]);
  });

  it('POST /api/auth/sign-in/email with a two-value X-Forwarded-For is ignored and shares the 127.0.0.1 bucket (AC-013)', async () => {
    // Given
    const h = harness();
    for (let index = 0; index < SIGN_IN_RATE_RULE.max; index += 1) {
      await h.signIn(TEST_EMAIL, WRONG_PASSWORD, forwardedFor(`${IP_B}, ${IP_C}`));
    }

    // When
    const response = await h.signIn(TEST_EMAIL, WRONG_PASSWORD);

    // Then
    expect(response.status).toBe(429);
    expect(rateRow(h, `${IP_B}|/sign-in/email`)).toEqual([]);
    expect(rateRow(h, `${IP_C}|/sign-in/email`)).toEqual([]);
    expect(rateRow(h, '127.0.0.1|/sign-in/email').map((row) => row.count)).toEqual([
      SIGN_IN_RATE_RULE.max,
    ]);
  });

  it('POST /api/auth/sign-in/email with the default harness has the limits off and writes no rate rows (AC-013)', async () => {
    // Given
    const h = track(createAuthHarness());
    for (let index = 0; index < SIGN_IN_RATE_RULE.max + 2; index += 1) {
      await h.signIn(TEST_EMAIL, WRONG_PASSWORD, forwardedFor(IP_A));
    }

    // When
    const response = await h.signIn(TEST_EMAIL, WRONG_PASSWORD, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(401);
    expect(h.queryAll('SELECT key FROM auth_rate_limits')).toEqual([]);
  });
});
