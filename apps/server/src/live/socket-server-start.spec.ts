import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sessionResponse } from '@synapse/shared';
import { io as connectClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureRegistry } from '../../test/fixtures/slide-types.js';
import { openSqlite } from '../db/sqlite.js';
import { startServer } from '../server.js';
import {
  SIGN_UP_PATH,
  TEST_AUTH_SECRET,
  TEST_EMAIL,
  TEST_HOST,
  TEST_NAME,
  TEST_PASSWORD,
  freePort,
  sessionCookiePair,
} from '../test-support.js';
import { SessionRuntime } from './session-runtime.js';

const DEADLINE_MS = 1000;

let dataDir: string;
let server: Server | undefined;
const sockets: Socket[] = [];

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'synapse-live-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const socket of sockets.splice(0)) socket.close();
  if (server?.listening) {
    await new Promise((resolve) => server?.close(resolve));
  }
  server = undefined;
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function start() {
  const port = await freePort();
  const origin = `http://${TEST_HOST}:${port}`;
  const lines: string[] = [];
  const dbPath = path.join(dataDir, 'synapse.db');
  await writeFile(path.join(dataDir, 'index.html'), '<!doctype html><title>Web</title>');
  server = (await startServer({
    env: {
      NODE_ENV: 'test',
      PORT: String(port),
      HOST: TEST_HOST,
      PUBLIC_ORIGIN: origin,
      AUTH_SECRET: TEST_AUTH_SECRET,
      STATIC_DIR: dataDir,
      DB_PATH: dbPath,
      DATA_DIR: dataDir,
      LOG_LEVEL: 'debug',
    },
    write: (line) => lines.push(line),
    slideRegistry: fixtureRegistry,
  })) as Server;

  const post = (requestPath: string, body: unknown, cookie?: string): Promise<Response> =>
    fetch(`${origin}${requestPath}`, {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });

  const open = (sessionId: string, role: string, cookie: string): Socket => {
    const socket = connectClient(`${origin}/live`, {
      reconnection: false,
      forceNew: true,
      transports: ['websocket'],
      auth: { sessionId, role },
      extraHeaders: { Origin: origin, Cookie: cookie },
    });
    sockets.push(socket);
    return socket;
  };
  return { origin, lines, dbPath, post, open };
}

/** A signed-in host with a started session whose first slide has a time limit. */
async function startSession(t: Awaited<ReturnType<typeof start>>) {
  await t.post(SIGN_UP_PATH, {
    email: TEST_EMAIL,
    password: TEST_PASSWORD,
    name: TEST_NAME,
    callbackURL: '/verify-email',
  });
  const outbox = (await (
    await fetch(`${t.origin}/api/dev/outbox?to=${TEST_EMAIL}`)
  ).json()) as unknown;
  const link = /https?:\/\/[^"\\\s]*verify-email\?[^"\\\s]*/.exec(JSON.stringify(outbox))?.[0];
  if (!link) throw new Error('no verification link');
  const cookie =
    sessionCookiePair(
      await fetch(new URL('/api/auth/verify-email', link), {
        method: 'POST',
        headers: { Origin: t.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: new URL(link).searchParams.get('token'),
          password: TEST_PASSWORD,
        }),
      }),
    ) ?? '';

  const sqlite = openSqlite(t.dbPath);
  const presentationId = randomUUID();
  const { userId, workspaceId } = sqlite
    .prepare('SELECT owner_user_id AS userId, id AS workspaceId FROM workspaces')
    .get() as { userId: string; workspaceId: string };
  sqlite
    .prepare(
      `INSERT INTO presentations (id, workspace_id, title, title_search, settings, version, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, 'Quiz', 'quiz', '{}', 1, ?, ?, 1, 1)`,
    )
    .run(presentationId, workspaceId, userId, userId);
  sqlite
    .prepare(
      `INSERT INTO slides (id, presentation_id, position, type, config, config_version, ready, notes, image_alt, image_decorative, created_at, updated_at)
       VALUES (?, ?, 0, 'answering', ?, 1, 1, '', '', 0, 1, 1)`,
    )
    .run(randomUUID(), presentationId, JSON.stringify({ title: 'Q', limitMs: DEADLINE_MS }));
  sqlite.close();

  const response = await t.post(
    `/api/workspaces/${workspaceId}/presentations/${presentationId}/sessions`,
    {},
    cookie,
  );
  expect(response.status).toBe(201);
  const { session } = sessionResponse.parse(await response.json());
  return { id: session.id, workspaceId, cookie };
}

const nextEvent = <Value>(socket: Socket, event: string): Promise<Value> =>
  new Promise((resolve) => socket.once(event, resolve));

describe('the server started with startServer (AC-1)', () => {
  it('serves health, the workspace routes, web pages and sockets on one port', async () => {
    // Given
    const t = await start();
    const session = await startSession(t);

    // When
    const health = await fetch(`${t.origin}/api/health`);
    const workspaces = await fetch(`${t.origin}/api/workspaces`, {
      headers: { Cookie: session.cookie },
    });
    const anonymous = await fetch(`${t.origin}/api/workspaces`);
    const page = await fetch(`${t.origin}/`, { headers: { Accept: 'text/html' } });
    const host = t.open(session.id, 'host', session.cookie);
    const state = await nextEvent<{ status: string }>(host, 'state');

    // Then
    expect([health.status, workspaces.status, anonymous.status]).toEqual([200, 200, 401]);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(state.status).toBe('lobby');
  });

  it('closes with a timer running, and no timer touches the closed database', async () => {
    // Given
    const t = await start();
    const session = await startSession(t);
    const host = t.open(session.id, 'host', session.cookie);
    await nextEvent(host, 'state');
    const opened = nextEvent<{ deadline: number }>(host, 'state');
    host.emit('control', { cmd: 'start' });
    const { deadline } = await opened;
    const dispose = vi.spyOn(SessionRuntime.prototype, 'dispose');
    const disconnected = nextEvent<string>(host, 'disconnect');
    const from = t.lines.length;

    // When
    await new Promise((resolve) => server?.close(resolve));
    await disconnected;
    // A later timer for a later time: the deadline timer would have fired before it.
    await new Promise((resolve) => setTimeout(resolve, deadline - Date.now() + 100));

    // Then
    expect(dispose).toHaveBeenCalledOnce();
    expect(t.lines.slice(from).filter((line) => line.includes('live_'))).toEqual([]);
  });
});
