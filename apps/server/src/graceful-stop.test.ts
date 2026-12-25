import { createServer, request, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STOPPED_EVENT, STOP_TIMEOUT_MS, installGracefulStop } from './graceful-stop.js';
import { silentLogger } from './live/live-runtime-test-support.js';

const servers: Server[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) server.closeAllConnections();
});

/** A server whose requests stay open until the test answers them. */
async function setup(stopWork: () => Promise<void> | undefined = () => undefined) {
  const order: string[] = [];
  const logger = silentLogger();
  let held: (response: ServerResponse) => void = () => {};
  const pending = new Promise<ServerResponse>((resolve) => {
    held = resolve;
  });
  const server = createServer((_request, response) => held(response));
  servers.push(server);
  installGracefulStop(server, {
    logger,
    stopWork: () => {
      order.push('work stopped');
      return stopWork();
    },
    closeDatabase: () => void order.push('database closed'),
  });
  server.on(STOPPED_EVENT, () => order.push('stopped'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const send = () =>
    new Promise<string>((resolve) => {
      const sent = request({ port, host: '127.0.0.1' }, (response) => {
        let body = '';
        response.on('data', (chunk: Buffer) => (body += chunk.toString()));
        response.on('end', () => resolve(body));
      });
      sent.on('error', () => resolve('cut'));
      sent.end();
    });
  /** Resolves once the database has closed. */
  const close = () =>
    new Promise<void>((resolve) => {
      server.once(STOPPED_EVENT, resolve);
      server.close();
    });
  return { server, order, logger, pending, send, close };
}

describe('installGracefulStop', () => {
  it('lets a running request finish before the work stops and the database closes', async () => {
    const s = await setup();
    const sent = s.send();
    const response = await s.pending;

    const closed = s.close();
    const early = [...s.order];
    response.setHeader('Connection', 'close');
    response.end('full');
    const body = await sent;
    await closed;

    expect(early).toEqual([]);
    expect(body).toBe('full');
    expect(s.order).toEqual(['work stopped', 'database closed', 'stopped']);
  });

  it('closes the database before the close() callback when no background pass runs', async () => {
    const s = await setup();

    await new Promise((resolve) => s.server.close(resolve));

    expect(s.order).toContain('database closed');
  });

  it('closes the database only after a running cleanup pass returns', async () => {
    let release: () => void = () => {};
    const pass = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s = await setup(() => pass);

    const closed = s.close();
    await vi.waitFor(() => expect(s.order).toEqual(['work stopped']));
    release();
    await closed;

    expect(s.order).toEqual(['work stopped', 'database closed', 'stopped']);
  });

  it('cuts the connections after 10 seconds, closes the database and warns', async () => {
    const s = await setup();
    const sent = s.send();
    await s.pending;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const closed = s.close();
    vi.advanceTimersByTime(STOP_TIMEOUT_MS - 1);
    const early = [...s.order];
    vi.advanceTimersByTime(1);
    await closed;

    expect(early).toEqual([]);
    expect(await sent).toBe('cut');
    expect(s.order.filter((step) => step === 'database closed')).toHaveLength(1);
    expect(s.logger.warn).toHaveBeenCalledWith('server_stop_timeout', {
      durationMs: STOP_TIMEOUT_MS,
    });
  });

  it('stops only once when close is called twice', async () => {
    const s = await setup();

    await Promise.all([s.close(), new Promise((resolve) => s.server.close(resolve))]);

    expect(s.order.filter((step) => step === 'database closed')).toHaveLength(1);
  });
});
