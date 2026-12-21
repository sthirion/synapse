import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import { EMAIL_SEND_MAX, EMAIL_SEND_WINDOW_MS } from './auth/limits.js';
import {
  CHANGE_EMAIL_PATH,
  CHANGE_PASSWORD_PATH,
  DELETE_USER_PATH,
  NEW_EMAIL,
  NEW_PASSWORD,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  TEST_EMAIL,
  TEST_PASSWORD,
  TEST_START as START,
  WRONG_PASSWORD,
  adaWithSession as adaWithSessionIn,
  changeEmailBody,
  changeEmailLinkOf,
  changePasswordBody,
  createIpSource,
  forwardedFor,
  logEntries,
  rowCountsOf,
  settleMails,
  trackHarnesses,
  waitForMails,
  withCookie,
  type AuthHarness,
} from './test-support.js';

const FREE_EMAILS = ['free.one@example.com', 'free.two@example.com', 'free.three@example.com'];
const MORE_FREE = ['free.four@example.com', 'free.five@example.com'];

let clock = START;
let nextIp = createIpSource();

// AC-016: no address, password or IP in any log line or body of any test here.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  NEW_EMAIL,
  ...FREE_EMAILS,
  ...MORE_FREE,
  TEST_PASSWORD,
  WRONG_PASSWORD,
  NEW_PASSWORD,
  OTHER_PASSWORD,
]);

afterEach(() => {
  clock = START;
  nextIp = createIpSource();
});

const adaWithSession = () => adaWithSessionIn(track, { limits: 'on', now: () => clock });

const fromIp = (cookie: string, ip: string = nextIp()) => withCookie(cookie, forwardedFor(ip));

const changeEmail = (h: AuthHarness, cookie: string, newEmail: string, ip?: string) =>
  h.post(CHANGE_EMAIL_PATH, changeEmailBody(newEmail), fromIp(cookie, ip));

function expectRetryAfter(response: Response): void {
  const header = response.headers.get('Retry-After');
  expect(header).toMatch(/^\d+$/);
  expect(Number(header)).toBeGreaterThanOrEqual(1);
  expect(Number(header)).toBeLessThanOrEqual(60);
}

async function expectRateLimited(response: Response): Promise<void> {
  expect(response.status).toBe(429);
  expect(ApiError.parse(await response.json()).error.code).toBe('rate_limited');
  expectRetryAfter(response);
}

const approveMails = (h: AuthHarness) => h.mailsOf(TEST_EMAIL, 'change-email-approve');

describe('per-IP limits of the account routes (AC-015)', () => {
  it('POST /api/auth/change-email as the fourth request from one IP within 60 s returns 429 rate_limited with Retry-After', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const ip = nextIp();
    for (const email of FREE_EMAILS) {
      expect((await changeEmail(h, cookie, email, ip)).status).toBe(200);
    }

    // When
    const response = await changeEmail(h, cookie, MORE_FREE[0] ?? '', ip);

    // Then
    await expectRateLimited(response);
  });

  it('POST /api/auth/change-email from another IP is not limited by the first one', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const ip = nextIp();
    for (const email of FREE_EMAILS) await changeEmail(h, cookie, email, ip);
    await changeEmail(h, cookie, MORE_FREE[0] ?? '', ip);

    // When
    const response = await changeEmail(h, cookie, MORE_FREE[1] ?? '');

    // Then
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/change-password as the sixth request from one IP within 60 s returns 429 rate_limited with Retry-After', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const ip = nextIp();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await h.post(
        CHANGE_PASSWORD_PATH,
        changePasswordBody(WRONG_PASSWORD),
        fromIp(cookie, ip),
      );
      expect(wrong.status).toBe(400);
    }

    // When
    const response = await h.post(
      CHANGE_PASSWORD_PATH,
      changePasswordBody(TEST_PASSWORD),
      fromIp(cookie, ip),
    );

    // Then
    await expectRateLimited(response);
    expect((await h.signIn(TEST_EMAIL, TEST_PASSWORD, forwardedFor(nextIp()))).status).toBe(200);
  });

  it('POST /api/auth/change-password as the fifth request from one IP is still answered', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const ip = nextIp();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await h.post(CHANGE_PASSWORD_PATH, changePasswordBody(WRONG_PASSWORD), fromIp(cookie, ip));
    }

    // When
    const response = await h.post(
      CHANGE_PASSWORD_PATH,
      changePasswordBody(WRONG_PASSWORD),
      fromIp(cookie, ip),
    );

    // Then
    expect(response.status).toBe(400);
  });

  it('POST /api/auth/delete-user as the sixth request from one IP within 60 s returns 429 and the correct password deletes nothing', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const ip = nextIp();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await h.post(
        DELETE_USER_PATH,
        { password: WRONG_PASSWORD },
        fromIp(cookie, ip),
      );
      expect(wrong.status).toBe(400);
    }

    // When
    const response = await h.post(
      DELETE_USER_PATH,
      { password: TEST_PASSWORD },
      fromIp(cookie, ip),
    );

    // Then
    await expectRateLimited(response);
    expect(rowCountsOf(h)).toEqual({ users: 1, sessions: 1, identities: 1 });
  });

  it('requests refused before the library (bad body) use no slot of the per-IP limit', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const ip = nextIp();
    for (let attempt = 0; attempt < 6; attempt += 1) {
      expect((await h.post(DELETE_USER_PATH, {}, fromIp(cookie, ip))).status).toBe(400);
    }

    // When
    const response = await h.post(
      DELETE_USER_PATH,
      { password: WRONG_PASSWORD },
      fromIp(cookie, ip),
    );

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('invalid_current_password');
  });
});

describe('per-recipient limit of change-email mails (AC-015)', () => {
  async function useAllApproveSlots(h: AuthHarness, cookie: string): Promise<void> {
    for (const email of FREE_EMAILS) {
      expect((await changeEmail(h, cookie, email)).status).toBe(200);
    }
    await waitForMails(h, TEST_EMAIL, 'change-email-approve', EMAIL_SEND_MAX);
  }

  it('POST /api/auth/change-email as the fourth request to one current address returns 200 {} and mails nothing', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await useAllApproveSlots(h, cookie);

    // When
    const response = await changeEmail(h, cookie, MORE_FREE[0] ?? '');
    await settleMails();

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(approveMails(h)).toHaveLength(EMAIL_SEND_MAX);
    expect(h.mailsOf(MORE_FREE[0] ?? '')).toEqual([]);
  });

  it('logs one email_send_limited line with the route, the request id of the response and no address', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await useAllApproveSlots(h, cookie);

    // When
    const response = await changeEmail(h, cookie, MORE_FREE[0] ?? '');
    await settleMails();

    // Then
    const limited = logEntries(h, 'email_send_limited');
    expect(limited).toHaveLength(1);
    const { time, level, msg, requestId, ...rest } = limited[0] ?? {};
    expect(typeof time).toBe('string');
    expect([level, msg]).toEqual(['info', 'email_send_limited']);
    expect(rest).toEqual({ route: 'change-email' });
    expect(requestId).toBe(response.headers.get('X-Request-Id'));
  });

  it('allows a mail again once the oldest one is 60 minutes old', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await useAllApproveSlots(h, cookie);
    clock = START + EMAIL_SEND_WINDOW_MS;

    // When
    const response = await changeEmail(h, cookie, MORE_FREE[0] ?? '');
    await waitForMails(h, TEST_EMAIL, 'change-email-approve', EMAIL_SEND_MAX + 1);

    // Then
    expect(response.status).toBe(200);
    expect(approveMails(h)).toHaveLength(EMAIL_SEND_MAX + 1);
  });

  it('still refuses 1 ms before the window ends', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await useAllApproveSlots(h, cookie);
    clock = START + EMAIL_SEND_WINDOW_MS - 1;

    // When
    await changeEmail(h, cookie, MORE_FREE[0] ?? '');
    await settleMails();

    // Then
    expect(approveMails(h)).toHaveLength(EMAIL_SEND_MAX);
  });

  it('answers a limited request exactly like an unlimited one', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const first = await changeEmail(h, cookie, FREE_EMAILS[0] ?? '');
    for (const email of FREE_EMAILS.slice(1)) await changeEmail(h, cookie, email);

    // When
    const limited = await changeEmail(h, cookie, MORE_FREE[0] ?? '');

    // Then
    expect(await limited.text()).toBe(await first.text());
    expect(limited.status).toBe(first.status);
  });

  it('a taken address or a bad request uses no slot of the current address', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
    for (let attempt = 0; attempt < EMAIL_SEND_MAX + 1; attempt += 1) {
      await changeEmail(h, cookie, OTHER_EMAIL);
      await changeEmail(h, cookie, 'not-an-email');
      await changeEmail(h, cookie, TEST_EMAIL);
    }

    // When
    const response = await changeEmail(h, cookie, FREE_EMAILS[0] ?? '');
    await waitForMails(h, TEST_EMAIL, 'change-email-approve', 1);

    // Then
    expect(response.status).toBe(200);
    expect(approveMails(h)).toHaveLength(1);
  });

  it('counts the verify mails against the new address: the fourth replay of the approve link mails nothing and logs the request id', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    expect((await changeEmail(h, cookie, NEW_EMAIL)).status).toBe(200);
    await waitForMails(h, TEST_EMAIL, 'change-email-approve', 1);
    const { path } = changeEmailLinkOf(h, TEST_EMAIL, 'change-email-approve');
    for (let replay = 0; replay < EMAIL_SEND_MAX; replay += 1) {
      expect((await h.get(path)).status).toBe(302);
    }
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', EMAIL_SEND_MAX);

    // When
    const response = await h.get(path);
    await settleMails();

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/account?email=approved');
    expect(h.mailsOf(NEW_EMAIL, 'change-email-verify')).toHaveLength(EMAIL_SEND_MAX);
    const [line] = logEntries(h, 'email_send_limited');
    expect(line).toMatchObject({
      route: 'change-email',
      requestId: response.headers.get('X-Request-Id'),
    });
    expect(logEntries(h, 'email_send_limited')).toHaveLength(1);
  });
});
