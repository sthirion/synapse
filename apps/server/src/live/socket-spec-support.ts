import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import {
  joinSessionResponse,
  sessionResponse,
  workspaceResponse,
  type ControlCommand,
  type LiveAck,
  type LiveRole,
} from '@synapse/shared';
import { io as connectClient, type Socket } from 'socket.io-client';
import { afterEach, expect } from 'vitest';
import { fixtureRegistry, type FixtureType } from '../../test/fixtures/slide-types.js';
import { createAppContext, type CreateAppOptions } from '../app.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createOutboxStore } from '../mail/outbox-transport.js';
import {
  DELETE_USER_PATH,
  SIGN_UP_PATH,
  TEST_AUTH_SECRET,
  TEST_ORIGIN,
  TEST_PASSWORD,
  createIpSource,
  createTestDatabase,
  createTestMail,
  sessionCookiePair,
  waitForMails,
} from '../test-support.js';
import { attachLiveServer, type LiveServerOptions } from './socket-server.js';

/** Shared by the socket integration specs only (excluded from the build). */

export type Transport = 'websocket' | 'polling';
export const TRANSPORTS: readonly Transport[] = ['websocket', 'polling'];

export interface Received {
  name: string;
  payload: unknown;
}

type Payload = Record<string, unknown>;

/** Shorter than the test timeout, so a missing event is named instead of a bare test timeout. */
export const WAIT_MS = 4000;

/** Resolves once `done` holds; each call of a waiter checks again. */
async function waitUntil(
  done: () => boolean,
  waiters: (() => void)[],
  waitMs: number,
  failure: () => string,
): Promise<void> {
  if (done()) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(failure())), waitMs);
    const check = (): void => {
      if (!done()) {
        waiters.push(check);
        return;
      }
      clearTimeout(timer);
      resolve();
    };
    waiters.push(check);
  });
}

/** A real socket.io client that records every event, ack and disconnect in arrival order. */
export class TestClient {
  readonly log: Received[] = [];
  private readonly consumed = new Map<string, number>();
  private readonly waiters: (() => void)[] = [];

  constructor(
    readonly socket: Socket,
    private readonly waitMs = WAIT_MS,
  ) {
    socket.onAny((name: string, payload: unknown) => this.record(name, payload));
    socket.on('connect_error', (error) =>
      this.record('connect_error', {
        message: error.message,
        data: (error as Error & { data?: unknown }).data,
      }),
    );
    socket.on('disconnect', (reason) => this.record('disconnect', reason));
  }

  private record(name: string, payload: unknown): void {
    this.log.push({ name, payload });
    for (const wake of this.waiters.splice(0)) wake();
  }

  all<Value = Payload>(name: string): Value[] {
    return this.log.filter((entry) => entry.name === name).map((entry) => entry.payload as Value);
  }

  names(): string[] {
    return this.log.map((entry) => entry.name);
  }

  /** The next payload of an event that no earlier `next` has returned. */
  async next<Value = Payload>(name: string): Promise<Value> {
    const index = this.consumed.get(name) ?? 0;
    this.consumed.set(name, index + 1);
    await waitUntil(
      () => this.all(name).length > index,
      this.waiters,
      this.waitMs,
      () =>
        `No "${name}" #${index + 1} within ${this.waitMs} ms; received: ${JSON.stringify(this.log)}`,
    );
    return this.all<Value>(name)[index] as Value;
  }

  async refusal(): Promise<string> {
    return (await this.next<{ message: string }>('connect_error')).message;
  }

  /** Sends a command; its ack is also recorded in the log, so order can be asserted. */
  send(command: unknown): Promise<LiveAck> {
    return new Promise((resolve) => {
      this.socket.emit('control', command, (ack: LiveAck) => {
        this.record('ack', ack);
        resolve(ack);
      });
    });
  }

  command(command: ControlCommand): Promise<LiveAck> {
    return this.send(command);
  }

  /** Sends `respond` with any message; its ack is recorded as `ack`, like a command's. */
  answer(message: unknown): Promise<LiveAck> {
    return new Promise((resolve) => {
      this.socket.emit('respond', message, (ack: LiveAck) => {
        this.record('ack', ack);
        resolve(ack);
      });
    });
  }

  respond(slideId: string, payload: unknown): Promise<LiveAck> {
    return this.answer({ slideId, payload });
  }

  /** Forgets what arrived so far, so later assertions see new events only. */
  clear(): void {
    this.log.length = 0;
    this.consumed.clear();
  }
}

export interface HostUser {
  email: string;
  name: string;
  cookie: string;
  id: string;
  /** The personal workspace. */
  workspaceId: string;
}

export interface SlideSeed {
  type: FixtureType;
  config?: Record<string, unknown>;
  notes?: string;
  imageId?: string;
}

export const SLIDES: SlideSeed[] = [
  { type: 'content', config: { title: 'One', body: 'Body one' }, notes: 'Notes one' },
  { type: 'content', config: { title: '  Two  ', body: 'Body two' }, notes: 'Notes two' },
  { type: 'content', config: { title: 'Three', body: '' } },
];

export const answeringSlide = (limitMs?: number): SlideSeed => ({
  type: 'answering',
  config: { title: 'Quiz', secret: 'marker-secret', ...(limitMs ? { limitMs } : {}) },
  notes: 'marker-notes',
});

export interface LiveSession {
  id: string;
  code: string;
  workspaceId: string;
  presentationId: string;
  host: HostUser;
}

export interface Participant {
  id: string;
  nickname: string;
  cookie: string;
}

export interface OpenOptions {
  transport?: Transport;
  cookie?: string;
  /** `null` sends no Origin header. */
  origin?: string | null;
  headers?: Record<string, string>;
  namespace?: string;
  /** How long `next` waits for an event. */
  waitMs?: number;
}

export interface HarnessOptions extends LiveServerOptions {
  app?: Partial<CreateAppOptions>;
  /** `SESSION_MAX_PARTICIPANTS`; default unset (500). */
  maxParticipants?: number;
}

const cleanups: (() => Promise<void> | void)[] = [];

export function registerSocketCleanup(): void {
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });
}

/** The app of `createAppContext` with the live server on a listening port. */
export async function createLiveServer({
  onAuthenticated,
  app: appOptions,
  maxParticipants,
}: HarnessOptions = {}) {
  const lines: string[] = [];
  const lineWaiters: (() => void)[] = [];
  const logger = createLogger({
    level: 'debug',
    write: (line) => {
      lines.push(line);
      for (const wake of lineWaiters.splice(0)) wake();
    },
  });
  const config = loadConfig({
    NODE_ENV: 'test',
    PUBLIC_ORIGIN: TEST_ORIGIN,
    STATIC_DIR: 'static-test',
    AUTH_SECRET: TEST_AUTH_SECRET,
    DATA_DIR: path.join(tmpdir(), 'synapse-unused-data'),
    ...(maxParticipants === undefined ? {} : { SESSION_MAX_PARTICIPANTS: String(maxParticipants) }),
  });
  const { db, sqlite } = createTestDatabase();
  const outbox = createOutboxStore();
  let frozenAt: number | undefined;
  const clock = (): number => frozenAt ?? Date.now();
  const { app, live } = createAppContext({
    config,
    logger,
    db,
    mail: createTestMail(config, logger, outbox),
    outbox,
    slideRegistry: fixtureRegistry,
    now: () => new Date(clock()),
    ...appOptions,
  });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }) as Server;
  const io = attachLiveServer(server, live, onAuthenticated ? { onAuthenticated } : {});
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  cleanups.push(async () => {
    if (server.listening) {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
    sqlite.close();
  });

  const nextIp = createIpSource();

  async function request(
    method: string,
    requestPath: string,
    { cookie, body }: { cookie?: string; body?: unknown } = {},
  ): Promise<Response> {
    return app.request(requestPath, {
      method,
      headers: {
        Origin: TEST_ORIGIN,
        'X-Forwarded-For': nextIp(),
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
    const [mail] = await waitForMails(
      { mailsOf: (to) => outbox.listFor(to) },
      email,
      'verify-email',
      1,
    );
    const link = new URL(mail?.links[0] ?? '');
    const token = link.searchParams.get('token');
    const confirmed = await request('POST', '/api/auth/verify-email', {
      body: { token, password: TEST_PASSWORD },
    });
    const cookie = sessionCookiePair(confirmed) ?? '';
    const row = sqlite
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

  function addMember(workspaceId: string, user: HostUser, role: string): void {
    sqlite
      .prepare(
        'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
      )
      .run(workspaceId, user.id, role);
  }

  function addImage(workspaceId: string, userId: string): string {
    const id = randomUUID();
    sqlite
      .prepare(
        'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, 40, 30, 100, ?, 1)',
      )
      .run(id, workspaceId, id, userId);
    return id;
  }

  function seedPresentation(
    workspaceId: string,
    userId: string,
    slides: SlideSeed[],
    title: string,
  ): string {
    const id = randomUUID();
    sqlite
      .prepare(
        `INSERT INTO presentations (id, workspace_id, title, title_search, settings, version, created_by, updated_by, created_at, updated_at, archived_at)
         VALUES (?, ?, ?, ?, '{}', 1, ?, ?, 1, 1, NULL)`,
      )
      .run(id, workspaceId, title, title.toLowerCase(), userId, userId);
    const insert = sqlite.prepare(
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

  async function startSession(
    host: HostUser,
    {
      workspaceId = host.workspaceId,
      slides = SLIDES,
      title = 'Team quiz',
    }: { workspaceId?: string; slides?: SlideSeed[]; title?: string } = {},
  ): Promise<LiveSession> {
    const presentationId = seedPresentation(workspaceId, host.id, slides, title);
    return launchSession(host, workspaceId, presentationId);
  }

  /** Starts a session of a presentation that exists, also one that had a session before. */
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

  const hostCall = (session: LiveSession, action: 'end' | 'display-link', who = session.host) =>
    request('POST', `/api/workspaces/${session.workspaceId}/sessions/${session.id}/${action}`, {
      cookie: who.cookie,
      body: {},
    });

  const joinResponse = (
    session: LiveSession,
    nickname: string,
    cookie?: string,
  ): Promise<Response> =>
    request('POST', '/api/live/join', {
      ...(cookie ? { cookie } : {}),
      body: { code: session.code, nickname },
    });

  async function join(session: LiveSession, nickname: string): Promise<Participant> {
    const response = await joinResponse(session, nickname);
    expect(response.status).toBe(201);
    const { participant } = joinSessionResponse.parse(await response.json());
    return {
      id: participant.id,
      nickname,
      cookie: response.headers.getSetCookie()[0]?.split(';')[0] ?? '',
    };
  }

  /** Creates a new display link and exchanges it, like the big screen does. */
  async function displayCookie(session: LiveSession): Promise<string> {
    const link = await hostCall(session, 'display-link');
    expect(link.status).toBe(200);
    const token = ((await link.json()) as { url: string }).url.slice('/display/'.length);
    const response = await request('POST', '/api/live/display', { body: { token } });
    expect(response.status).toBe(200);
    return response.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  }

  function open(
    auth: unknown,
    {
      transport = 'websocket',
      cookie,
      origin = TEST_ORIGIN,
      headers = {},
      namespace = '/live',
      waitMs,
    }: OpenOptions = {},
  ): TestClient {
    const socket = connectClient(`${url}${namespace}`, {
      reconnection: false,
      forceNew: true,
      transports: [transport],
      auth: auth as Record<string, unknown>,
      extraHeaders: {
        ...headers,
        ...(origin === null ? {} : { Origin: origin }),
        ...(cookie ? { Cookie: cookie } : {}),
      },
    });
    cleanups.push(() => void socket.close());
    return new TestClient(socket, waitMs);
  }

  const openAs = (
    session: LiveSession,
    role: LiveRole,
    cookie: string,
    options: OpenOptions = {},
  ): TestClient => open({ sessionId: session.id, role }, { cookie, ...options });

  /** Opens and waits for the first `state` (and the list, except for participants). */
  async function connected(
    session: LiveSession,
    role: LiveRole,
    cookie: string,
    options: OpenOptions = {},
  ): Promise<TestClient> {
    const client = openAs(session, role, cookie, options);
    await client.next('state');
    if (role !== 'participant') await client.next('participants');
    return client;
  }

  const hostClient = (session: LiveSession, options: OpenOptions = {}) =>
    connected(session, 'host', session.host.cookie, options);

  /** A host, a display and one participant, all connected. */
  async function room(session: LiveSession, options: OpenOptions = {}) {
    const person = await join(session, 'Ada');
    const screen = await displayCookie(session);
    const host = await hostClient(session, options);
    const display = await connected(session, 'display', screen, options);
    const phone = await connected(session, 'participant', person.cookie, options);
    for (const client of [host, display, phone]) client.clear();
    return { person, screen, host, display, phone, clients: [host, display, phone] };
  }

  const entries = (msg?: string): Record<string, unknown>[] =>
    lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => msg === undefined || entry['msg'] === msg);

  /** Resolves once the log holds `count` lines with the message. */
  async function logged(msg: string, count = 1): Promise<void> {
    await waitUntil(
      () => entries(msg).length >= count,
      lineWaiters,
      WAIT_MS,
      () =>
        `No "${msg}" log line #${count} within ${WAIT_MS} ms; logged: ${entries()
          .map((entry) => String(entry['msg']))
          .join(', ')}`,
    );
  }

  const row = (sessionId: string) =>
    sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as
      | {
          status: string;
          join_code: string | null;
          state: string;
          ended_at: number | null;
          ended_reason: string | null;
        }
      | undefined;

  const storedState = (sessionId: string): Record<string, unknown> =>
    JSON.parse(row(sessionId)?.state ?? '{}') as Record<string, unknown>;

  /** Makes every write of this session's state fail until the returned function is called. */
  function failStateWrites(sessionId: string): () => void {
    sqlite.exec(
      `CREATE TRIGGER zq_fail BEFORE UPDATE OF state ON sessions WHEN OLD.id = '${sessionId}' BEGIN SELECT RAISE(ABORT, 'marker-database-text'); END`,
    );
    return () => void sqlite.exec('DROP TRIGGER zq_fail');
  }

  return {
    app,
    live,
    io,
    server,
    port,
    url,
    sqlite,
    lines,
    entries,
    logged,
    request,
    signUp,
    organization,
    addMember,
    addImage,
    startSession,
    launchSession,
    hostCall,
    join,
    joinResponse,
    displayCookie,
    open,
    openAs,
    connected,
    hostClient,
    room,
    row,
    storedState,
    failStateWrites,
    deleteAccount: (user: HostUser) =>
      request('POST', DELETE_USER_PATH, {
        cookie: user.cookie,
        body: { password: TEST_PASSWORD },
      }),
    freezeClock: (): void => {
      frozenAt = Date.now();
    },
    advanceClock: (ms: number): void => {
      frozenAt = clock() + ms;
    },
  };
}

export type LiveServer = Awaited<ReturnType<typeof createLiveServer>>;

/** A server with a verified host, a session and nothing connected. */
export async function createSession(
  options: HarnessOptions & { slides?: SlideSeed[] } = {},
): Promise<{ t: LiveServer; host: HostUser; session: LiveSession }> {
  const t = await createLiveServer(options);
  const host = await t.signUp();
  const session = await t.startSession(host, options.slides ? { slides: options.slides } : {});
  return { t, host, session };
}

/**
 * Waits for real time to pass. Only for proving that a timer did nothing: a timer set later for a
 * longer time fires after the one under test.
 */
export const pastTimer = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
