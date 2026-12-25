import { EventEmitter } from 'node:events';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { STOPPED_EVENT, STOP_TIMEOUT_MS } from '../graceful-stop.js';
import { main } from '../main.js';
import { TEST_HOST, TEST_ORIGIN, freePort } from '../test-support.js';
import {
  createClientKit,
  createDataDir,
  createWorld,
  onCleanup,
  registerRestartCleanup,
  serverEnv,
  type World,
} from './restart-spec-support.js';
import { OK, holdAnswers, slide } from './socket-responses-spec-support.js';
import { TRANSPORTS, type Transport } from './socket-spec-support.js';

registerRestartCleanup();
vi.setConfig({ testTimeout: 60_000 });

/** A live slide with a host, a display and a participant, all over one transport. */
async function liveRoom(transport: Transport) {
  const w = createWorld();
  await w.start();
  const user = await w.signUp();
  const session = await w.startSession(user, [slide('answering', 600_000)]);
  const person = await w.join(session, 'Ada');
  const link = await w.displayLink(session);
  const host = await w.connected(session, 'host', user.cookie, transport);
  const display = await w.connected(session, 'display', link.cookie, transport);
  const phone = await w.connected(session, 'participant', person.cookie, transport);
  expect(await host.command({ cmd: 'start' })).toEqual(OK);
  await phone.next('state');
  phone.clear();
  const slideId = (host.all('state').at(-1) as { slide: { id: string } }).slide.id;
  return { w, user, session, person, host, display, phone, slideId };
}

const stoppedOf = (w: World): Promise<unknown> =>
  new Promise((resolve) => w.server().once(STOPPED_EVENT, resolve));

const answers = (w: World): number =>
  w.sqlite().prepare('SELECT COUNT(*) FROM responses').pluck().get() as number;

describe.each(TRANSPORTS)('a clean stop with %s clients (AC-7)', (transport) => {
  it('stores and acks a waiting answer, disconnects everyone and ends nothing', async () => {
    // Given
    const room = await liveRoom(transport);
    const { w, session, phone, slideId } = room;
    const held = holdAnswers();
    const ack = phone.respond(slideId, { choice: 1 });
    await held.accepted();

    // When
    await w.stop();

    // Then
    expect(await ack).toEqual(OK);
    for (const client of [room.host, room.display, phone]) await client.next('disconnect');
    expect(phone.names()).toEqual(['ack', 'disconnect']);
    for (const client of [room.host, room.display, phone]) {
      expect([...client.all('ended'), ...client.all('removed')]).toEqual([]);
    }
    expect(w.row(session.id)?.status).toBe('live');
    expect(answers(w)).toBe(1);
    expect(w.server().listening).toBe(false);

    // And the participant continues with the same cookie
    await w.start();
    const back = await w.connected(session, 'participant', room.person.cookie, transport);
    expect(back.all('state')[0]).toMatchObject({ me: { response: { choice: 1 } } });
  });

  it('takes no answer and no connection once the stop has begun', async () => {
    // Given
    const { w, session, person, phone, slideId } = await liveRoom(transport);
    const stopped = stoppedOf(w);
    let acked = false;

    // When
    w.server().close();
    phone.socket.emit('respond', { slideId, payload: { choice: 1 } }, () => {
      acked = true;
    });
    const late = w.open(session, 'participant', person.cookie, transport);
    await stopped;

    // Then
    expect(await late.refusal()).toBeTruthy();
    await phone.next('disconnect');
    expect(acked).toBe(false);
    expect(answers(w)).toBe(0);
  });
});

describe('a stop that cannot store or finish (AC-7)', () => {
  it('sends no ack, logs the number of answers and still closes', async () => {
    // Given
    const { w, person, phone, slideId } = await liveRoom('websocket');
    w.sqlite().exec(
      `CREATE TRIGGER zq_fail_answer BEFORE INSERT ON responses WHEN NEW.participant_id = '${person.id}' BEGIN SELECT RAISE(ABORT, 'marker-database-text'); END`,
    );
    const held = holdAnswers();
    let acked = false;
    phone.socket.emit('respond', { slideId, payload: { choice: 1 } }, () => {
      acked = true;
    });
    await held.accepted();

    // When
    await w.stop();
    await phone.next('disconnect');

    // Then
    expect(acked).toBe(false);
    expect(answers(w)).toBe(0);
    expect(w.entries('live_responses_batch_failed')).toEqual([
      expect.objectContaining({ level: 'error', size: 1 }),
    ]);
    expect(w.lines.join('')).not.toContain('marker-');
  });

  /** A join request whose body is only half sent, so the server is still handling it. */
  async function halfSent(w: World) {
    const user = await w.signUp();
    const session = await w.startSession(user, [slide('answering')]);
    const body = JSON.stringify({ code: session.code, nickname: 'Ada' });
    const { port } = w.server().address() as AddressInfo;
    const received = new Promise((resolve) => w.server().once('request', resolve));
    const request = httpRequest({
      host: TEST_HOST,
      port,
      path: '/api/live/join',
      method: 'POST',
      headers: {
        Origin: TEST_ORIGIN,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    });
    onCleanup(() => void request.destroy());
    const answered = new Promise<number | string>((resolve) => {
      request.once('response', (response: IncomingMessage) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.once('error', () => resolve('cut'));
    });
    request.write(body.slice(0, 5));
    await received;
    return { answered, finish: () => request.end(body.slice(5)) };
  }

  it('lets a running request finish before the database closes', async () => {
    // Given
    const w = createWorld();
    await w.start();
    const request = await halfSent(w);
    const stopped = stoppedOf(w);

    // When
    w.server().close();
    request.finish();

    // Then: a 201 needs the database
    expect(await request.answered).toBe(201);
    await stopped;
    expect(w.entries('server_stop_timeout')).toEqual([]);
  });

  it('cuts a request that does not finish after 10 seconds and warns', async () => {
    // Given
    const w = createWorld();
    await w.start();
    const request = await halfSent(w);
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const stopped = stoppedOf(w);
    w.server().close();
    const limit = timers.mock.calls.filter(([, ms]) => ms === STOP_TIMEOUT_MS);
    expect(limit).toHaveLength(1);

    // When the 10 seconds are up
    (limit[0]?.[0] as () => void)();

    // Then
    await stopped;
    expect(await request.answered).toBe('cut');
    expect(w.entries('server_stop_timeout')).toEqual([expect.objectContaining({ level: 'warn' })]);
  });
});

/** The handler of `main` in this process: Windows cannot deliver the signals to a child. */
describe('a stop signal handled by main (AC-7)', () => {
  it.each(['SIGTERM', 'SIGINT'])(
    'disconnects the clients, keeps the session and exits 0 on %s, once',
    async (signal) => {
      // Given
      const dataDir = createDataDir();
      const port = await freePort();
      const lines: string[] = [];
      const signals = new EventEmitter();
      let exited: (code: number) => void = () => {};
      const exitCode = new Promise<number>((resolve) => {
        exited = resolve;
      });
      const exit = vi.fn((code: number) => exited(code));
      const kit = createClientKit(() => `http://${TEST_HOST}:${port}`, dataDir);
      await main({
        env: serverEnv(dataDir, port),
        write: (line) => lines.push(line),
        signals,
        exit,
      });
      const user = await kit.signUp();
      const session = await kit.startSession(user, [
        { type: 'content', config: { title: 'One', body: '' } },
      ]);
      const host = await kit.connected(session, 'host', user.cookie);

      // When
      signals.emit(signal);
      signals.emit('SIGINT');

      // Then
      expect(await exitCode).toBe(0);
      expect(await host.next('disconnect')).toBeTruthy();
      expect(exit).toHaveBeenCalledOnce();
      expect(kit.row(session.id)?.status).toBe('lobby');
      const stop = lines.filter((line) => line.includes('"server_stop'));
      expect(stop).toHaveLength(2);
    },
  );
});
