import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  joinSessionResponse,
  sessionResponse,
  workspaceResponse,
  type LiveRole,
  type SlideRegistry,
} from '@synapse/shared';
import type Database from 'better-sqlite3';
import { io as connectClient } from 'socket.io-client';
import { afterEach, expect, vi } from 'vitest';
import { fixtureRegistry } from '../../test/fixtures/slide-types.js';
import { openSqlite } from '../db/sqlite.js';
import { STOPPED_EVENT } from '../graceful-stop.js';
import { startServer } from '../server.js';
import {
  DELETE_USER_PATH,
  SIGN_UP_PATH,
  TEST_AUTH_SECRET,
  TEST_HOST,
  TEST_ORIGIN,
  TEST_PASSWORD,
  createIpSource,
  freePort,
  sessionCookiePair,
} from '../test-support.js';
import {
  TestClient,
  type HostUser,
  type LiveSession,
  type Participant,
  type SlideSeed,
  type Transport,
} from './socket-spec-support.js';

/**
 * Shared by the restart, ending, image and stop specs (excluded from the build): the real
 * `startServer` on a database file, so a second start reads what the first one stored.
 */

/** Generous: only a real hang may use it up, never a slow runner. */
export const SLOW_MS = 30_000;

export function serverEnv(dataDir: string, port: number): Record<string, string> {
  return {
    NODE_ENV: 'test',
    PORT: String(port),
    HOST: TEST_HOST,
    PUBLIC_ORIGIN: TEST_ORIGIN,
    AUTH_SECRET: TEST_AUTH_SECRET,
    STATIC_DIR: dataDir,
    DB_PATH: path.join(dataDir, 'synapse.db'),
    DATA_DIR: dataDir,
    LOG_LEVEL: 'debug',
    // A spawned server inherits `process.env`; empty keeps sign-up open whatever a developer set.
    SIGNUP_CODE: '',
  };
}

const cleanups: (() => Promise<void> | void)[] = [];

export function registerRestartCleanup(): void {
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });
}

export interface SeededImage {
  id: string;
  bytes: Buffer;
  file: string;
}

/** HTTP calls, seeding and sockets against whatever listens at `url()`. */
export function createClientKit(url: () => string, dataDir: string) {
  let connection: Database.Database | undefined;
  const sqlite = (): Database.Database =>
    (connection ??= openSqlite(path.join(dataDir, 'synapse.db')));
  const nextIp = createIpSource();
  // Polls over kept-alive connections, as a browser does; a stopping server takes no new one.
  const agent = new Agent({ keepAlive: true });
  const sockets: TestClient[] = [];
  cleanups.push(() => {
    for (const client of sockets.splice(0)) client.socket.close();
    agent.destroy();
    connection?.close();
    connection = undefined;
  });

  function request(
    method: string,
    requestPath: string,
    { cookie, body, ip }: { cookie?: string; body?: unknown; ip?: string } = {},
  ): Promise<Response> {
    return fetch(`${url()}${requestPath}`, {
      method,
      redirect: 'manual',
      headers: {
        Origin: TEST_ORIGIN,
        'X-Forwarded-For': ip ?? nextIp(),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async function signUp(email = 'zq.host@example.com', name = 'Zq Hostname'): Promise<HostUser> {
    const response = await request('POST', SIGN_UP_PATH, {
      body: { email, password: TEST_PASSWORD, name, callbackURL: '/verify-email' },
    });
    expect(response.status).toBe(200);
    let link: string | undefined;
    // The mail is sent without being awaited; each poll is a request, never a sleep.
    for (let attempt = 0; attempt < 500 && !link; attempt += 1) {
      const outbox = await (await request('GET', `/api/dev/outbox?to=${email}`)).text();
      link = /https?:\/\/[^"\\\s]*verify-email\?[^"\\\s]*/.exec(outbox)?.[0];
    }
    if (!link) throw new Error('no verification link');
    const token = new URL(link).searchParams.get('token');
    const confirmed = await request('POST', '/api/auth/verify-email', {
      body: { token, password: TEST_PASSWORD },
    });
    const cookie = sessionCookiePair(confirmed) ?? '';
    const row = sqlite()
      .prepare(
        "SELECT u.id AS id, w.id AS workspaceId FROM users u JOIN workspaces w ON w.owner_user_id = u.id AND w.kind = 'personal' WHERE u.email = ?",
      )
      .get(email) as { id: string; workspaceId: string };
    return { email, name, cookie, ...row };
  }

  async function organization(owner: HostUser, name = 'Org Team'): Promise<string> {
    const response = await request('POST', '/api/workspaces', {
      cookie: owner.cookie,
      body: { name },
    });
    expect(response.status).toBe(201);
    return workspaceResponse.parse(await response.json()).workspace.id;
  }

  function addMember(workspaceId: string, userId: string, role: string): void {
    sqlite()
      .prepare(
        'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
      )
      .run(workspaceId, userId, role);
  }

  /** An old image row and its file. */
  function addImage(workspaceId: string, userId: string): SeededImage {
    const id = randomUUID();
    const bytes = Buffer.from(`webp-bytes-${id}`);
    sqlite()
      .prepare(
        'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, 40, 30, ?, ?, 1)',
      )
      .run(id, workspaceId, id, bytes.length, userId);
    const file = path.join(dataDir, 'images', workspaceId, `${id}.webp`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return { id, bytes, file };
  }

  function seedPresentation(
    workspaceId: string,
    userId: string,
    slides: SlideSeed[],
    title: string,
  ): string {
    const id = randomUUID();
    sqlite()
      .prepare(
        `INSERT INTO presentations (id, workspace_id, title, title_search, settings, version, created_by, updated_by, created_at, updated_at, archived_at)
         VALUES (?, ?, ?, ?, '{}', 1, ?, ?, 1, 1, NULL)`,
      )
      .run(id, workspaceId, title, title.toLowerCase(), userId, userId);
    const insert = sqlite().prepare(
      `INSERT INTO slides (id, presentation_id, position, type, config, config_version, ready, notes, image_id, image_alt, image_decorative, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, '', ?, 1, 1)`,
    );
    slides.forEach((slide, position) =>
      insert.run(
        randomUUID(),
        id,
        position,
        slide.type,
        JSON.stringify(slide.config ?? {}),
        slide.notes ?? '',
        slide.imageId ?? null,
        slide.imageId ? 1 : 0,
      ),
    );
    return id;
  }

  async function launchSession(
    host: HostUser,
    workspaceId: string,
    presentationId: string,
  ): Promise<LiveSession> {
    const response = await request(
      'POST',
      `/api/workspaces/${workspaceId}/presentations/${presentationId}/sessions`,
      { cookie: host.cookie, body: {} },
    );
    expect(response.status).toBe(201);
    const { session } = sessionResponse.parse(await response.json());
    return { id: session.id, code: session.joinCode ?? '', workspaceId, presentationId, host };
  }

  const startSession = (
    host: HostUser,
    slides: SlideSeed[],
    {
      workspaceId = host.workspaceId,
      title = 'Team quiz',
    }: { workspaceId?: string; title?: string } = {},
  ): Promise<LiveSession> =>
    launchSession(host, workspaceId, seedPresentation(workspaceId, host.id, slides, title));

  async function join(session: LiveSession, nickname: string): Promise<Participant> {
    const response = await request('POST', '/api/live/join', {
      body: { code: session.code, nickname },
    });
    expect(response.status).toBe(201);
    const { participant } = joinSessionResponse.parse(await response.json());
    return {
      id: participant.id,
      nickname,
      cookie: response.headers.getSetCookie()[0]?.split(';')[0] ?? '',
    };
  }

  const hostCall = (session: LiveSession, action: 'end' | 'display-link') =>
    request('POST', `/api/workspaces/${session.workspaceId}/sessions/${session.id}/${action}`, {
      cookie: session.host.cookie,
      body: {},
    });

  async function displayLink(session: LiveSession): Promise<{ token: string; cookie: string }> {
    const link = await hostCall(session, 'display-link');
    expect(link.status).toBe(200);
    const token = ((await link.json()) as { url: string }).url.slice('/display/'.length);
    const response = await request('POST', '/api/live/display', { body: { token } });
    expect(response.status).toBe(200);
    return { token, cookie: response.headers.getSetCookie()[0]?.split(';')[0] ?? '' };
  }

  function open(
    session: LiveSession,
    role: LiveRole,
    cookie: string,
    transport: Transport = 'websocket',
  ): TestClient {
    const socket = connectClient(`${url()}/live`, {
      reconnection: false,
      forceNew: true,
      transports: [transport],
      auth: { sessionId: session.id, role },
      extraHeaders: { Origin: TEST_ORIGIN, Cookie: cookie },
      agent: agent as unknown as string,
    });
    const client = new TestClient(socket, SLOW_MS);
    sockets.push(client);
    return client;
  }

  async function connected(
    session: LiveSession,
    role: LiveRole,
    cookie: string,
    transport: Transport = 'websocket',
  ): Promise<TestClient> {
    const client = open(session, role, cookie, transport);
    await client.next('state');
    if (role !== 'participant') await client.next('participants');
    // So an over-polling variant cannot silently run over WebSocket.
    expect(client.socket.io.engine.transport.name).toBe(transport);
    return client;
  }

  const row = (sessionId: string) =>
    sqlite().prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as
      | {
          status: string;
          join_code: string | null;
          state: string;
          content_snapshot: string;
          ended_at: number | null;
          ended_reason: string | null;
        }
      | undefined;

  const storedState = (sessionId: string): Record<string, unknown> =>
    JSON.parse(row(sessionId)?.state ?? '{}') as Record<string, unknown>;

  const setState = (sessionId: string, state: Record<string, unknown>): void =>
    void sqlite()
      .prepare('UPDATE sessions SET state = ? WHERE id = ?')
      .run(JSON.stringify(state), sessionId);

  /** Makes every update of a sessions column fail until the returned function is called. */
  function failWrites(column: 'state' | 'status'): () => void {
    sqlite().exec(
      `CREATE TRIGGER zq_fail BEFORE UPDATE OF ${column} ON sessions BEGIN SELECT RAISE(ABORT, 'marker-database-text'); END`,
    );
    return () => void sqlite().exec('DROP TRIGGER zq_fail');
  }

  return {
    sqlite,
    request,
    signUp,
    organization,
    addMember,
    addImage,
    startSession,
    launchSession,
    join,
    hostCall,
    displayLink,
    open,
    connected,
    row,
    storedState,
    setState,
    failWrites,
    deleteAccount: (user: HostUser) =>
      request('POST', DELETE_USER_PATH, {
        cookie: user.cookie,
        body: { password: TEST_PASSWORD },
      }),
  };
}

export function createDataDir(): string {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-restart-'));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }));
  return dataDir;
}

export const onCleanup = (cleanup: () => Promise<void> | void): void => void cleanups.push(cleanup);

/** A server that can be stopped and started again on the same database file. */
export function createWorld() {
  const dataDir = createDataDir();
  const lines: string[] = [];
  let server: Server | undefined;
  let url = '';

  async function start({
    slideRegistry = fixtureRegistry,
  }: { slideRegistry?: SlideRegistry } = {}): Promise<Server> {
    const port = await freePort();
    server = (await startServer({
      env: serverEnv(dataDir, port),
      write: (line) => lines.push(line),
      slideRegistry,
    })) as Server;
    url = `http://${TEST_HOST}:${(server.address() as AddressInfo).port}`;
    return server;
  }

  /** The clean stop; resolves once the database is closed. */
  async function stop(): Promise<void> {
    const running = server;
    if (!running?.listening) return;
    const stopped = new Promise((resolve) => running.once(STOPPED_EVENT, resolve));
    running.close();
    await stopped;
  }

  const kit = createClientKit(() => url, dataDir);
  // Registered after the kit's, so it runs first and no socket holds the server open.
  onCleanup(async () => {
    server?.closeAllConnections();
    await stop();
  });

  const entries = (msg?: string): Record<string, unknown>[] =>
    lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => msg === undefined || entry['msg'] === msg);

  return {
    ...kit,
    dataDir,
    lines,
    entries,
    start,
    stop,
    server: () => server as Server,
    url: () => url,
  };
}

export type World = ReturnType<typeof createWorld>;

/** A state message without the one field that differs on every send. */
export function withoutClock(state: Record<string, unknown>): Record<string, unknown> {
  const { serverNow, ...rest } = state;
  expect(typeof serverNow).toBe('number');
  return rest;
}
