import { describe, expect, it } from 'vitest';
import {
  controlCommand,
  liveAck,
  liveConnectErrorCode,
  liveHandshake,
  respondRequest,
} from './socket.js';

const ID = '3f0c7a52-6f0e-4c39-9d5b-2a1f7f0f9b11';

describe('controlCommand', () => {
  it.each([
    { cmd: 'start' },
    { cmd: 'next' },
    { cmd: 'prev' },
    { cmd: 'goTo', index: 0 },
    { cmd: 'goTo', index: 99 },
    { cmd: 'closeAnswers' },
    { cmd: 'revealResults' },
    { cmd: 'setJoinLocked', locked: true },
    { cmd: 'setBanner', visible: false },
    { cmd: 'setBlank', blank: true },
    { cmd: 'showStandings', view: 'hidden' },
    { cmd: 'showStandings', view: 'leaderboard' },
    { cmd: 'showStandings', view: 'podium' },
    { cmd: 'removeParticipant', participantId: ID },
    { cmd: 'restoreParticipant', participantId: ID },
    { cmd: 'end' },
  ])('accepts %j', (command) => {
    expect(controlCommand.parse(command)).toEqual(command);
  });

  it.each([
    { cmd: 'pause' },
    {},
    { cmd: 'goTo' },
    { cmd: 'goTo', index: -1 },
    { cmd: 'goTo', index: 1.5 },
    { cmd: 'goTo', index: 100 },
    { cmd: 'setJoinLocked' },
    { cmd: 'setBanner' },
    { cmd: 'setBlank', blank: 'yes' },
    { cmd: 'showStandings' },
    { cmd: 'showStandings', view: 'table' },
    { cmd: 'showStandings', view: 'leaderboard', top: 10 },
    { cmd: 'removeParticipant', participantId: 'x' },
    { cmd: 'restoreParticipant' },
    { cmd: 'next', index: 1 },
    { cmd: 'goTo', index: 1, locked: true },
    { cmd: 'setJoinLocked', locked: true, index: 1 },
    { cmd: 'removeParticipant', participantId: ID, a: 1 },
  ])('refuses %j', (command) => {
    expect(controlCommand.safeParse(command).success).toBe(false);
  });
});

describe('respondRequest', () => {
  it.each([null, 0, 'a', true, [1, [2]], { a: { b: [null] } }])(
    'accepts the payload %j',
    (payload) => {
      expect(respondRequest.parse({ slideId: ID, payload })).toEqual({ slideId: ID, payload });
    },
  );

  it('walks a deeply nested payload without overflowing the stack', () => {
    let payload: unknown = 1;
    for (let depth = 0; depth < 20_000; depth += 1) payload = [payload];

    expect(respondRequest.safeParse({ slideId: ID, payload }).success).toBe(true);
  });

  it.each([
    ['a missing payload', { slideId: ID }],
    ['an undefined inside', { slideId: ID, payload: [undefined] }],
    ['a binary value', { slideId: ID, payload: { file: Buffer.from('x') } }],
    ['an infinite number', { slideId: ID, payload: Number.POSITIVE_INFINITY }],
    ['a function', { slideId: ID, payload: () => 1 }],
    ['a non-UUID slide id', { slideId: 'x', payload: 1 }],
    ['an extra key', { slideId: ID, payload: 1, score: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(respondRequest.safeParse(value).success).toBe(false);
  });
});

describe('liveAck', () => {
  it.each([
    'forbidden',
    'invalid_command',
    'session_ended',
    'rate_limited',
    'not_current_slide',
    'answers_closed',
    'already_answered',
    'invalid_response',
  ])('accepts a failure with %s', (error) => {
    expect(liveAck.safeParse({ ok: false, error }).success).toBe(true);
  });

  it('accepts a success', () => {
    expect(liveAck.parse({ ok: true })).toEqual({ ok: true });
  });

  it.each([{ ok: false }, { ok: false, error: 'teapot' }, { ok: true, error: 'forbidden' }])(
    'refuses %j',
    (ack) => {
      expect(liveAck.safeParse(ack).success).toBe(false);
    },
  );
});

describe('handshake', () => {
  it.each(['host', 'participant', 'display'])('accepts the role %s', (role) => {
    expect(liveHandshake.safeParse({ sessionId: ID, role }).success).toBe(true);
  });

  it.each([
    { sessionId: ID, role: 'admin' },
    { sessionId: ID },
    { sessionId: 'x', role: 'host' },
    { sessionId: ID, role: 'host', token: 't' },
  ])('refuses %j', (handshake) => {
    expect(liveHandshake.safeParse(handshake).success).toBe(false);
  });

  it.each(['unauthorized', 'session_ended', 'participant_removed', 'unavailable'])(
    'accepts the connect error %s',
    (code) => {
      expect(liveConnectErrorCode.safeParse(code).success).toBe(true);
    },
  );

  it('refuses an unknown connect error', () => {
    expect(liveConnectErrorCode.safeParse('forbidden').success).toBe(false);
  });
});
