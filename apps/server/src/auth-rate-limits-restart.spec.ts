import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerType } from '@hono/node-server';
import { ApiError } from '@synapse/shared';
import { EMAIL_SEND_MAX, SIGN_IN_RATE_RULE, SIGN_IN_MAX_FAILURES } from './auth/limits.js';
import { startServer } from './server.js';
import {
  RESEND_PATH,
  SIGN_IN_PATH,
  TEST_EMAIL,
  TEST_HOST,
  TEST_IP,
  TEST_AUTH_SECRET,
  TEST_PASSWORD,
  WRONG_PASSWORD,
  closeServer,
  createAuthHarness,
  createFileTestDatabase,
  createIpSource,
  forwardedFor,
  freePort,
  resendBody,
  trackHarnesses,
  type AuthHarness,
} from './test-support.js';

function expectRetryAfterWithin(response: Response, windowSeconds = SIGN_IN_RATE_RULE.window) {
  const header = response.headers.get('Retry-After');
  expect(header).toMatch(/^\d+$/);
  expect(Number(header)).toBeGreaterThanOrEqual(1);
  expect(Number(header)).toBeLessThanOrEqual(windowSeconds);
}

const IP_A = TEST_IP;
const SIGN_IN_KEY = `${IP_A}|/sign-in/email`;

let tempDir: string | undefined;
const openFiles: { close: () => unknown }[] = [];

// AC-012: no email, IP or limiter key in any line or body.
const track = trackHarnesses([TEST_EMAIL, IP_A, WRONG_PASSWORD]);

afterEach(() => {
  for (const file of openFiles.splice(0)) file.close();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

/** A process start on the file: fresh app, fresh in-memory limiters, the same database file. */
function startOn(file: string): AuthHarness {
  const database = createFileTestDatabase(file);
  openFiles.push(database.sqlite);
  return track(createAuthHarness({ limits: 'on', database }));
}

function newDatabaseFile(): string {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-rate-limits-'));
  return path.join(tempDir, 'restart.db');
}

const stop = (h: AuthHarness): void => {
  h.sqlite.close();
};

describe('per-IP counts survive a restart (AC-004)', () => {
  it('POST /api/auth/sign-in/email as the sixth request within a minute across a restart returns 429 with Retry-After (AC-004)', async () => {
    // Given
    const file = newDatabaseFile();
    const first = startOn(file);
    for (let index = 0; index < SIGN_IN_RATE_RULE.max; index += 1) {
      await first.signIn(TEST_EMAIL, WRONG_PASSWORD, forwardedFor(IP_A));
    }
    stop(first);

    // When
    const second = startOn(file);
    const response = await second.signIn(TEST_EMAIL, WRONG_PASSWORD, forwardedFor(IP_A));

    // Then
    expect(response.status).toBe(429);
    expect(ApiError.parse(await response.json()).error.code).toBe('rate_limited');
    expectRetryAfterWithin(response);
  });

  it('auth_rate_limits holds one row keyed by IP and path with count 5 after the restart, so the adapter stores the library counts (AC-004)', async () => {
    // Given
    const file = newDatabaseFile();
    const first = startOn(file);
    for (let index = 0; index < SIGN_IN_RATE_RULE.max; index += 1) {
      await first.signIn(TEST_EMAIL, WRONG_PASSWORD, forwardedFor(IP_A));
    }
    stop(first);
    const second = startOn(file);

    // When
    await second.signIn(TEST_EMAIL, WRONG_PASSWORD, forwardedFor(IP_A));
    const rows = second.queryAll<{ key: string; count: number }>(
      'SELECT key, count FROM auth_rate_limits',
    );

    // Then
    expect(rows).toEqual([{ key: SIGN_IN_KEY, count: SIGN_IN_RATE_RULE.max }]);
  });

  it('POST /api/auth/sign-in/email after a restart starts the sign-in throttle from zero (AC-004)', async () => {
    // Given
    const file = newDatabaseFile();
    const nextIp = createIpSource();
    const first = startOn(file);
    await first.createVerifiedUser();
    for (let index = 0; index < SIGN_IN_MAX_FAILURES; index += 1) {
      await first.signIn(TEST_EMAIL, WRONG_PASSWORD, forwardedFor(nextIp()));
    }
    const locked = await first.signIn(TEST_EMAIL, TEST_PASSWORD, forwardedFor(nextIp()));
    stop(first);

    // When
    const second = startOn(file);
    const response = await second.signIn(TEST_EMAIL, TEST_PASSWORD, forwardedFor(nextIp()));

    // Then
    expect(second.signInThrottle.size).toBe(0);
    expect(locked.status).toBe(401);
    expect(response.status).toBe(200);
  });

  it('POST /api/auth/send-verification-email after a restart starts the email limiter from zero (AC-004)', async () => {
    // Given
    const file = newDatabaseFile();
    const nextIp = createIpSource();
    const first = startOn(file);
    await first.signUp({}, forwardedFor(nextIp()));
    const body = resendBody(TEST_EMAIL);
    for (let index = 0; index < EMAIL_SEND_MAX; index += 1) {
      await first.post(RESEND_PATH, body, forwardedFor(nextIp()));
    }
    const refused = await first.post(RESEND_PATH, body, forwardedFor(nextIp()));
    const mailsBeforeRestart = first.mailsOf(TEST_EMAIL, 'verify-email').length;
    stop(first);

    // When
    const second = startOn(file);
    const response = await second.post(RESEND_PATH, body, forwardedFor(nextIp()));

    // Then
    expect(refused.status).toBe(200);
    // The sign-up mail plus the allowed resends; the refused one sent none.
    expect(mailsBeforeRestart).toBe(1 + EMAIL_SEND_MAX);
    expect(response.status).toBe(200);
    expect(second.emailSendLimiter.size).toBe(1);
    expect(second.mailsOf(TEST_EMAIL, 'verify-email')).toHaveLength(1);
  });
});

describe('rate limits through the real server start (AC-013)', () => {
  it('startServer with no switch for the limits answers the sixth sign-in from one IP with 429 and Retry-After (AC-013)', async () => {
    // Given
    const port = await freePort();
    const origin = `http://${TEST_HOST}:${port}`;
    const dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-restart-data-'));
    const env = {
      NODE_ENV: 'test',
      PORT: String(port),
      HOST: TEST_HOST,
      PUBLIC_ORIGIN: origin,
      STATIC_DIR: 'static-test',
      DB_PATH: ':memory:',
      DATA_DIR: dataDir,
      AUTH_SECRET: TEST_AUTH_SECRET,
      MAIL_TRANSPORT: 'outbox',
    };
    const server: ServerType = await startServer({ env, write: () => undefined });
    const signIn = (): Promise<Response> =>
      fetch(`${origin}${SIGN_IN_PATH}`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Forwarded-For': IP_A },
        body: JSON.stringify({ email: TEST_EMAIL, password: WRONG_PASSWORD }),
      });

    try {
      // When
      const responses: Response[] = [];
      for (let index = 0; index <= SIGN_IN_RATE_RULE.max; index += 1) {
        responses.push(await signIn());
      }

      // Then
      const limited = responses.at(-1);
      expect(responses.map((response) => response.status)).toEqual([
        ...Array(SIGN_IN_RATE_RULE.max).fill(401),
        429,
      ]);
      expectRetryAfterWithin(limited as Response);
    } finally {
      await closeServer(server as Server);
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
