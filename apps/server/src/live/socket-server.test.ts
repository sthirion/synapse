import type { Server } from 'node:http';
import { Agent, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connectClient, type ManagerOptions, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthGateway } from '../auth/auth.js';
import { createAuthSessionRepository } from '../auth/auth-session-repository.js';
import { ADA, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { createWorkspaceRepository } from '../workspaces/workspace-repository.js';
import { fixtureRegistry } from '../../test/fixtures/slide-types.js';
import { createRuntimeFixture } from './live-runtime-test-support.js';
import { ResponseQueue } from './response-queue.js';
import { SessionRuntime } from './session-runtime.js';
import { attachLiveServer, type LiveServerOptions } from './socket-server.js';

const ORIGIN = 'http://localhost:3300';
const keepAlive = new Agent({ keepAlive: true });

const clients: Socket[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const client of clients.splice(0)) client.close();
  for (const server of servers.splice(0)) {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
});

async function serveLive(
  options: LiveServerOptions = {},
  getSession: AuthGateway['getSession'] = () => Promise.resolve(null),
) {
  const f = createRuntimeFixture();
  const ada = f.addParticipant('Ada');
  const server = createServer((_request, response) => response.end('http'));
  const deps = {
    auth: { getSession },
    authSessions: createAuthSessionRepository(f.db),
    memberships: createWorkspaceRepository(f.db),
    repository: f.repository,
    responses: f.responses,
    manager: f.manager,
    registry: fixtureRegistry,
    logger: f.logger,
    publicOrigin: ORIGIN,
    now: () => Date.now(),
  };
  const io = attachLiveServer(server, deps, options);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const open = (namespace = '/live', extra: Partial<ManagerOptions> & { auth?: object } = {}) => {
    const client = connectClient(`${url}${namespace}`, {
      reconnection: false,
      forceNew: true,
      transports: ['websocket'],
      auth: { sessionId: f.sessionId, role: 'participant' },
      extraHeaders: { Origin: ORIGIN, Cookie: `synapse_p_${f.sessionId}=${ada.token}` },
      // Polls over kept-alive connections, as a browser does; a stopping server takes no new one.
      agent: keepAlive as unknown as string,
      ...extra,
    });
    clients.push(client);
    return client;
  };
  return { ...f, ada, server, url, open, io, deps };
}

const nextEvent = <Value>(client: Socket, event: string): Promise<Value> =>
  new Promise((resolve) => client.once(event, resolve));

const refusal = async (client: Socket): Promise<string> =>
  (await nextEvent<Error>(client, 'connect_error')).message;

const control = (client: Socket): Promise<unknown> =>
  client.emitWithAck('control', { cmd: 'next' });

describe('attachLiveServer', () => {
  it.each(['websocket', 'polling'] as const)(
    'sends a participant their state over %s and leaves HTTP alone',
    async (transport) => {
      const t = await serveLive();

      const client = t.open('/live', { transports: [transport] });
      const state = await nextEvent<{ me: { nickname: string } }>(client, 'state');

      expect(state.me.nickname).toBe('Ada');
      expect(await (await fetch(t.url)).text()).toBe('http');
    },
  );

  it.each(['websocket', 'polling'] as const)('refuses a foreign origin over %s', async (kind) => {
    const t = await serveLive();

    const client = t.open('/live', {
      transports: [kind],
      extraHeaders: { Origin: 'http://evil.example' },
    });

    expect(await refusal(client)).not.toBe('unauthorized');
  });

  it.each(['/', '/other'])('refuses the namespace %s', async (namespace) => {
    const t = await serveLive();

    const client = t.open(namespace);

    expect(await refusal(client)).toBeTruthy();
  });

  it('answers a refused handshake with the code only', async () => {
    const t = await serveLive();

    const client = t.open('/live', { auth: { sessionId: t.sessionId, role: 'host' } });

    expect(await refusal(client)).toBe('unauthorized');
  });

  it('answers a participant’s control command with forbidden and keeps them', async () => {
    const t = await serveLive();
    const client = t.open();
    await nextEvent(client, 'state');

    const ack = await control(client);

    expect(ack).toEqual({ ok: false, error: 'forbidden' });
    expect(client.connected).toBe(true);
  });

  it('keeps running after a client sends an event named error', async () => {
    const t = await serveLive();
    const client = t.open();
    await nextEvent(client, 'state');

    client.emit('error', { cmd: 'next' });

    expect(await control(client)).toEqual({ ok: false, error: 'forbidden' });
  });

  it('closes a connection that sends more than 16,384 bytes, and only that one', async () => {
    const t = await serveLive();
    const [first, second] = [t.open(), t.open()];
    await Promise.all([nextEvent(first, 'state'), nextEvent(second, 'state')]);

    const closed = nextEvent(first, 'disconnect');
    first.emit('control', { cmd: 'x'.repeat(16_384) });
    await closed;

    expect(await control(second)).toEqual({ ok: false, error: 'forbidden' });
  });

  it('refuses a second /live handshake on the same connection while one is running', async () => {
    let release = () => {};
    const pending = new Promise<null>((resolve) => {
      release = () => resolve(null);
    });
    let checks = 0;
    const t = await serveLive({}, () => {
      checks += 1;
      return pending;
    });
    const auth = { sessionId: t.sessionId, role: 'host' };
    const client = t.open('/live', { auth });
    await new Promise<void>((resolve) => client.io.once('open', () => resolve()));

    const answered = new Promise<{ data?: unknown }>((resolve) =>
      client.io.once('packet', resolve),
    );
    client.io._packet({ type: 0, nsp: '/live', data: auth });
    const answer = await answered;
    release();

    expect(answer.data).toEqual({ message: 'unauthorized' });
    expect(checks).toBe(1);
  });

  it.each([
    ['ended', 'ended'],
    ['removed', 'removed'],
  ])('sends %s and no state when that happens before the join', async (change, event) => {
    let apply = () => {};
    const t = await serveLive({ onAuthenticated: () => apply() });
    apply = () =>
      change === 'ended'
        ? t.repository.end(t.sessionId, new Date(), 'host')
        : t.repository.setParticipantStatus(t.ada.id, 'removed', new Date());
    const states: unknown[] = [];

    const client = t.open();
    client.on('state', (state) => states.push(state));
    const received = nextEvent(client, event);
    const disconnected = nextEvent(client, 'disconnect');
    await Promise.all([received, disconnected]);

    expect(states).toEqual([]);
  });

  it('drops the connection when the runtime cannot be loaded', async () => {
    const t = await serveLive();
    t.sqlite.prepare("UPDATE sessions SET content_snapshot = 'not json'").run();

    const client = t.open();
    const reason = await nextEvent<string>(client, 'disconnect');

    expect(reason).toBe('transport close');
  });

  it('answers unavailable for an unexpected error in the checks', async () => {
    const t = await serveLive();
    t.sqlite.exec('DROP TABLE participants');

    const client = t.open();

    expect(await refusal(client)).toBe('unavailable');
  });

  it.each(['websocket', 'polling'] as const)(
    'closes with a %s client connected and stops the session timers',
    async (transport) => {
      const t = await serveLive();
      // An open slide with a deadline, so the server's runtime has a timer running.
      t.runtime.execute({ cmd: 'start' });
      t.runtime.execute({ cmd: 'next' });
      t.runtime.dispose();
      const dispose = vi.spyOn(SessionRuntime.prototype, 'dispose');
      const client = t.open('/live', { transports: [transport] });
      const state = await nextEvent<{ deadline: number | null }>(client, 'state');
      const disconnected = nextEvent<string>(client, 'disconnect');

      await new Promise((resolve) => t.server.close(resolve));

      expect(state.deadline).not.toBeNull();
      expect(dispose).toHaveBeenCalledOnce();
      expect(await disconnected).toBe('io server disconnect');
    },
  );
});

describe('server.close (AC-7)', () => {
  /** A participant on an open slide with an answer that is accepted but not stored. */
  async function waitingAnswer(transport: 'websocket' | 'polling' = 'websocket') {
    const t = await serveLive();
    t.runtime.execute({ cmd: 'start' });
    t.runtime.execute({ cmd: 'next' });
    t.runtime.dispose();
    const client = t.open('/live', { transports: [transport] });
    await nextEvent(client, 'state');
    const accepted = new Promise<void>((resolve) => {
      const accept = ResponseQueue.prototype.accept;
      vi.spyOn(ResponseQueue.prototype, 'accept').mockImplementation(function (
        this: ResponseQueue,
        ...args
      ) {
        // Held: only the stop stores it.
        vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce(
          () => 0 as unknown as NodeJS.Timeout,
        );
        accept.apply(this, args);
        resolve();
      });
    });
    const events: string[] = [];
    client.on('ended', () => events.push('ended'));
    client.on('removed', () => events.push('removed'));
    client.on('disconnect', () => events.push('disconnect'));
    const slideId = t.slideIds[1] ?? '';
    client.emit('respond', { slideId, payload: { choice: 1 } }, () => events.push('ack'));
    await accepted;
    const stored = () => t.sqlite.prepare('SELECT COUNT(*) FROM responses').pluck().get();
    const stop = () => new Promise((resolve) => t.server.close(resolve));
    return { t, client, events, slideId, stored, stop };
  }

  it.each(['websocket', 'polling'] as const)(
    'stores and acks a waiting answer before it disconnects a %s client',
    async (transport) => {
      const w = await waitingAnswer(transport);
      const disconnected = nextEvent(w.client, 'disconnect');

      await w.stop();
      await disconnected;

      expect(w.events).toEqual(['ack', 'disconnect']);
      expect(w.stored()).toBe(1);
      expect(w.t.repository.findAccess(w.t.sessionId)?.status).toBe('live');
    },
  );

  it('gives no ack and logs the number when the answers cannot be written', async () => {
    const w = await waitingAnswer();
    w.t.sqlite.exec(
      "CREATE TRIGGER zq_answers BEFORE INSERT ON responses BEGIN SELECT RAISE(ABORT, 'zq'); END",
    );
    const disconnected = nextEvent(w.client, 'disconnect');

    await w.stop();
    await disconnected;

    expect(w.events).toEqual(['disconnect']);
    expect(w.t.logger.error).toHaveBeenCalledWith('live_responses_batch_failed', {
      sessionId: w.t.sessionId,
      size: 1,
      reason: 'SQLITE_CONSTRAINT_TRIGGER',
    });
  });

  it('refuses a handshake that was still being checked when the stop began', async () => {
    const signIn = {
      user: { id: ADA, email: 'e', displayName: 'n', emailVerified: true },
      session: { id: 'sign-in', userId: ADA, expiresAt: new Date(Date.now() + 60_000) },
      headers: new Headers(),
    };
    let release = () => {};
    const pending = new Promise<typeof signIn>((resolve) => {
      release = () => resolve(signIn);
    });
    let checking = () => {};
    const started = new Promise<void>((resolve) => {
      checking = resolve;
    });
    const onAuthenticated = vi.fn();
    const t = await serveLive({ onAuthenticated }, () => {
      checking();
      return pending;
    });
    // A host who would be let in: matching user, membership and sign-in row.
    t.sqlite
      .prepare('INSERT OR REPLACE INTO memberships VALUES (?, ?, ?, 1, 1)')
      .run(WORKSPACE_ID, ADA, 'owner');
    t.sqlite
      .prepare(
        'INSERT INTO auth_sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)',
      )
      .run(signIn.session.id, ADA, 'token', signIn.session.expiresAt.getTime());
    const client = t.open('/live', { auth: { sessionId: t.sessionId, role: 'host' } });
    await started;
    const received: string[] = [];
    client.on('state', () => received.push('state'));

    const closed = new Promise((resolve) => t.server.close(resolve));
    release();
    await closed;

    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(received).toEqual([]);
    expect(client.connected).toBe(false);
    expect(t.logger.info).not.toHaveBeenCalledWith('live_connected', expect.anything());
    expect(t.manager.existingRuntime(t.sessionId)).toBeUndefined();
  });

  it('gives an answer that arrives after the stop began no ack and no row', async () => {
    const t = await serveLive();
    t.runtime.execute({ cmd: 'start' });
    t.runtime.execute({ cmd: 'next' });
    t.runtime.dispose();
    const client = t.open();
    await nextEvent(client, 'state');
    const [serverSocket] = t.io.of('/live').sockets.values();
    const ack = vi.fn();
    const stopSessions = t.manager.stop.bind(t.manager);
    // The stop has begun and no runtime is stopped yet: only the handler can refuse.
    vi.spyOn(t.manager, 'stop').mockImplementation(() => {
      for (const listener of serverSocket?.listenersAny() ?? []) {
        listener('respond', { slideId: t.slideIds[1], payload: { choice: 1 } }, ack);
      }
      stopSessions();
    });

    await new Promise((resolve) => t.server.close(resolve));

    expect(serverSocket).toBeDefined();
    expect(ack).not.toHaveBeenCalled();
    expect(t.sqlite.prepare('SELECT COUNT(*) FROM responses').pluck().get()).toBe(0);
  });

  it('starts no session checks when the port cannot be taken', async () => {
    const busy = await serveLive();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const server = createServer();
    attachLiveServer(server, busy.deps);
    const list = vi.spyOn(busy.repository, 'listRunning');

    await new Promise((resolve) => {
      server.once('error', resolve);
      server.listen((busy.server.address() as AddressInfo).port, '127.0.0.1');
    });
    // The server that listens has no fake interval, so any call would be the failed one's.
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();

    expect(list).not.toHaveBeenCalled();
  });

  it('runs the session checks when it is attached to a server that already listens', async () => {
    const t = await serveLive();
    const server = createServer();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    attachLiveServer(server, t.deps);
    const list = vi.spyOn(t.repository, 'listRunning');

    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();

    expect(list).toHaveBeenCalledOnce();
  });

  it('runs the session checks every minute until it closes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const t = await serveLive();
    const list = vi.spyOn(t.repository, 'listRunning');

    vi.advanceTimersByTime(60_000);
    await new Promise((resolve) => t.server.close(resolve));
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();

    expect(list).toHaveBeenCalledOnce();
  });

  it('accepts no new connection after the stop', async () => {
    const t = await serveLive();
    await new Promise((resolve) => t.server.close(resolve));

    const client = t.open();

    expect(await refusal(client)).toBeTruthy();
  });
});
