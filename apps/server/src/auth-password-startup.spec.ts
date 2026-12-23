import { mkdtempSync, rmSync } from 'node:fs';
import { Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerType } from '@hono/node-server';
import { main } from './main.js';
import { startServer } from './server.js';
import {
  PRODUCTION_SMTP_ENV,
  TEST_AUTH_SECRET,
  TEST_HOST,
  closeServer,
  freePort,
} from './test-support.js';

// Redirects only the read of the bundled common-password list to a file that does not exist.
const state = vi.hoisted(() => ({ missingList: false }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((path: Parameters<typeof actual.readFileSync>[0], ...rest: unknown[]) => {
    const target =
      state.missingList && String(path).endsWith('common-passwords.txt')
        ? new URL('./does-not-exist.txt', path as URL)
        : path;
    return (actual.readFileSync as (...args: unknown[]) => unknown)(target, ...rest);
  }) as typeof actual.readFileSync;
  return { ...actual, default: { ...actual, readFileSync }, readFileSync };
});

const HOST = TEST_HOST;
const started: ServerType[] = [];
const dataDirs: string[] = [];

/** Starts the server through `startServer` and closes it after the test, even when it fails. */
async function start(options: Parameters<typeof startServer>[0]): Promise<void> {
  const server = await startServer(options);
  started.push(server);
}

afterEach(async () => {
  state.missingList = false;
  vi.restoreAllMocks();
  for (const server of started.splice(0)) {
    if (server.listening) await closeServer(server as Server);
  }
  for (const dir of dataDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('bundled common-password list at startup (story 11 AC-012)', () => {
  it('main with the common-password list missing fails with startup_failed and never listens (AC-012)', async () => {
    // Given
    state.missingList = true;
    const port = await freePort();
    const lines: string[] = [];
    const codes: number[] = [];
    const listen = vi.spyOn(NetServer.prototype, 'listen');

    // When
    await main({
      env: {
        PORT: String(port),
        HOST,
        STATIC_DIR: 'static-test',
        DB_PATH: ':memory:',
        LOG_LEVEL: 'error',
      },
      write: (line) => lines.push(line),
      setExitCode: (code) => codes.push(code),
    });

    // Then
    expect(codes).toEqual([1]);
    expect(listen).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '') as {
      level: string;
      msg: string;
      error: { message: string };
    };
    expect(entry).toMatchObject({ level: 'error', msg: 'startup_failed' });
    expect(entry.error.message).toContain('ENOENT');
    expect(lines.join('')).not.toContain('server_started');
  });

  it('startServer with the list present loads it and starts (AC-012)', async () => {
    // Given
    const port = await freePort();
    const lines: string[] = [];
    const env = { PORT: String(port), HOST, STATIC_DIR: 'static-test', DB_PATH: ':memory:' };

    // When
    await start({ env, write: (line) => lines.push(line) });

    // Then
    expect(lines.join('')).toContain('server_started');
  });
});

describe('HIBP_ENABLED at startup (story 11 AC-008)', () => {
  it('startServer in production with HIBP_ENABLED empty starts without a configuration error (AC-008)', async () => {
    // Given
    const port = await freePort();
    const lines: string[] = [];
    const dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-startup-'));
    dataDirs.push(dataDir);
    const env = {
      NODE_ENV: 'production',
      PORT: String(port),
      HOST,
      STATIC_DIR: 'static-test',
      DB_PATH: ':memory:',
      AUTH_SECRET: TEST_AUTH_SECRET,
      HIBP_ENABLED: '',
      DATA_DIR: dataDir,
      ...PRODUCTION_SMTP_ENV,
    };

    // When
    await start({ env, write: (line) => lines.push(line) });

    // Then
    expect(lines.join('')).toContain('server_started');
    expect(lines.join('')).not.toContain('startup_failed');
  });

  it('main with HIBP_ENABLED set to TRUE fails naming HIBP_ENABLED and never listens (AC-008)', async () => {
    // Given
    const port = await freePort();
    const lines: string[] = [];
    const codes: number[] = [];
    const listen = vi.spyOn(NetServer.prototype, 'listen');

    // When
    await main({
      env: {
        PORT: String(port),
        HOST,
        STATIC_DIR: 'static-test',
        DB_PATH: ':memory:',
        HIBP_ENABLED: 'TRUE',
      },
      write: (line) => lines.push(line),
      setExitCode: (code) => codes.push(code),
    });

    // Then
    expect(codes).toEqual([1]);
    expect(listen).not.toHaveBeenCalled();
    const entry = JSON.parse(lines[0] ?? '') as { variables: string[] };
    expect(entry.variables).toEqual(['HIBP_ENABLED']);
  });
});
