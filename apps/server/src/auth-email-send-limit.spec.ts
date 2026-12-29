import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import { EMAIL_SEND_MAX, EMAIL_SEND_WINDOW_MS } from './auth/limits.js';
import {
  FULL_WIDTH_EMAIL,
  MINUTE_MS,
  OTHER_EMAIL,
  RESEND_PATH,
  TEST_EMAIL,
  TEST_PASSWORD,
  TEST_START as START,
  UNKNOWN_EMAIL,
  createAuthHarness,
  createIpSource,
  forwardedFor,
  headersWithoutVolatile,
  resendBody,
  settleMails,
  trackHarnesses,
  type AuthHarness,
  type PostExtra,
} from './test-support.js';

const FOREIGN_ORIGIN = 'http://evil.example';
const IP_OVER_LIMIT = '203.0.113.50';

let clock = START;
let nextIp = createIpSource();

// AC-012: no email in any form and no limiter key in any line or body.
const track = trackHarnesses([TEST_EMAIL, OTHER_EMAIL, UNKNOWN_EMAIL, FULL_WIDTH_EMAIL]);

function harness(): AuthHarness {
  return track(createAuthHarness({ limits: 'on', now: () => clock }));
}

afterEach(() => {
  clock = START;
  nextIp = createIpSource();
});

const resend = (h: AuthHarness, email: string, extra: PostExtra = forwardedFor(nextIp())) =>
  h.post(RESEND_PATH, resendBody(email), extra);

async function unverifiedHarness(): Promise<AuthHarness> {
  const h = harness();
  await h.signUp({}, forwardedFor(nextIp()));
  return h;
}

async function useAllSlots(h: AuthHarness, email = TEST_EMAIL): Promise<void> {
  for (let index = 0; index < EMAIL_SEND_MAX; index += 1) {
    expect((await resend(h, email)).status).toBe(200);
  }
}

const verifyMails = (h: AuthHarness, email = TEST_EMAIL) => h.mailsOf(email, 'verify-email').length;

describe('resend is limited to 3 per hour per target email, silently (AC-005)', () => {
  it('POST /api/auth/send-verification-email as the fourth request for one email in an hour returns 200 {} and sends no mail (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    await useAllSlots(h);
    const mailsBefore = verifyMails(h);

    // When
    const response = await resend(h, TEST_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(verifyMails(h)).toBe(mailsBefore);
  });

  it('POST /api/auth/send-verification-email mails twice, because the sign-up mail used the first slot (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    const mailsBefore = verifyMails(h);

    // When
    await useAllSlots(h);
    await resend(h, TEST_EMAIL);

    // Then
    expect(verifyMails(h) - mailsBefore).toBe(EMAIL_SEND_MAX - 1);
  });

  it('POST /api/auth/send-verification-email 3599999 ms after the first is still refused (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    await useAllSlots(h);
    const mailsBefore = verifyMails(h);
    clock = START + EMAIL_SEND_WINDOW_MS - 1;

    // When
    const response = await resend(h, TEST_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(verifyMails(h)).toBe(mailsBefore);
  });

  it('POST /api/auth/send-verification-email exactly 60 minutes after the first is allowed again (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    await useAllSlots(h);
    const mailsBefore = verifyMails(h);
    clock = START + EMAIL_SEND_WINDOW_MS;

    // When
    const response = await resend(h, TEST_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(verifyMails(h)).toBe(mailsBefore + 1);
  });

  it.each([
    ['another case', 'ADA@EXAMPLE.COM'],
    ['spaces around it', `  ${TEST_EMAIL}  `],
  ])(
    'POST /api/auth/send-verification-email with the address in %s shares the counter (AC-005)',
    async (_name, variant) => {
      // Given
      const h = await unverifiedHarness();
      await useAllSlots(h);
      const mailsBefore = verifyMails(h);

      // When
      const response = await resend(h, variant);

      // Then
      expect(response.status).toBe(200);
      expect(verifyMails(h)).toBe(mailsBefore);
    },
  );

  it('POST /api/auth/send-verification-email with a full-width address is answered by validation, never by a counter (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    await useAllSlots(h);
    const mailsBefore = verifyMails(h);

    // When
    const response = await resend(h, FULL_WIDTH_EMAIL);

    // Then
    // The shared email schema rejects non-ASCII addresses (400) before the limiter; the NFKC form
    // (`normalizeEmailKey`) is covered by the limiter unit tests.
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
    expect(verifyMails(h)).toBe(mailsBefore);
  });

  it('POST /api/auth/send-verification-email for another email after three for the first is allowed (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    await h.signUp({ email: OTHER_EMAIL }, forwardedFor(nextIp()));
    await useAllSlots(h);
    const otherBefore = verifyMails(h, OTHER_EMAIL);

    // When
    const response = await resend(h, OTHER_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(verifyMails(h, OTHER_EMAIL)).toBe(otherBefore + 1);
  });

  it('POST /api/auth/send-verification-email rejected for its Origin uses no slot (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    for (let index = 0; index < EMAIL_SEND_MAX + 1; index += 1) {
      const rejected = await resend(h, TEST_EMAIL, {
        ...forwardedFor(nextIp()),
        origin: FOREIGN_ORIGIN,
      });
      expect(rejected.status).toBe(403);
    }
    const mailsBefore = verifyMails(h);

    // When
    const response = await resend(h, TEST_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(verifyMails(h)).toBe(mailsBefore + 1);
  });

  it('POST /api/auth/send-verification-email with an invalid body uses no slot (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    for (let index = 0; index < EMAIL_SEND_MAX + 1; index += 1) {
      const invalid = await resend(h, 'not-an-email');
      expect(invalid.status).toBe(400);
    }
    const mailsBefore = verifyMails(h);

    // When
    const response = await resend(h, TEST_EMAIL);

    // Then
    expect(response.status).toBe(200);
    expect(verifyMails(h)).toBe(mailsBefore + 1);
  });

  it('POST /api/auth/send-verification-email refused by the email limiter consumes nothing, so the window ends 60 minutes after the first (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    await useAllSlots(h);
    clock = START + 30 * MINUTE_MS;
    await resend(h, TEST_EMAIL);
    await resend(h, TEST_EMAIL);
    clock = START + EMAIL_SEND_WINDOW_MS;
    const mailsBefore = verifyMails(h);

    // When
    const responses = [await resend(h, TEST_EMAIL), await resend(h, TEST_EMAIL)];

    // Then
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(verifyMails(h)).toBe(mailsBefore + 2);
  });

  it('POST /api/auth/send-verification-email answered 429 by the IP limit uses no email slot (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();
    const ip = IP_OVER_LIMIT;
    for (let index = 0; index < EMAIL_SEND_MAX; index += 1) {
      await resend(h, OTHER_EMAIL, forwardedFor(ip));
    }
    const limited: number[] = [];
    for (let index = 0; index < EMAIL_SEND_MAX; index += 1) {
      limited.push((await resend(h, TEST_EMAIL, forwardedFor(ip))).status);
    }
    const mailsBefore = verifyMails(h);

    // When
    const response = await resend(h, TEST_EMAIL);

    // Then
    expect(limited).toEqual(Array(EMAIL_SEND_MAX).fill(429));
    expect(response.status).toBe(200);
    expect(verifyMails(h)).toBe(mailsBefore + 1);
  });

  it('repeated unverified sign-ins mail no more than three times an hour (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();

    // When
    for (let index = 0; index < EMAIL_SEND_MAX + 2; index += 1) {
      await h.signIn(TEST_EMAIL, TEST_PASSWORD, forwardedFor(nextIp()));
    }
    await settleMails();

    // Then
    expect(verifyMails(h)).toBe(EMAIL_SEND_MAX);
  });

  it('repeated sign-ups with a known email send no more than three notices an hour (AC-005)', async () => {
    // Given
    const h = await unverifiedHarness();

    // When
    for (let index = 0; index < EMAIL_SEND_MAX + 2; index += 1) {
      await h.signUp({}, forwardedFor(nextIp()));
    }
    await settleMails();

    // Then
    expect(h.mailsOf(TEST_EMAIL, 'already-registered')).toHaveLength(EMAIL_SEND_MAX);
  });
});

describe('the email limit reveals nothing about the account (AC-006)', () => {
  async function fourAnswers(h: AuthHarness, email: string) {
    const answers: { status: number; text: string; headers: [string, string][] }[] = [];
    for (let index = 0; index < EMAIL_SEND_MAX + 1; index += 1) {
      const response = await resend(h, email);
      answers.push({
        status: response.status,
        text: await response.text(),
        headers: headersWithoutVolatile(response),
      });
    }
    return answers;
  }

  it('POST /api/auth/send-verification-email answers four requests for a known unverified account and an unknown email with equal status, body and headers (AC-006)', async () => {
    // Given
    const h = await unverifiedHarness();

    // When
    const known = await fourAnswers(h, TEST_EMAIL);
    const unknown = await fourAnswers(h, UNKNOWN_EMAIL);

    // Then
    expect(known.map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
    expect(unknown).toEqual(known);
  });

  it('POST /api/auth/send-verification-email mails the known account up to the limit and the unknown email never (AC-006)', async () => {
    // Given
    const h = await unverifiedHarness();
    const mailsBefore = verifyMails(h);

    // When
    await fourAnswers(h, TEST_EMAIL);
    await fourAnswers(h, UNKNOWN_EMAIL);

    // Then
    expect(verifyMails(h) - mailsBefore).toBe(EMAIL_SEND_MAX - 1);
    expect(verifyMails(h, UNKNOWN_EMAIL)).toBe(0);
  });

  it('POST /api/auth/send-verification-email answers a known verified account like an unknown email (AC-006)', async () => {
    // Given
    const h = harness();
    await h.createVerifiedUser();

    // When
    const verified = await fourAnswers(h, TEST_EMAIL);
    const unknown = await fourAnswers(h, UNKNOWN_EMAIL);

    // Then
    expect(verified).toEqual(unknown);
  });

  it('POST /api/auth/send-verification-email logs exactly one email_send_limited line with only the request id and the route (AC-012)', async () => {
    // Given
    const h = await unverifiedHarness();

    // When
    await useAllSlots(h);

    // Then
    const limited = h.lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry['msg'] === 'email_send_limited');
    expect(limited).toHaveLength(1);
    const entry: Record<string, unknown> = limited[0] ?? {};
    const { time, level, msg, requestId, ...rest } = entry;
    expect(typeof time).toBe('string');
    expect([level, msg]).toEqual(['info', 'email_send_limited']);
    expect(typeof requestId).toBe('string');
    expect(rest).toEqual({ route: 'send-verification-email' });
  });

  it('POST /api/auth/send-verification-email logs no email_send_limited line while slots remain (AC-012)', async () => {
    // Given
    const h = await unverifiedHarness();

    // When
    for (let index = 1; index < EMAIL_SEND_MAX; index += 1) await resend(h, TEST_EMAIL);

    // Then
    expect(h.lines.some((line) => line.includes('email_send_limited'))).toBe(false);
  });
});
