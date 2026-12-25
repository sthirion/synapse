import { describe, expect, it } from 'vitest';
import {
  TRANSPORTS,
  answeringSlide,
  createSession,
  registerSocketCleanup,
  type TestClient,
} from './socket-spec-support.js';

registerSocketCleanup();

const LIMITED = { ok: false, error: 'rate_limited' };
const FORBIDDEN = { ok: false, error: 'forbidden' };
const LOG_FIELDS = [
  'time',
  'level',
  'msg',
  'sessionId',
  'role',
  'userId',
  'participantId',
  'command',
  'result',
];

const burst = (client: TestClient, count: number) =>
  Promise.all(
    Array.from({ length: count }, () => client.command({ cmd: 'setBlank', blank: false })),
  );

/** A `control` message whose websocket frame is exactly `bytes` long (first ack id is 0). */
function commandOfFrameSize(bytes: number): { cmd: string } {
  const overhead = Buffer.byteLength(`42/live,0${JSON.stringify(['control', { cmd: '' }])}`);
  return { cmd: 'x'.repeat(bytes - overhead) };
}

describe.each(TRANSPORTS)('message limit over %s (AC-16)', (transport) => {
  it('limits one socket only, and frees it once the second has passed', async () => {
    // Given
    const { t, session } = await createSession();
    const first = await t.hostClient(session, { transport });
    const second = await t.hostClient(session, { transport });
    t.freezeClock();

    // When
    const acks = await burst(first, 21);
    const other = await second.command({ cmd: 'setBlank', blank: false });
    t.advanceClock(999);
    const early = await first.command({ cmd: 'setBlank', blank: false });
    t.advanceClock(1);
    const later = await first.command({ cmd: 'setBlank', blank: false });

    // Then
    expect(acks.slice(0, 20)).toEqual(Array(20).fill({ ok: true }));
    expect(acks[20]).toEqual(LIMITED);
    expect(other).toEqual({ ok: true });
    expect(early).toEqual(LIMITED);
    expect(later).toEqual({ ok: true });
  });
});

describe('message limits (AC-16)', () => {
  it('answers rate_limited before the role check, and does not run the command', async () => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);
    t.freezeClock();

    // When
    const acks = await burst(room.phone, 21);
    await burst(room.host, 20);
    const limited = await room.host.command({ cmd: 'start' });

    // Then
    expect(acks.slice(0, 20)).toEqual(Array(20).fill(FORBIDDEN));
    expect(acks[20]).toEqual(LIMITED);
    expect(limited).toEqual(LIMITED);
    expect(t.row(session.id)?.status).toBe('lobby');
  });

  it('counts unknown events, ignores them and logs a debug line without name or payload', async () => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);
    t.freezeClock();

    // When
    for (let index = 0; index < 20; index += 1) {
      room.phone.socket.emit('zq-unknown', { answer: 'marker-payload' });
    }
    const ack = await room.phone.command({ cmd: 'next' });

    // Then
    expect(ack).toEqual(LIMITED);
    expect(room.phone.names()).toEqual(['ack']);
    const debug = t.entries('live_unknown_event');
    expect(debug).toHaveLength(20);
    expect(Object.keys(debug[0] ?? {}).sort()).toEqual(
      ['level', 'msg', 'role', 'sessionId', 'time'].sort(),
    );
    expect(t.lines.join('')).not.toMatch(/marker-payload|zq-unknown/);
  });

  it('accepts a message of 16,384 bytes and closes the connection for one byte more', async () => {
    // Given
    const { t, session } = await createSession();
    const person = await t.join(session, 'Ada');
    const atLimit = await t.hostClient(session);
    const over = await t.hostClient(session);
    const other = await t.connected(session, 'participant', person.cookie);

    // When
    const accepted = await atLimit.send(commandOfFrameSize(16_384));
    over.socket.emit('control', commandOfFrameSize(16_385), () => {});
    const reason = await over.next<string>('disconnect');
    const unaffected = await other.command({ cmd: 'next' });

    // Then
    expect(accepted).toEqual({ ok: false, error: 'invalid_command' });
    expect(atLimit.socket.connected).toBe(true);
    expect(reason).toBe('transport close');
    expect(unaffected).toEqual(FORBIDDEN);
  });
});

describe('failures and logs (AC-17)', () => {
  it('logs an error in one session while another keeps changing slides', async () => {
    // Given
    const { t, host: user, session } = await createSession();
    const other = await t.startSession(user);
    const first = await t.hostClient(session);
    const second = await t.hostClient(other);
    t.failStateWrites(session.id);

    // When
    first.socket.emit('control', { cmd: 'start' }, () => {});
    await t.logged('live_message_failed');
    const acks = [await second.command({ cmd: 'start' }), await second.command({ cmd: 'next' })];

    // Then
    expect(acks).toEqual([{ ok: true }, { ok: true }]);
    expect(t.entries('live_message_failed')[0]).toMatchObject({
      level: 'error',
      sessionId: session.id,
      role: 'host',
      command: 'start',
    });
    expect(first.socket.connected).toBe(true);
  });

  it('keeps every private value out of the logs and the client errors', async () => {
    // Given
    const { t, host: user } = await createSession({ app: { pickJoinCode: nextCode() } });
    const session = await t.startSession(user, {
      title: 'marker-title',
      slides: [
        answeringSlide(100),
        { type: 'content', config: { title: 'marker-slide', body: 'marker-body' } },
      ],
    });
    const person = await t.join(session, 'marker-nickname');
    const screen = await t.displayCookie(session);
    const headers = { 'User-Agent': 'marker-agent', 'X-Forwarded-For': '203.0.113.99' };
    const from = t.lines.length;

    // When
    const host = await t.connected(session, 'host', user.cookie, { headers });
    const display = await t.connected(session, 'display', screen, { headers });
    const phone = await t.connected(session, 'participant', person.cookie, { headers });
    const refused = t.open(
      { sessionId: session.id, role: 'participant', extra: 'marker-auth' },
      { cookie: `synapse_p_${session.id}=marker-token`, headers },
    );
    const refusal = await refused.next('connect_error');
    await host.send({ cmd: 'marker-command' });
    await phone.command({ cmd: 'next' });
    const repair = t.failStateWrites(session.id);
    host.socket.emit('control', { cmd: 'start' }, () => {});
    await t.logged('live_message_failed');
    repair();
    await host.command({ cmd: 'start' });
    await host.command({ cmd: 'removeParticipant', participantId: person.id });
    await host.command({ cmd: 'end' });
    await Promise.all([host, display].map((client) => client.next('disconnect')));

    // Then
    const logs = t.lines.slice(from).join('');
    const secrets = [
      'marker-',
      person.cookie.split('=')[1] ?? 'missing',
      screen.split('=')[1] ?? 'missing',
      user.cookie.split('=')[1] ?? 'missing',
      '203.0.113.99',
    ];
    expect(secrets.filter((value) => logs.includes(value))).toEqual([]);
    expect(logs).not.toMatch(new RegExp(`(?<![0-9a-f-])${session.code}(?![0-9a-f-])`));
    expect(refusal).toEqual({ message: 'unauthorized', data: undefined });
  });

  it('writes only event, role, command, ids and result on the info lines', async () => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);

    // When
    await room.host.command({ cmd: 'start' });
    t.open({ sessionId: session.id, role: 'participant' });
    await t.logged('live_refused');
    await room.host.command({ cmd: 'end' });
    await t.logged('live_session_ended');

    // Then
    const info = t
      .entries()
      .filter((entry) => entry['level'] === 'info' && String(entry['msg']).startsWith('live_'));
    expect([...new Set(info.map((entry) => entry['msg']))].sort()).toEqual([
      'live_command',
      'live_connected',
      'live_refused',
      'live_session_ended',
    ]);
    expect(
      info.flatMap((entry) => Object.keys(entry)).filter((k) => !LOG_FIELDS.includes(k)),
    ).toEqual([]);
    expect(info.filter((entry) => entry['msg'] === 'live_connected')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'host', userId: session.host.id }),
        expect.objectContaining({ role: 'participant', participantId: room.person.id }),
        expect.objectContaining({ role: 'display', sessionId: session.id }),
      ]),
    );
  });
});

/** A code that no id or timestamp is likely to contain, unique per call. */
function nextCode(): () => string {
  let n = 0;
  return () => String(918_273 + n++);
}
