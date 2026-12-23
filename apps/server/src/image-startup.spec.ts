import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Server as NetServer } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import Sqlite from 'better-sqlite3';
import type { ServerType } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from './main.js';
import { startServer } from './server.js';
import { TEST_HOST, closeServer, freePort } from './test-support.js';

// Lets one test hold the cleanup pass inside its first step (listing the image folders).
const latch = vi.hoisted(() => ({
  armed: false,
  calls: 0,
  gate: Promise.resolve(),
  release: (() => undefined) as () => void,
}));
vi.mock('./images/image-store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./images/image-store.js')>();
  return {
    ...actual,
    createImageStore: (dataDir: string) => {
      const real = actual.createImageStore(dataDir);
      return {
        ...real,
        async listWorkspaceFolders() {
          if (latch.armed) {
            latch.calls += 1;
            await latch.gate;
          }
          return real.listWorkspaceFolders();
        },
      };
    },
  };
});

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

let dataDir: string;
let started: ServerType[];
let lines: Record<string, unknown>[];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-image-startup-'));
  started = [];
  lines = [];
  latch.armed = false;
  latch.calls = 0;
  latch.gate = Promise.resolve();
  latch.release = () => undefined;
});

afterEach(async () => {
  latch.release();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const server of started) if (server.listening) await closeServer(server as Server);
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const write = (line: string): void => {
  lines.push(JSON.parse(line) as Record<string, unknown>);
};

async function envOnFreePort(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const port = await freePort();
  return {
    PORT: String(port),
    HOST: TEST_HOST,
    STATIC_DIR: 'static-test',
    DB_PATH: ':memory:',
    DATA_DIR: dataDir,
    ...extra,
  };
}

async function start(): Promise<ServerType> {
  const server = await startServer({ env: await envOnFreePort(), write });
  started.push(server);
  return server;
}

/** Polls a condition on real I/O; never a fixed wait. */
async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) await sleep(25);
  expect(condition()).toBe(true);
}

/** Lets every pending microtask and I/O callback run (setImmediate is not faked in these tests). */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await setImmediate();
}

const finished = (): number =>
  lines.filter((line) => line['msg'] === 'image_cleanup_finished').length;

describe('image storage configuration (AC-10)', () => {
  it('creates DATA_DIR/images before the server listens', async () => {
    // Given
    const images = path.join(dataDir, 'images');
    expect(existsSync(images)).toBe(false);
    const env = await envOnFreePort();
    const original = NetServer.prototype.listen;
    let existedAtListen: boolean | undefined;
    vi.spyOn(NetServer.prototype, 'listen').mockImplementation(function (
      this: NetServer,
      ...args: unknown[]
    ) {
      existedAtListen ??= existsSync(images);
      return (original as (...rest: unknown[]) => NetServer).apply(this, args);
    });

    // When
    started.push(await startServer({ env, write }));

    // Then
    expect(existedAtListen).toBe(true);
  });

  it('fails startup with startup_failed and opens no port when DATA_DIR/images cannot be created', async () => {
    // Given
    writeFileSync(path.join(dataDir, 'images'), 'a file where the folder should be');
    const listen = vi.spyOn(NetServer.prototype, 'listen');
    const codes: number[] = [];
    const env = await envOnFreePort();
    listen.mockClear();

    // When
    await main({ env, write: (line) => write(line), setExitCode: (code) => codes.push(code) });

    // Then
    expect(codes).toEqual([1]);
    expect(lines.map((line) => line['msg'])).toEqual(['startup_failed']);
    expect(listen).not.toHaveBeenCalled();
  });

  it('refuses a DATA_DIR with surrounding whitespace before anything starts', async () => {
    // Given
    const env = await envOnFreePort({ DATA_DIR: ` ${dataDir} ` });

    // When
    const attempt = () => startServer({ env, write });

    // Then
    expect(attempt).toThrow(/DATA_DIR/);
    expect(existsSync(path.join(dataDir, 'images'))).toBe(false);
  });

  it('lists a commented DATA_DIR in .env.example', () => {
    // When
    const example = readFileSync(path.join(repoRoot, '.env.example'), 'utf8').split('\n');

    // Then
    const index = example.indexOf('# DATA_DIR=');
    expect(index).toBeGreaterThan(0);
    expect(example.slice(0, index).some((line) => /^# .*DATA_DIR/.test(line))).toBe(true);
    expect(example[index - 1]).toMatch(/^# \S/);
  });

  it('gives the e2e server its own DATA_DIR from E2E_DATA_DIR', () => {
    // When
    const config = readFileSync(path.join(repoRoot, 'e2e', 'playwright.config.ts'), 'utf8');

    // Then
    expect(config).toMatch(/DATA_DIR:\s*process\.env\.E2E_DATA_DIR/);
  });
});

describe('image cleanup job lifecycle (AC-15)', () => {
  it('runs one minute after start and then every hour, and skips a run while another is going', async () => {
    // Given
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    latch.armed = true;
    latch.gate = new Promise<void>((resolve) => (latch.release = resolve));
    await start();

    // When
    vi.advanceTimersByTime(60_000);
    await until(() => latch.calls === 1);
    vi.advanceTimersByTime(3_600_000);

    // Then: the run due after an hour is skipped while the first one is still going
    await flush();
    expect([latch.calls, finished()]).toEqual([1, 0]);
    latch.armed = false;
    latch.release();
    await until(() => finished() === 1);
    vi.advanceTimersByTime(3_600_000);
    await until(() => finished() === 2);
  });

  it('keeps the database open until a pass held inside a step returns, then closes it without an error log', async () => {
    // Given
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    latch.armed = true;
    latch.gate = new Promise<void>((resolve) => (latch.release = resolve));
    const server = await start();
    vi.advanceTimersByTime(60_000);
    await until(() => latch.calls === 1);
    const close = vi.spyOn(Sqlite.prototype, 'close');

    // When
    await closeServer(server as Server);
    await flush();
    const closedWhileHeld = close.mock.calls.length;
    latch.armed = false;
    latch.release();

    // Then
    expect(closedWhileHeld).toBe(0);
    await until(() => close.mock.calls.length === 1);
    expect(lines.filter((line) => line['level'] === 'error')).toEqual([]);
  });
});
