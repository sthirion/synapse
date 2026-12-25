import type { LiveAck } from '@synapse/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AccessDeps, Credential } from './access.js';
import { silentLogger } from './live-runtime-test-support.js';
import { createMessageHandler } from './message-handler.js';
import type { CommandOutcome } from './session-runtime.js';

const SESSION = 'session-1';
const HOST: Credential = { role: 'host', userId: 'u1', authSessionId: 'a1' };

interface World {
  credential?: Credential;
  row?: { status?: string; hostUserId?: string } | null;
  signedIn?: boolean;
  outcome?: () => CommandOutcome;
}

function setup({ credential = HOST, row = {}, signedIn = true, outcome }: World = {}) {
  let now = 0;
  const order: string[] = [];
  const access = {
    repository: {
      findAccess: () =>
        row === null ? undefined : { workspaceId: 'w', hostUserId: 'u1', status: 'live', ...row },
    },
    authSessions: {
      find: () => (signedIn ? { userId: 'u1', expiresAt: new Date(10_000_000) } : undefined),
    },
    memberships: { findMembership: () => ({ role: 'owner', kind: 'personal' }) },
    now: () => now,
  } as unknown as AccessDeps;
  const execute = vi.fn(outcome ?? ((): CommandOutcome => ({ ack: { ok: true } })));
  const end = vi.fn(() => void order.push('end'));
  const disconnect = vi.fn(() => void order.push('disconnect'));
  const logger = silentLogger();
  const handle = createMessageHandler({
    sessionId: SESSION,
    credential,
    access,
    runtime: { execute, end, respond: vi.fn() },
    client: { disconnect },
    logger,
  });
  const ack = vi.fn((value: LiveAck) => void order.push(value.ok ? 'ok' : value.error));
  const send = (payload: unknown = { cmd: 'next' }) => handle('control', payload, ack);
  const tick = (ms: number) => {
    now += ms;
  };
  return { handle, send, ack, execute, end, disconnect, logger, order, tick };
}

describe('createMessageHandler', () => {
  it('runs a valid command of the host and acks it', () => {
    const t = setup();

    t.send();

    expect(t.execute).toHaveBeenCalledWith({ cmd: 'next' });
    expect(t.order).toEqual(['ok']);
  });

  it('runs a command without an ack callback', () => {
    const t = setup();

    t.handle('control', { cmd: 'next' });

    expect(t.execute).toHaveBeenCalledOnce();
  });

  it('ignores a command once the server stop has begun, without an ack', () => {
    const execute = vi.fn();
    const ack = vi.fn();
    const handle = createMessageHandler({
      sessionId: SESSION,
      credential: HOST,
      access: { now: () => 0 } as unknown as AccessDeps,
      runtime: { execute, end: vi.fn(), respond: vi.fn() },
      client: { disconnect: vi.fn() },
      logger: silentLogger(),
      stopped: () => true,
    });

    handle('control', { cmd: 'next' }, ack);

    expect([execute.mock.calls.length, ack.mock.calls.length]).toEqual([0, 0]);
  });

  it('runs the finish step after the ack', () => {
    const order: string[] = [];
    const t = setup({
      outcome: () => ({ ack: { ok: true }, finish: () => void order.push(...t.order, 'finish') }),
    });

    t.send({ cmd: 'end' });

    expect(order).toEqual(['ok', 'finish']);
  });

  it.each<Credential>([
    { role: 'participant', participantId: 'p', nickname: 'n' },
    { role: 'display', tokenHash: 'h' },
  ])('refuses a $role as forbidden, whatever it sends, and keeps it', (credential) => {
    const t = setup({ credential });

    t.send('not a command');

    expect(t.order).toEqual(['forbidden']);
    expect(t.execute).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown command', ['control', { cmd: 'jump' }]],
    ['an extra field', ['control', { cmd: 'next', x: 1 }]],
    ['no payload', ['control']],
    ['two payloads', ['control', { cmd: 'next' }, { cmd: 'next' }]],
  ])('refuses %s as invalid_command', (_name, [event, ...args]) => {
    const t = setup();

    t.handle(event as string, ...args, t.ack);

    expect(t.order).toEqual(['invalid_command']);
    expect(t.execute).not.toHaveBeenCalled();
  });

  it.each<[string, World]>([
    ['signed out', { signedIn: false }],
    ['no longer the host', { row: { hostUserId: 'other' } }],
  ])('refuses a host who is %s and then disconnects', (_name, world) => {
    const t = setup(world);

    t.send();

    expect(t.order).toEqual(['forbidden', 'disconnect']);
    expect(t.execute).not.toHaveBeenCalled();
  });

  it('checks the payload before the rights: a signed-out host stays connected', () => {
    const t = setup({ signedIn: false });

    t.send({ cmd: 'jump' });

    expect(t.order).toEqual(['invalid_command']);
    expect(t.disconnect).not.toHaveBeenCalled();
  });

  it('checks the rights before the end: a signed-out host of an ended session is forbidden', () => {
    const t = setup({ signedIn: false, row: { status: 'ended' } });

    t.send();

    expect(t.order).toEqual(['forbidden', 'disconnect']);
  });

  it('acks session_ended for a command on an ended session', () => {
    const t = setup({ row: { status: 'ended' } });

    t.send();

    expect(t.order).toEqual(['session_ended']);
    expect(t.execute).not.toHaveBeenCalled();
  });

  it('ends the runtime, after the ack, when the row is gone', () => {
    const t = setup({ row: null });

    t.send();

    expect(t.order).toEqual(['session_ended', 'end']);
  });

  it('refuses the 21st message of a second, for every event and role, then recovers', () => {
    const t = setup();
    for (let index = 0; index < 20; index += 1) t.handle('other', {}, t.ack);

    t.send();
    t.handle('respond', {}, t.ack);
    t.tick(1000);
    t.send();

    expect(t.order).toEqual(['rate_limited', 'rate_limited', 'ok']);
    expect(t.execute).toHaveBeenCalledOnce();
  });

  it('logs an unknown event without its name or payload and sends no ack', () => {
    const t = setup();

    t.handle('marker-event', { marker: 'marker-payload' }, t.ack);

    expect(t.ack).not.toHaveBeenCalled();
    expect(t.logger.debug).toHaveBeenCalledWith('live_unknown_event', {
      sessionId: SESSION,
      role: 'host',
    });
  });

  it('logs a failing command without its message and sends no ack', () => {
    const t = setup({
      outcome: () => {
        throw new Error('marker-nickname');
      },
    });

    t.send();

    expect(t.ack).not.toHaveBeenCalled();
    expect(t.logger.error).toHaveBeenCalledWith('live_message_failed', {
      sessionId: SESSION,
      role: 'host',
      command: 'next',
      error: { name: 'Error' },
    });
  });
});
