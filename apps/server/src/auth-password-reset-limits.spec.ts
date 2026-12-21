import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@synapse/shared';
import {
  EMAIL_MAIL_RATE_RULE,
  EMAIL_SEND_MAX,
  EMAIL_SEND_WINDOW_MS,
  RESET_PASSWORD_RATE_RULE,
} from './auth/limits.js';
import {
  LINK_QUERY,
  NEW_PASSWORD,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  REQUEST_RESET_PATH,
  SECOND_PASSWORD,
  RESET_PASSWORD_PATH,
  TEST_EMAIL,
  TEST_IP,
  TEST_PASSWORD,
  TEST_START as START,
  UNKNOWN_EMAIL,
  createAuthHarness,
  createIpSource,
  flush,
  forwardedFor,
  headersWithoutVolatile,
  meOf,
  requestResetToken,
  resetRequestBody,
  sessionCookiePair,
  trackHarnesses,
  waitForMails,
  type AuthHarness,
  type AuthHarnessOptions,
  type PostExtra,
} from './test-support.js';

const IP_A = TEST_IP;
const IP_B = '203.0.113.8';
// An entry of the bundled common list (15+ code points).
const COMMON_ENTRY = 'passwordpassword';

let clock = START;
let nextIp = createIpSource();

// AC-012: no address, password, IP or limiter key in any line or body of any test here.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  UNKNOWN_EMAIL,
  NEW_PASSWORD,
  SECOND_PASSWORD,
  COMMON_ENTRY,
  IP_A,
  IP_B,
]);

function harness(options: AuthHarnessOptions = {}): AuthHarness {
  return track(createAuthHarness({ limits: 'on', now: () => clock, ...options }));
}

afterEach(() => {
  vi.useRealTimers();
  clock = START;
  nextIp = createIpSource();
});

const requestReset = (h: AuthHarness, email: string, extra: PostExtra = forwardedFor(nextIp())) =>
  h.post(REQUEST_RESET_PATH, resetRequestBody(email), extra);

const resetFrom = (h: AuthHarness, ip: string, token: string, newPassword = NEW_PASSWORD) =>
  h.post(RESET_PASSWORD_PATH, { newPassword, token }, forwardedFor(ip));

const resetMails = (h: AuthHarness, email = TEST_EMAIL) =>
  h.mailsOf(email, 'reset-password').length;

async function useAllSlots(h: AuthHarness, email = TEST_EMAIL): Promise<void> {
  for (let index = 0; index < EMAIL_SEND_MAX; index += 1) {
    expect((await requestReset(h, email)).status).toBe(200);
  }
  await waitForMails(h, email, 'reset-password', EMAIL_SEND_MAX);
}

async function twoAccounts(): Promise<AuthHarness> {
  const h = harness();
  await h.createVerifiedUser();
  await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
  return h;
}

function expectRetryAfterWithin(response: Response, windowSeconds: number): void {
  const header = response.headers.get('Retry-After');
  expect(header).toMatch(/^\d+$/);
  expect(Number(header)).toBeGreaterThanOrEqual(1);
  expect(Number(header)).toBeLessThanOrEqual(windowSeconds);
}

describe('reset requests are limited to 3 per hour per target email, silently (AC-003)', () => {
  it('POST /api/auth/request-password-reset as the fourth request for one email returns 200 {}, calls no library and mails nothing', async () => {
    // Given
    const h = await twoAccounts();
    await useAllSlots(h);
    const calls = h.libraryCalls;

    // When
    const response = await requestReset(h, TEST_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(h.libraryCalls).toBe(calls);
    expect(resetMails(h)).toBe(EMAIL_SEND_MAX);
  });

  it('POST /api/auth/request-password-reset 3599999 ms after the first is still refused', async () => {
    // Given
    const h = await twoAccounts();
    await useAllSlots(h);
    clock = START + EMAIL_SEND_WINDOW_MS - 1;

    // When
    const response = await requestReset(h, TEST_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(resetMails(h)).toBe(EMAIL_SEND_MAX);
  });

  it('POST /api/auth/request-password-reset exactly 60 minutes after the first is allowed again', async () => {
    // Given
    const h = await twoAccounts();
    await useAllSlots(h);
    clock = START + EMAIL_SEND_WINDOW_MS;

    // When
    const response = await requestReset(h, TEST_EMAIL);
    await waitForMails(h, TEST_EMAIL, 'reset-password', EMAIL_SEND_MAX + 1);

    // Then
    expect(response.status).toBe(200);
    expect(resetMails(h)).toBe(EMAIL_SEND_MAX + 1);
  });

  it.each([
    ['another case', 'ADA@EXAMPLE.COM'],
    ['spaces around it', `  ${TEST_EMAIL}  `],
  ])(
    'POST /api/auth/request-password-reset with the address in %s shares the counter',
    async (_name, variant) => {
      // Given
      const h = await twoAccounts();
      await useAllSlots(h);

      // When
      const response = await requestReset(h, variant);

      // Then
      expect(response.status).toBe(200);
      expect(resetMails(h)).toBe(EMAIL_SEND_MAX);
    },
  );

  it('POST /api/auth/request-password-reset for another email after three for the first is handled normally', async () => {
    // Given
    const h = await twoAccounts();
    await useAllSlots(h);

    // When
    const response = await requestReset(h, OTHER_EMAIL);
    await waitForMails(h, OTHER_EMAIL, 'reset-password', 1);

    // Then
    expect(response.status).toBe(200);
    expect(resetMails(h, OTHER_EMAIL)).toBe(1);
  });

  it('POST /api/auth/request-password-reset rejected for its Origin or body uses no slot', async () => {
    // Given
    const h = await twoAccounts();
    for (let index = 0; index < EMAIL_SEND_MAX + 1; index += 1) {
      expect(
        (await requestReset(h, TEST_EMAIL, { ...forwardedFor(nextIp()), origin: null })).status,
      ).toBe(403);
      expect((await requestReset(h, 'not-an-email')).status).toBe(400);
    }

    // When
    const response = await requestReset(h, TEST_EMAIL);
    await waitForMails(h, TEST_EMAIL, 'reset-password', 1);

    // Then
    expect(response.status).toBe(200);
    expect(resetMails(h)).toBe(1);
  });

  it('POST /api/auth/request-password-reset logs one email_send_limited line with only the route and no address', async () => {
    // Given
    const h = await twoAccounts();
    await useAllSlots(h);

    // When
    await requestReset(h, TEST_EMAIL);

    // Then
    const limited = h.lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry['msg'] === 'email_send_limited');
    expect(limited).toHaveLength(1);
    const { time, level, msg, requestId, ...rest } = limited[0] ?? {};
    expect(typeof time).toBe('string');
    expect([level, msg, typeof requestId]).toEqual(['info', 'email_send_limited', 'string']);
    expect(rest).toEqual({ route: 'request-password-reset' });
  });

  it('POST /api/auth/request-password-reset answers four requests for a known and an unknown email alike', async () => {
    // Given
    const h = await twoAccounts();
    const answers = async (email: string) => {
      const collected: { status: number; text: string; headers: [string, string][] }[] = [];
      for (let index = 0; index < EMAIL_SEND_MAX + 1; index += 1) {
        const response = await requestReset(h, email);
        collected.push({
          status: response.status,
          text: await response.text(),
          headers: headersWithoutVolatile(response),
        });
      }
      return collected;
    };

    // When
    const known = await answers(TEST_EMAIL);
    const unknown = await answers(UNKNOWN_EMAIL);

    // Then
    expect(known.map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
    expect(unknown).toEqual(known);
    expect(resetMails(h)).toBe(EMAIL_SEND_MAX);
    expect(resetMails(h, UNKNOWN_EMAIL)).toBe(0);
  });

  it('POST /api/auth/request-password-reset refused by the email limit does not count against the IP limit', async () => {
    // Given
    const h = await twoAccounts();
    await useAllSlots(h);
    for (let index = 0; index < EMAIL_MAIL_RATE_RULE.max + 1; index += 1) {
      await requestReset(h, TEST_EMAIL, forwardedFor(IP_A));
    }

    // When
    const response = await requestReset(h, OTHER_EMAIL, forwardedFor(IP_A));
    await waitForMails(h, OTHER_EMAIL, 'reset-password', 1);

    // Then
    expect(response.status).toBe(200);
    expect(resetMails(h, OTHER_EMAIL)).toBe(1);
  });
});

describe('reset requests are limited to 3 per minute per IP (AC-004)', () => {
  async function exhaustIp(h: AuthHarness, ip: string): Promise<number[]> {
    const statuses: number[] = [];
    for (const email of [UNKNOWN_EMAIL, OTHER_EMAIL, 'third@example.com']) {
      statuses.push((await requestReset(h, email, forwardedFor(ip))).status);
    }
    return statuses;
  }

  it('POST /api/auth/request-password-reset as the fourth request from one IP returns 429 rate_limited with a whole-second Retry-After and mails nothing', async () => {
    // Given
    const h = await twoAccounts();
    const statuses = await exhaustIp(h, IP_A);
    await waitForMails(h, OTHER_EMAIL, 'reset-password', 1);

    // When
    const response = await requestReset(h, TEST_EMAIL, forwardedFor(IP_A));
    await flush();

    // Then
    expect(statuses).toEqual([200, 200, 200]);
    expect(response.status).toBe(429);
    expect(ApiError.parse(await response.json()).error.code).toBe('rate_limited');
    expectRetryAfterWithin(response, EMAIL_MAIL_RATE_RULE.window);
    expect(resetMails(h)).toBe(0);
  });

  it('POST /api/auth/request-password-reset from another IP after one IP is limited returns 200 {} and mails the account', async () => {
    // Given
    const h = await twoAccounts();
    await exhaustIp(h, IP_A);

    // When
    const response = await requestReset(h, TEST_EMAIL, forwardedFor(IP_B));
    await waitForMails(h, TEST_EMAIL, 'reset-password', 1);

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(resetMails(h)).toBe(1);
  });

  it('POST /api/auth/request-password-reset with both limits reached answers 200 {} from the email limit and mails nothing', async () => {
    // Given
    const h = await twoAccounts();
    for (let index = 0; index < EMAIL_SEND_MAX; index += 1) {
      await requestReset(h, TEST_EMAIL, forwardedFor(IP_A));
    }
    await waitForMails(h, TEST_EMAIL, 'reset-password', EMAIL_SEND_MAX);
    const calls = h.libraryCalls;

    // When
    const response = await requestReset(h, TEST_EMAIL, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(h.libraryCalls).toBe(calls);
    expect(resetMails(h)).toBe(EMAIL_SEND_MAX);
  });

  it('POST /api/auth/request-password-reset for a different email from the same limited IP still answers 429', async () => {
    // Given
    const h = await twoAccounts();
    for (let index = 0; index < EMAIL_SEND_MAX; index += 1) {
      await requestReset(h, TEST_EMAIL, forwardedFor(IP_A));
    }

    // When
    const response = await requestReset(h, OTHER_EMAIL, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(429);
  });
});

describe('reset submissions are limited to 5 per minute per IP (AC-014)', () => {
  // The default harness stub answers every password as not breached; calls are recorded.
  const hibp = { enabled: true };

  async function exhaust(h: AuthHarness, ip: string): Promise<number[]> {
    const statuses: number[] = [];
    for (let index = 0; index < RESET_PASSWORD_RATE_RULE.max; index += 1) {
      statuses.push((await resetFrom(h, ip, `unknown-token-${index}`)).status);
    }
    return statuses;
  }

  async function adaWithToken() {
    const h = harness({ hibp });
    const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
    const token = await requestResetToken(h, TEST_EMAIL, forwardedFor(nextIp()));
    return { h, cookie, token };
  }

  it('POST /api/auth/reset-password as the sixth call from one IP returns 429 rate_limited with a whole-second Retry-After', async () => {
    // Given
    const { h } = await adaWithToken();
    const statuses = await exhaust(h, IP_A);

    // When
    const response = await resetFrom(h, IP_A, 'unknown-token-6');

    // Then
    expect(statuses).toEqual([400, 400, 400, 400, 400]);
    expect(response.status).toBe(429);
    expect(ApiError.parse(await response.json()).error.code).toBe('rate_limited');
    expectRetryAfterWithin(response, RESET_PASSWORD_RATE_RULE.window);
  });

  it('POST /api/auth/reset-password as the sixth call answers 429 before the password policy and the breach lookup run', async () => {
    // Given
    const { h } = await adaWithToken();
    const beforeFive = h.hibpCalls.length;
    await exhaust(h, IP_A);
    const lookups = h.hibpCalls.length;

    // When
    const response = await resetFrom(h, IP_A, 'unknown-token-6', NEW_PASSWORD);

    // Then
    expect(lookups - beforeFive).toBe(RESET_PASSWORD_RATE_RULE.max);
    expect(response.status).toBe(429);
    expect(h.hibpCalls).toHaveLength(lookups);
  });

  it('POST /api/auth/reset-password as the sixth call with a valid token changes no password and no session and keeps the token', async () => {
    // Given
    const { h, token, cookie } = await adaWithToken();
    await exhaust(h, IP_A);

    // When
    const response = await resetFrom(h, IP_A, token);

    // Then
    expect(response.status).toBe(429);
    expect((await h.signIn(TEST_EMAIL, TEST_PASSWORD, forwardedFor(nextIp()))).status).toBe(200);
    expect((await meOf(h, cookie)).status).toBe(200);
    expect((await resetFrom(h, IP_B, token)).status).toBe(200);
  });

  it('POST /api/auth/reset-password from another IP with a valid token and an acceptable password returns 200 {}', async () => {
    // Given
    const { h, token } = await adaWithToken();
    await exhaust(h, IP_A);

    // When
    const response = await resetFrom(h, IP_B, token);

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect((await h.signIn(TEST_EMAIL, NEW_PASSWORD, forwardedFor(nextIp()))).status).toBe(200);
  });

  it('POST /api/auth/reset-password as the fifth call from one IP is still answered by the route, not the limiter', async () => {
    // Given
    const { h, token } = await adaWithToken();
    for (let index = 0; index < RESET_PASSWORD_RATE_RULE.max - 1; index += 1) {
      await resetFrom(h, IP_A, `unknown-token-${index}`);
    }

    // When
    const response = await resetFrom(h, IP_A, token);

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/reset-password after the window passed is answered by the route again', async () => {
    // Given
    const { h } = await adaWithToken();
    await exhaust(h, IP_A);
    // The library limiter reads `Date.now`.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + (RESET_PASSWORD_RATE_RULE.window + 1) * 1000);

    // When
    const response = await resetFrom(h, IP_A, 'unknown-token-after');

    // Then
    expect(response.status).toBe(400);
  });

  it('GET /api/auth/reset-password/:token from a limited IP is not limited by the submission rule', async () => {
    // Given
    const { h, token } = await adaWithToken();
    await exhaust(h, IP_A);

    // When
    const response = await h.send(
      `${RESET_PASSWORD_PATH}/${token}?${LINK_QUERY}`,
      forwardedFor(IP_A),
    );

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`/reset-password?token=${token}`);
  });

  it('POST /api/auth/reset-password limited for one IP leaves the request route of that IP alone', async () => {
    // Given
    const { h } = await adaWithToken();
    await exhaust(h, IP_A);

    // When
    const response = await requestReset(h, UNKNOWN_EMAIL, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/reset-password with a policy-rejected password counts as one of the five calls', async () => {
    // Given
    const { h } = await adaWithToken();
    for (let index = 0; index < RESET_PASSWORD_RATE_RULE.max; index += 1) {
      await resetFrom(h, IP_A, 'unknown-token', COMMON_ENTRY);
    }

    // When
    const response = await resetFrom(h, IP_A, 'unknown-token', SECOND_PASSWORD);

    // Then
    expect(response.status).toBe(429);
  });
});
