import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@synapse/shared';
import { SIGN_IN_LOCK_MS, SIGN_IN_MAX_FAILURES, SIGN_IN_RATE_RULE } from './auth/limits.js';
import {
  FULL_WIDTH_EMAIL,
  MINUTE_MS,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  SIGN_IN_PATH,
  TEST_EMAIL,
  TEST_IP,
  TEST_PASSWORD,
  TEST_START as START,
  UNKNOWN_EMAIL,
  WRONG_PASSWORD,
  createIpSource,
  createAuthHarness,
  forwardedFor,
  headersWithoutVolatile,
  sessionCookiePair,
  trackHarnesses,
  type AuthHarness,
  type AuthHarnessOptions,
} from './test-support.js';

const SHARED_IP = TEST_IP;
const NEW_IP = '203.0.113.77';
/** Attempts made while locked, a few more than one so a moved lockout end would show. */
const LOCKED_ATTEMPTS = 5;
const INVALID_CREDENTIALS = {
  error: { code: 'invalid_credentials', message: 'Invalid email or password.' },
};

let clock = START;
let nextIp = createIpSource();

// AC-012: no email in any form, no IP and no limiter key in any line or body.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  UNKNOWN_EMAIL,
  FULL_WIDTH_EMAIL,
  SHARED_IP,
  NEW_IP,
  WRONG_PASSWORD,
]);

function harness(options: AuthHarnessOptions = {}): AuthHarness {
  return track(createAuthHarness({ limits: 'on', now: () => clock, ...options }));
}

afterEach(() => {
  clock = START;
  nextIp = createIpSource();
});

async function verifiedHarness(options?: AuthHarnessOptions) {
  const h = harness(options);
  await h.createVerifiedUser();
  return h;
}

/** Each attempt has its own IP, so the per-IP limit never applies. */
const attempt = (h: AuthHarness, email: string, password: string, ip = nextIp()) =>
  h.signIn(email, password, forwardedFor(ip));

async function fail(h: AuthHarness, count: number, email = TEST_EMAIL): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const response = await attempt(h, email, WRONG_PASSWORD);
    expect(response.status).toBe(401);
  }
}

const lockAccount = async (h: AuthHarness, email = TEST_EMAIL) =>
  fail(h, SIGN_IN_MAX_FAILURES, email);

const rateKeys = (h: AuthHarness) =>
  h.queryAll<{ key: string }>('SELECT key FROM auth_rate_limits').map((row) => row.key);

const signInRateKeys = (h: AuthHarness) =>
  rateKeys(h).filter((key) => key.endsWith('|/sign-in/email'));

describe('sign-in is refused for 15 minutes after 10 consecutive failures (AC-007)', () => {
  it('POST /api/auth/sign-in/email with the correct password 14 minutes after the tenth failure returns 401 invalid_credentials with no cookie, no session and no library call (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);
    const sessionsBefore = h.sessions().length;
    const callsBefore = h.libraryCalls;
    clock = START + 14 * MINUTE_MS;

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(INVALID_CREDENTIALS);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(h.sessions()).toHaveLength(sessionsBefore);
    expect(h.libraryCalls).toBe(callsBefore);
  });

  it('POST /api/auth/sign-in/email 899999 ms after the tenth failure is still refused (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);
    clock = START + SIGN_IN_LOCK_MS - 1;

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(401);
  });

  it('POST /api/auth/sign-in/email exactly 15 minutes after the tenth failure returns 200 with a session cookie (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);
    clock = START + SIGN_IN_LOCK_MS;

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
    expect(sessionCookiePair(response)).toBeDefined();
  });

  it('POST /api/auth/sign-in/email after the lockout ends does not lock again on nine further failures (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);
    clock = START + SIGN_IN_LOCK_MS;
    await fail(h, SIGN_IN_MAX_FAILURES - 1);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email after the lockout ends locks again on the tenth further failure (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);
    clock = START + SIGN_IN_LOCK_MS;
    await lockAccount(h);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('POST /api/auth/sign-in/email with the correct password as the tenth attempt signs in and starts no lockout (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await fail(h, SIGN_IN_MAX_FAILURES - 1);
    const tenth = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // When
    const next = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(tenth.status).toBe(200);
    expect(next.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email for another email while one is locked succeeds (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD);
    await lockAccount(h);

    // When
    const response = await attempt(h, OTHER_EMAIL, OTHER_PASSWORD);

    // Then
    expect(response.status).toBe(200);
  });

  it.each([
    ['another case', 'ADA@EXAMPLE.COM'],
    ['spaces around it', `  ${TEST_EMAIL} `],
  ])(
    'POST /api/auth/sign-in/email with the locked address in %s is locked too (AC-007)',
    async (_name, variant) => {
      // Given
      const h = await verifiedHarness();
      await lockAccount(h);

      // When
      const response = await attempt(h, variant, TEST_PASSWORD);

      // Then
      expect(response.status).toBe(401);
      expect(response.headers.getSetCookie()).toEqual([]);
    },
  );

  it('POST /api/auth/sign-in/email with a full-width address is answered by validation, never by the throttle (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);

    // When
    const response = await attempt(h, FULL_WIDTH_EMAIL, TEST_PASSWORD);

    // Then
    // The shared email schema rejects non-ASCII addresses with 400 before the throttle; the NFKC
    // form is covered by the limiter unit tests.
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
  });

  it('POST /api/auth/sign-in/email with locked attempts at minute 14 does not move the lockout end (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);
    clock = START + 14 * MINUTE_MS;
    const callsBefore = h.libraryCalls;
    for (let index = 0; index < LOCKED_ATTEMPTS; index += 1) {
      expect((await attempt(h, TEST_EMAIL, WRONG_PASSWORD)).status).toBe(401);
    }
    clock = START + SIGN_IN_LOCK_MS;

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(h.libraryCalls - callsBefore).toBe(1);
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email with five locked attempts then nine failures and the correct password returns 200 (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);
    clock = START + 14 * MINUTE_MS;
    for (let index = 0; index < LOCKED_ATTEMPTS; index += 1) {
      await attempt(h, TEST_EMAIL, WRONG_PASSWORD);
    }
    clock = START + SIGN_IN_LOCK_MS;
    await fail(h, SIGN_IN_MAX_FAILURES - 1);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email with a locked unknown email reaches no library, leaves no rate row for a new IP and answers 401 (AC-007)', async () => {
    // Given
    const h = harness();
    await lockAccount(h, UNKNOWN_EMAIL);
    const callsBefore = h.libraryCalls;

    // When
    const response = await attempt(h, UNKNOWN_EMAIL, WRONG_PASSWORD, NEW_IP);

    // Then
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(INVALID_CREDENTIALS);
    expect(h.libraryCalls).toBe(callsBefore);
    // The limiter did write a row per lock attempt, so the missing row for the new IP means something.
    expect(signInRateKeys(h)).toHaveLength(SIGN_IN_MAX_FAILURES);
    expect(rateKeys(h)).not.toContain(`${NEW_IP}|/sign-in/email`);
  });

  it('POST /api/auth/sign-in/email with a locked known email and a new IP leaves no rate row for that IP (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);

    // When
    await attempt(h, TEST_EMAIL, TEST_PASSWORD, NEW_IP);

    // Then
    expect(signInRateKeys(h)).toHaveLength(SIGN_IN_MAX_FAILURES);
    expect(rateKeys(h)).not.toContain(`${NEW_IP}|/sign-in/email`);
  });

  it('POST /api/auth/sign-in/email with a failure just inside the idle window starts the lockout (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await fail(h, SIGN_IN_MAX_FAILURES - 2);
    clock = START + MINUTE_MS;
    await fail(h, 1);
    // Inside the idle window of the ninth failure, though past one window since the first.
    clock = START + MINUTE_MS + SIGN_IN_LOCK_MS - 1;
    await attempt(h, TEST_EMAIL, WRONG_PASSWORD);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(401);
  });

  it('POST /api/auth/sign-in/email with a failure at the idle window edge counts as the first one (AC-007)', async () => {
    // Given
    const h = await verifiedHarness();
    await fail(h, SIGN_IN_MAX_FAILURES - 2);
    clock = START + MINUTE_MS;
    await fail(h, 1);
    clock = START + MINUTE_MS + SIGN_IN_LOCK_MS;
    await attempt(h, TEST_EMAIL, WRONG_PASSWORD);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email logs exactly one sign_in_locked line with only the request id (AC-012)', async () => {
    // Given
    const h = await verifiedHarness();

    // When
    await lockAccount(h);
    await attempt(h, TEST_EMAIL, TEST_PASSWORD);
    await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    const locked = h.lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry['msg'] === 'sign_in_locked');
    expect(locked).toHaveLength(1);
    const entry: Record<string, unknown> = locked[0] ?? {};
    const { time, level, msg, requestId, ...rest } = entry;
    expect(typeof time).toBe('string');
    expect([level, msg]).toEqual(['info', 'sign_in_locked']);
    expect(typeof requestId).toBe('string');
    expect(rest).toEqual({});
  });
});

describe('a successful sign-in resets the count (AC-008)', () => {
  it('POST /api/auth/sign-in/email with nine failures, a success and nine more failures then the correct password returns 200 (AC-008)', async () => {
    // Given
    const h = await verifiedHarness();
    await fail(h, SIGN_IN_MAX_FAILURES - 1);
    expect((await attempt(h, TEST_EMAIL, TEST_PASSWORD)).status).toBe(200);
    await fail(h, SIGN_IN_MAX_FAILURES - 1);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email answering 403 email_not_verified for the correct password resets the count (AC-008)', async () => {
    // Given
    const h = harness();
    await h.signUp({}, forwardedFor(nextIp()));
    await fail(h, SIGN_IN_MAX_FAILURES - 1);
    expect((await attempt(h, TEST_EMAIL, TEST_PASSWORD)).status).toBe(403);
    await fail(h, SIGN_IN_MAX_FAILURES - 1);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(response.status).toBe(403);
    expect(ApiError.parse(await response.json()).error.code).toBe('email_not_verified');
  });

  it('POST /api/auth/sign-in/email with a 400 between eight failures and a ninth does not count as a failure (AC-008)', async () => {
    // Given
    const h = await verifiedHarness();
    await fail(h, SIGN_IN_MAX_FAILURES - 2);
    const invalid = await h.post(SIGN_IN_PATH, { email: TEST_EMAIL }, forwardedFor(nextIp()));
    await attempt(h, TEST_EMAIL, WRONG_PASSWORD);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(invalid.status).toBe(400);
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email with a 400 after nine failures does not reset the count (AC-008)', async () => {
    // Given
    const h = await verifiedHarness();
    await fail(h, SIGN_IN_MAX_FAILURES - 1);
    const invalid = await h.post(SIGN_IN_PATH, { email: TEST_EMAIL }, forwardedFor(nextIp()));
    await attempt(h, TEST_EMAIL, WRONG_PASSWORD);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(invalid.status).toBe(400);
    expect(response.status).toBe(401);
  });

  async function exhaustIp(h: AuthHarness): Promise<void> {
    for (let index = 0; index < SIGN_IN_RATE_RULE.max; index += 1) {
      await attempt(h, OTHER_EMAIL, WRONG_PASSWORD, SHARED_IP);
    }
  }

  it('POST /api/auth/sign-in/email answered 429 by the IP limit between eight failures and a ninth does not count as a failure (AC-008)', async () => {
    // Given
    const h = await verifiedHarness();
    await fail(h, SIGN_IN_MAX_FAILURES - 2);
    await exhaustIp(h);
    const limited = await attempt(h, TEST_EMAIL, WRONG_PASSWORD, SHARED_IP);
    await attempt(h, TEST_EMAIL, WRONG_PASSWORD);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(limited.status).toBe(429);
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/sign-in/email answered 429 by the IP limit after nine failures does not reset the count (AC-008)', async () => {
    // Given
    const h = await verifiedHarness();
    await fail(h, SIGN_IN_MAX_FAILURES - 1);
    await exhaustIp(h);
    const limited = await attempt(h, TEST_EMAIL, TEST_PASSWORD, SHARED_IP);
    await attempt(h, TEST_EMAIL, WRONG_PASSWORD);

    // When
    const response = await attempt(h, TEST_EMAIL, TEST_PASSWORD);

    // Then
    expect(limited.status).toBe(429);
    expect(response.status).toBe(401);
  });
});

describe('the throttle answer is identical to a wrong password (AC-009)', () => {
  async function answerOf(response: Response) {
    return {
      status: response.status,
      text: await response.text(),
      headers: headersWithoutVolatile(response),
      cookies: response.headers.getSetCookie(),
      retryAfter: response.headers.get('Retry-After'),
    };
  }

  it('POST /api/auth/sign-in/email for a locked account equals the answers for a wrong password and an unknown email (AC-009)', async () => {
    // Given
    const h = await verifiedHarness();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD);
    await lockAccount(h);

    // When
    const locked = await answerOf(await attempt(h, TEST_EMAIL, TEST_PASSWORD));
    const wrong = await answerOf(await attempt(h, OTHER_EMAIL, WRONG_PASSWORD));
    const unknown = await answerOf(await attempt(h, UNKNOWN_EMAIL, WRONG_PASSWORD));

    // Then
    expect(locked.status).toBe(401);
    expect(JSON.parse(locked.text)).toEqual(INVALID_CREDENTIALS);
    expect(locked).toEqual(wrong);
    expect(locked).toEqual(unknown);
  });

  it('POST /api/auth/sign-in/email for a locked account has no Retry-After and no Set-Cookie (AC-009)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);

    // When
    const locked = await answerOf(await attempt(h, TEST_EMAIL, TEST_PASSWORD));

    // Then
    expect(locked.retryAfter).toBeNull();
    expect(locked.cookies).toEqual([]);
  });

  it('POST /api/auth/sign-in/email for a locked email wins over the per-IP 429, while an unlocked email from that IP gets 429 (AC-009)', async () => {
    // Given
    const h = await verifiedHarness();
    await lockAccount(h);
    for (let index = 0; index < SIGN_IN_RATE_RULE.max; index += 1) {
      await attempt(h, OTHER_EMAIL, WRONG_PASSWORD, SHARED_IP);
    }

    // When
    const locked = await attempt(h, TEST_EMAIL, TEST_PASSWORD, SHARED_IP);
    const unlocked = await attempt(h, OTHER_EMAIL, WRONG_PASSWORD, SHARED_IP);

    // Then
    expect(locked.status).toBe(401);
    expect(await locked.json()).toEqual(INVALID_CREDENTIALS);
    expect(unlocked.status).toBe(429);
  });
});

const CONCURRENT_ATTEMPTS = 2 * SIGN_IN_MAX_FAILURES;
// Below the 5 000 ms default test timeout so a failure surfaces as the assertion, not a timeout.
const WAIT_FOR_TIMEOUT_MS = 3_000;

describe('concurrent wrong passwords cannot pass the failure budget (AC-007)', () => {
  it('POST /api/auth/sign-in/email with 20 concurrent wrong passwords lets at most 10 reach the library and logs sign_in_locked once (AC-007)', async () => {
    // Given
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gated = false;
    const h = await verifiedHarness({ beforeLibrary: () => (gated ? hold : undefined) });
    const callsBefore = h.libraryCalls;
    gated = true;
    let settled = 0;

    // When
    const all = Array.from({ length: CONCURRENT_ATTEMPTS }, () =>
      attempt(h, TEST_EMAIL, WRONG_PASSWORD).then((response) => {
        settled += 1;
        return response;
      }),
    );
    try {
      await vi.waitFor(
        () => {
          expect(settled).toBe(CONCURRENT_ATTEMPTS - SIGN_IN_MAX_FAILURES);
          expect(h.libraryCalls - callsBefore).toBe(SIGN_IN_MAX_FAILURES);
        },
        { timeout: WAIT_FOR_TIMEOUT_MS },
      );
    } finally {
      release();
    }
    const responses = await Promise.all(all);

    // Then
    expect(responses.map((response) => response.status)).toEqual(
      Array(CONCURRENT_ATTEMPTS).fill(401),
    );
    expect(h.libraryCalls - callsBefore).toBe(SIGN_IN_MAX_FAILURES);
    expect(h.lines.filter((line) => line.includes('"sign_in_locked"'))).toHaveLength(1);
    const afterwards = await attempt(h, TEST_EMAIL, TEST_PASSWORD);
    expect(afterwards.status).toBe(401);
  });
});
