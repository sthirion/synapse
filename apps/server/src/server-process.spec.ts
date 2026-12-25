import { spawn, type ChildProcess } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  createClientKit,
  createDataDir,
  onCleanup,
  registerRestartCleanup,
  serverEnv,
  withoutClock,
} from './live/restart-spec-support.js';
import { OK, slide } from './live/socket-responses-spec-support.js';
import { TEST_HOST, TEST_ORIGIN, createFileTestDatabase, freePort } from './test-support.js';

registerRestartCleanup();
/** A child compiles the sources on start, which is slow on a shared runner. */
vi.setConfig({ testTimeout: 180_000 });

const START_MS = 90_000;
const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Windows has no signals: `kill('SIGTERM')` ends a process without running its handlers. */
const NO_SIGNALS = process.platform === 'win32';

interface Child {
  process: ChildProcess;
  output: () => string;
  /** Resolves once a line holds the text; rejects when the process ends without it. */
  printed: (text: string) => Promise<void>;
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function spawnServer(env: Record<string, string>): Child {
  const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/server-child.ts'], {
    cwd: SERVER_ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const waiters = new Set<() => void>();
  const record = (chunk: Buffer): void => {
    output += chunk.toString();
    for (const check of [...waiters]) check();
  };
  child.stdout.on('data', record);
  child.stderr.on('data', record);
  // `close`, so all output has been read.
  const exit = new Promise<Awaited<Child['exit']>>((resolve) =>
    child.once('close', (code, signal) => resolve({ code, signal })),
  );
  onCleanup(async () => {
    child.kill('SIGKILL');
    await exit;
  });
  const printed = (text: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no "${text}" within ${START_MS} ms; output: ${output}`)),
        START_MS,
      );
      const check = (): void => {
        if (!output.includes(text)) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve();
      };
      waiters.add(check);
      void exit.then(() => {
        clearTimeout(timer);
        reject(new Error(`the server ended without "${text}"; output: ${output}`));
      });
      check();
    });
  return { process: child, output: () => output, printed, exit };
}

/** A database and the means to run server processes on it, one after the other. */
function processWorld() {
  const dataDir = createDataDir();
  let port = 0;
  const kit = createClientKit(() => `http://${TEST_HOST}:${port}`, dataDir);

  async function start(extra: Record<string, string> = {}): Promise<Child> {
    port = await freePort();
    const child = spawnServer({ ...serverEnv(dataDir, port), ...extra });
    await child.printed('"server_started"');
    return child;
  }

  /** A live answering slide with a connected participant. */
  async function liveRoom() {
    const user = await kit.signUp();
    const session = await kit.startSession(user, [slide('quiz', 3_600_000)]);
    const person = await kit.join(session, 'Ada');
    const host = await kit.connected(session, 'host', user.cookie);
    const phone = await kit.connected(session, 'participant', person.cookie);
    expect(await host.command({ cmd: 'start' })).toEqual(OK);
    await phone.next('state');
    const slideId = (host.all('state').at(-1) as { slide: { id: string } }).slide.id;
    return { user, session, person, host, phone, slideId };
  }

  return { ...kit, dataDir, start, liveRoom, port: () => port };
}

const answers = (w: ReturnType<typeof processWorld>): unknown[] =>
  w.sqlite().prepare('SELECT payload FROM responses').pluck().all();

describe('a killed server process (AC-4)', () => {
  it('has everything it acked when it starts again', async () => {
    // Given
    const w = processWorld();
    const first = await w.start();
    const { user, session, person, host, phone, slideId } = await w.liveRoom();
    expect(await host.command({ cmd: 'setBlank', blank: true })).toEqual(OK);
    expect(await phone.respond(slideId, { choice: 1 })).toEqual(OK);
    const before = await w.connected(session, 'participant', person.cookie);
    const stored = w.storedState(session.id);

    // When
    first.process.kill('SIGKILL');
    await first.exit;
    await w.start();
    const after = await w.connected(session, 'participant', person.cookie);
    const screen = await w.connected(session, 'host', user.cookie);

    // Then
    expect(withoutClock(after.all('state')[0] ?? {})).toEqual(
      withoutClock(before.all('state')[0] ?? {}),
    );
    expect(after.all('state')[0]).toMatchObject({ me: { response: { choice: 1 } }, blank: true });
    expect(await screen.next('results')).toEqual({
      slideId,
      results: { votes: { 1: 1 }, total: 1 },
    });
    expect(w.storedState(session.id)).toEqual(stored);
  });
});

describe('sessions that cannot be read at startup (AC-6)', () => {
  it('ends the process with startup_failed and exit code 1, and opens no port', async () => {
    // Given: a migrated database whose sessions cannot be listed
    const dataDir = createDataDir();
    const port = await freePort();
    const env = serverEnv(dataDir, port);
    const { sqlite } = createFileTestDatabase(env['DB_PATH'] ?? '');
    sqlite.exec('ALTER TABLE sessions RENAME COLUMN started_at TO zq_started_at');
    sqlite.close();

    // When
    const child = spawnServer(env);
    const { code } = await child.exit;

    // Then
    expect(code).toBe(1);
    expect(child.output()).toContain('"startup_failed"');
    expect(child.output()).not.toContain('"server_started"');
    const refused = await new Promise((resolve) => {
      const socket = connect(port, TEST_HOST);
      socket.once('connect', () => {
        socket.destroy();
        resolve(false);
      });
      socket.once('error', () => resolve(true));
    });
    expect(refused).toBe(true);
  });
});

describe.skipIf(NO_SIGNALS)('stop signals to the process (AC-7, needs POSIX signals)', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    '%s stores and acks the waiting answer, disconnects and exits 0',
    async (signal) => {
      // Given
      const w = processWorld();
      const child = await w.start({ ZQ_HOLD_ANSWERS: '1' });
      const { session, phone, slideId } = await w.liveRoom();
      phone.clear();
      const ack = phone.respond(slideId, { choice: 1 });
      await child.printed('zq_answer_waiting');

      // When
      child.process.kill(signal);

      // Then
      expect(await child.exit).toEqual({ code: 0, signal: null });
      expect(await ack).toEqual(OK);
      await phone.next('disconnect');
      expect(phone.names()).toEqual(['ack', 'disconnect']);
      expect(answers(w)).toHaveLength(1);
      expect(w.row(session.id)?.status).toBe('live');
      expect(child.output()).toContain('"server_stopped"');
    },
  );

  it('ignores a second signal while a request is still running', async () => {
    // Given
    const w = processWorld();
    const child = await w.start();
    const request = httpRequest({
      host: TEST_HOST,
      port: w.port(),
      path: '/api/live/join',
      method: 'POST',
      headers: {
        Origin: TEST_ORIGIN,
        'Content-Type': 'application/json',
        'Content-Length': 2,
        Expect: '100-continue',
      },
    });
    // The server answers `100 Continue` once it has the request, so it is running by then.
    const received = new Promise((resolve) => request.once('continue', resolve));
    onCleanup(() => void request.destroy());
    const answered = new Promise((resolve) => {
      request.once('response', (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.once('error', () => resolve('cut'));
    });
    await received;
    request.write('{');
    child.process.kill('SIGTERM');
    await child.printed('"server_stopping"');

    // When
    child.process.kill('SIGINT');
    request.end('}');

    // Then
    expect(await answered).toBe(400);
    expect(await child.exit).toEqual({ code: 0, signal: null });
    expect(child.output().split('"server_stopping"')).toHaveLength(2);
  });
});
