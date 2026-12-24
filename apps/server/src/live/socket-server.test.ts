import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connectClient, type ManagerOptions, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthGateway } from '../auth/auth.js';
import { createAuthSessionRepository } from '../auth/auth-session-repository.js';
import { createWorkspaceRepository } from '../workspaces/workspace-repository.js';
import { fixtureRegistry } from '../../test/fixtures/slide-types.js';
import { createRuntimeFixture } from './live-runtime-test-support.js';
import { SessionRuntime } from './session-runtime.js';
import { attachLiveServer, type LiveServerOptions } from './socket-server.js';

const ORIGIN = 'http://localhost:3300';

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
  attachLiveServer(
    server,
    {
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
    },
    options,
  );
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
      ...extra,
    });
    clients.push(client);
    return client;
  };
  return { ...f, ada, server, url, open };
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
      // A dropped transport, so a browser reconnects after a restart.
      expect(await disconnected).not.toBe('io server disconnect');
    },
  );
});
