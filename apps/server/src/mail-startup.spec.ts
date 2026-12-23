import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { Server as NetServer } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerType } from '@hono/node-server';
import { main } from './main.js';
import { startServer } from './server.js';
import { SIGN_UP_PATH, TEST_EMAIL, TEST_NAME, TEST_PASSWORD, freePort } from './test-support.js';

const HOST = '127.0.0.1';

// Distinctive fake values: none of them may reach a log line.
const PASSWORD = 'pw-Zk93-distinct';
const USER = 'user-Qx71-distinct';
const BAD_HOST = 'bad-host-Rt42!';
const BAD_FROM = 'Ada <not-an-address-Wm55>';
const BAD_PORT = '70000-Lp08';
const GOOD_HOST = 'smtp-Hv27.example.com';
const GOOD_FROM = 'Synapse <noreply-Jd64@example.com>';
const AUTH_SECRET = 'startup-secret-Vn58-0123456789-abcdefgh';

const MAIL_VARIABLES = [
  'MAIL_TRANSPORT',
  'MAIL_FROM',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASSWORD',
];

const smtpEnv: Record<string, string> = {
  MAIL_TRANSPORT: 'smtp',
  MAIL_FROM: GOOD_FROM,
  SMTP_HOST: GOOD_HOST,
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: USER,
  SMTP_PASSWORD: PASSWORD,
};

const FORBIDDEN_VALUES = [
  AUTH_SECRET,
  PASSWORD,
  USER,
  GOOD_HOST,
  GOOD_FROM,
  BAD_HOST,
  BAD_FROM,
  BAD_PORT,
];

interface StartupResult {
  lines: string[];
  codes: number[];
  listen: ReturnType<typeof vi.spyOn>;
}

async function startThroughMain(env: Record<string, string>): Promise<StartupResult> {
  const port = await freePort();
  const lines: string[] = [];
  const codes: number[] = [];
  // The spy goes on after the port probe, so only the HTTP server's listen call can show up.
  const listen = vi.spyOn(NetServer.prototype, 'listen');

  await main({
    env: {
      PORT: String(port),
      HOST,
      STATIC_DIR: 'static-test',
      DB_PATH: ':memory:',
      DATA_DIR: dataDir,
      ...env,
    },
    write: (line) => lines.push(line),
    setExitCode: (code) => codes.push(code),
  });

  return { lines, codes, listen };
}

function expectStartupFailure(result: StartupResult, variables: string[]): void {
  expect(result.codes).toEqual([1]);
  expect(result.listen).not.toHaveBeenCalled();
  expect(result.lines).toHaveLength(1);
  const line = JSON.parse(result.lines[0] ?? '') as {
    level: string;
    msg: string;
    variables: string[];
    error: { message: string };
  };
  expect(line).toMatchObject({ level: 'error', msg: 'startup_failed' });
  expect(line.variables).toEqual(variables);
  for (const name of variables) expect(line.error.message).toContain(name);
  for (const value of FORBIDDEN_VALUES) expect(result.lines.join('')).not.toContain(value);
  expect(result.lines.join('')).not.toContain('server_started');
}

// Its own DATA_DIR: nothing may be written under apps/server/data.
const dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-mail-startup-'));

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

describe('mail configuration startup failures through main (AC-013)', () => {
  it('main with an invalid MAIL_TRANSPORT in development fails naming MAIL_TRANSPORT and not the value', async () => {
    // Given
    const env = { NODE_ENV: 'development', MAIL_TRANSPORT: 'sendgrid' };

    // When
    const result = await startThroughMain(env);

    // Then
    expectStartupFailure(result, ['MAIL_TRANSPORT']);
    expect(result.lines.join('')).not.toContain('sendgrid');
  });

  it('main in production without MAIL_TRANSPORT fails naming MAIL_TRANSPORT', async () => {
    // Given
    const env = { NODE_ENV: 'production', AUTH_SECRET, DATA_DIR: '/srv/data' };

    // When
    const result = await startThroughMain(env);

    // Then
    expectStartupFailure(result, ['MAIL_TRANSPORT']);
  });

  it('main in production with the outbox transport fails naming MAIL_TRANSPORT', async () => {
    // Given
    const env = {
      NODE_ENV: 'production',
      AUTH_SECRET,
      DATA_DIR: '/srv/data',
      MAIL_TRANSPORT: 'outbox',
    };

    // When
    const result = await startThroughMain(env);

    // Then
    expectStartupFailure(result, ['MAIL_TRANSPORT']);
  });

  it.each(['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'])(
    'main with smtp and %s missing fails naming only that variable',
    async (name) => {
      // Given
      const env = { NODE_ENV: 'production', AUTH_SECRET, DATA_DIR: '/srv/data', ...smtpEnv };
      delete (env as Record<string, string | undefined>)[name];

      // When
      const result = await startThroughMain(env);

      // Then
      expectStartupFailure(result, [name]);
    },
  );

  it.each([
    ['SMTP_HOST', BAD_HOST],
    ['SMTP_PORT', BAD_PORT],
    ['SMTP_SECURE', 'maybe-Yb19'],
    ['MAIL_FROM', BAD_FROM],
  ])('main with smtp and an invalid %s fails naming only that variable', async (name, value) => {
    // Given
    const env = { ...smtpEnv, [name]: value };

    // When
    const result = await startThroughMain(env);

    // Then
    expectStartupFailure(result, [name]);
    expect(result.lines.join('')).not.toContain(value);
  });

  it('main with several invalid smtp variables names every one and logs no value', async () => {
    // Given
    const env = {
      NODE_ENV: 'production',
      AUTH_SECRET,
      DATA_DIR: '/srv/data',
      ...smtpEnv,
      SMTP_HOST: BAD_HOST,
      SMTP_PORT: BAD_PORT,
      SMTP_SECURE: 'true',
      MAIL_FROM: BAD_FROM,
    };

    // When
    const result = await startThroughMain(env);

    // Then
    expectStartupFailure(result, ['MAIL_FROM', 'SMTP_HOST', 'SMTP_PORT']);
  });

  it.each(['smtp', 'outbox'])(
    'main with the %s transport and an invalid MAIL_FROM fails naming MAIL_FROM',
    async (transport) => {
      // Given
      const env = { ...smtpEnv, MAIL_TRANSPORT: transport, MAIL_FROM: BAD_FROM };

      // When
      const result = await startThroughMain(env);

      // Then
      expectStartupFailure(result, ['MAIL_FROM']);
    },
  );

  it('startServer with a complete smtp configuration starts and logs no mail setting value', async () => {
    // Given
    const port = await freePort();
    const lines: string[] = [];
    const env = {
      PORT: String(port),
      HOST,
      STATIC_DIR: 'static-test',
      DB_PATH: ':memory:',
      DATA_DIR: dataDir,
      LOG_LEVEL: 'debug',
      ...smtpEnv,
    };

    // When
    const server: ServerType = await startServer({ env, write: (line) => lines.push(line) });
    await new Promise<void>((resolve, reject) => {
      (server as Server).close((error) => (error ? reject(error) : resolve()));
      (server as Server).closeAllConnections();
    });

    // Then
    expect(lines.join('')).toContain('server_started');
    for (const value of [PASSWORD, USER, GOOD_HOST, GOOD_FROM]) {
      expect(lines.join('')).not.toContain(value);
    }
  });
});

describe('AUTH_SECRET and the shared outbox through the real server (AC-015, AC-018)', () => {
  it('main in production with valid smtp settings and no AUTH_SECRET fails naming AUTH_SECRET and never listens (AC-015)', async () => {
    // Given
    const env = { NODE_ENV: 'production', DATA_DIR: '/srv/data', ...smtpEnv };

    // When
    const result = await startThroughMain(env);

    // Then
    expectStartupFailure(result, ['AUTH_SECRET']);
  });

  it('startServer with the outbox transport serves the verify-email message of an HTTP sign-up on /api/dev/outbox (AC-018)', async () => {
    // Given
    const port = await freePort();
    const origin = `http://${HOST}:${port}`;
    const env = {
      NODE_ENV: 'test',
      PORT: String(port),
      HOST,
      PUBLIC_ORIGIN: origin,
      STATIC_DIR: 'static-test',
      DB_PATH: ':memory:',
      DATA_DIR: dataDir,
      AUTH_SECRET,
      MAIL_TRANSPORT: 'outbox',
    };
    const server: ServerType = await startServer({ env, write: () => undefined });

    try {
      // When
      const signUp = await fetch(`${origin}${SIGN_UP_PATH}`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: TEST_EMAIL,
          password: TEST_PASSWORD,
          name: TEST_NAME,
          callbackURL: '/verify-email',
        }),
      });

      // Then
      expect(signUp.status).toBe(200);
      await vi.waitFor(async () => {
        const outbox = await fetch(`${origin}/api/dev/outbox?to=${encodeURIComponent(TEST_EMAIL)}`);
        expect(outbox.status).toBe(200);
        const text = await outbox.text();
        expect(text).toContain('verify-email');
        expect(text).toContain('/api/auth/verify-email?token=');
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        (server as Server).close((error) => (error ? reject(error) : resolve()));
        (server as Server).closeAllConnections();
      });
    }
  });
});

describe('.env.example mail variables (AC-013)', () => {
  const example = readFileSync(
    fileURLToPath(new URL('../../../.env.example', import.meta.url)),
    'utf8',
  );

  it.each(MAIL_VARIABLES)('lists %s without a value', (name) => {
    // Given
    const lines = example.split(/\r?\n/);

    // When
    const matching = lines.filter((line) => new RegExp(`^(#\\s*)?${name}=\\s*$`).test(line));

    // Then
    expect(matching).toHaveLength(1);
    expect(lines.filter((line) => new RegExp(`^${name}=\\S`).test(line))).toEqual([]);
  });
});
