import { createSlideRegistry, type ControlCommand, type LiveAck } from '@synapse/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  answeringType,
  countingAggregator,
  fixtureDefinitions,
  fixtureResponse,
  type AnsweringOptions,
  type FixtureType,
} from '../../test/fixtures/slide-types.js';
import { createAuthSessionRepository } from '../auth/auth-session-repository.js';
import { createWorkspaceRepository } from '../workspaces/workspace-repository.js';
import type { Credential } from './access.js';
import {
  createRuntimeFixture,
  payloadsOf,
  type FakeClient,
  type FixtureSlide,
} from './live-runtime-test-support.js';
import { createMessageHandler } from './message-handler.js';
import type { ServerEvent } from './session-runtime.js';

const START = new Date('2026-12-24T18:00:00.000Z');
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000009';
const OK: LiveAck = { ok: true };
const no = (error: string): LiveAck => ({ ok: false, error }) as LiveAck;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});

afterEach(() => {
  vi.useRealTimers();
});

interface RoomOptions {
  type?: FixtureType | 'custom';
  config?: Record<string, unknown>;
  custom?: AnsweringOptions;
}

/**
 * On an open answering slide (index 1) with a host, a display, Ada and Grace connected, past every
 * throttle window and with their events cleared. Index 2 is a second answering slide.
 */
function room({ type = 'shared', config = { correct: 1 }, custom }: RoomOptions = {}) {
  const registry = createSlideRegistry([...fixtureDefinitions, answeringType('custom', custom)]);
  const slides: FixtureSlide[] = [
    { type: 'content', config: { title: 'a', body: '' } },
    { type: type as FixtureType, config },
    { type: 'answering', config: {} },
    { type: 'content', config: { title: 'd', body: '' } },
  ];
  const f = createRuntimeFixture(slides, registry);
  const run = (command: ControlCommand) => f.runtime.execute(command);
  run({ cmd: 'start' });
  run({ cmd: 'next' });
  const ada = f.addParticipant('Ada');
  const grace = f.addParticipant('Grace');
  const host = f.connectHost();
  const display = f.connectDisplay();
  const phone = f.connectParticipant(ada.id);
  const other = f.connectParticipant(grace.id, 'Grace');
  const clients = [host, display, phone, other];
  const clear = () => {
    for (const client of clients) client.events.length = 0;
  };
  vi.advanceTimersByTime(1000);
  clear();

  const slideId = f.slideIds[1] as string;
  /** Answers straight into the runtime; the returned list fills with the ack. */
  const answer = (participantId: string, choice: number, slide = slideId): LiveAck[] => {
    const acks: LiveAck[] = [];
    f.runtime.respond(participantId, { slideId: slide, payload: { choice } }, (ack) =>
      acks.push(ack),
    );
    return acks;
  };
  const stored = () =>
    f.sqlite
      .prepare(
        'SELECT participant_id AS participantId, slide_id AS slideId, payload, score, response_ms AS responseMs, submitted_at AS submittedAt, updated_at AS updatedAt FROM responses ORDER BY submitted_at, participant_id',
      )
      .all() as Record<string, unknown>[];
  const payloadOf = (participantId: string) =>
    stored().find((row) => row['participantId'] === participantId && row['slideId'] === slideId)?.[
      'payload'
    ];
  /** Makes storing an answer of this participant fail until the returned function is called. */
  const failAnswerWrites = (participantId: string, on: 'INSERT' | 'UPDATE' = 'INSERT') => {
    f.sqlite.exec(
      `CREATE TRIGGER zq_answer BEFORE ${on} ON responses WHEN NEW.participant_id = '${participantId}' BEGIN SELECT RAISE(ABORT, 'marker-database-text'); END`,
    );
    return () => void f.sqlite.exec('DROP TRIGGER zq_answer');
  };

  /** A socket's message handler, as the socket server wires it. */
  const socket = (credential: Credential) => {
    const disconnect = vi.fn();
    const handle = createMessageHandler({
      sessionId: f.sessionId,
      credential,
      access: {
        auth: { getSession: () => Promise.resolve(null) },
        authSessions: createAuthSessionRepository(f.db),
        memberships: createWorkspaceRepository(f.db),
        repository: f.repository,
        manager: f.manager,
        now: () => Date.now(),
      },
      runtime: f.runtime,
      client: { disconnect },
      logger: f.logger,
    });
    const send = (...args: unknown[]): LiveAck[] => {
      const acks: LiveAck[] = [];
      handle('respond', ...args, (ack: LiveAck) => acks.push(ack));
      return acks;
    };
    return { handle, send, disconnect };
  };
  const adaSocket = socket({ role: 'participant', participantId: ada.id, nickname: 'Ada' });

  return {
    ...f,
    run,
    ada,
    grace,
    host,
    display,
    phone,
    other,
    clients,
    clear,
    slideId,
    answer,
    stored,
    payloadOf,
    failAnswerWrites,
    socket,
    adaSocket,
  };
}

type Room = ReturnType<typeof room>;

const flushed = () => vi.advanceTimersByTime(25);
const settled = () => vi.advanceTimersByTime(1000);
const names = (client: FakeClient): ServerEvent[] => client.events.map(([name]) => name);
const votes = (results: Record<string, number>, total: number) => ({ votes: results, total });
const lastResults = (client: FakeClient) => payloadsOf(client, 'results').at(-1)?.['results'];
const responseOf = (client: FakeClient) =>
  (payloadsOf(client, 'state').at(-1)?.['me'] as { response: unknown } | undefined)?.response;
const logged = (f: Room, level: 'info' | 'error', event: string) =>
  vi.mocked(f.logger[level]).mock.calls.filter(([message]) => message === event);

describe('storing an answer (AC-1)', () => {
  it('stores one row after 25 ms and only then acks', () => {
    const f = room();
    const acks = f.answer(f.ada.id, 2);
    const at = Date.now();

    vi.advanceTimersByTime(24);
    const early = [f.stored().length, acks.length];
    vi.advanceTimersByTime(1);

    expect(early).toEqual([0, 0]);
    expect(acks).toEqual([OK]);
    expect(f.stored()).toEqual([
      {
        participantId: f.ada.id,
        slideId: f.slideId,
        payload: '{"choice":2}',
        score: null,
        responseMs: null,
        submittedAt: at,
        updatedAt: at,
      },
    ]);
  });

  it('stores an answer sent without an ack callback', () => {
    const f = room();

    f.adaSocket.handle('respond', { slideId: f.slideId, payload: { choice: 2 } });
    flushed();

    expect(f.payloadOf(f.ada.id)).toBe('{"choice":2}');
  });

  it('acks a valid message through the socket handler', () => {
    const f = room();

    const acks = f.adaSocket.send({ slideId: f.slideId, payload: { choice: 2 } });
    flushed();

    expect(acks).toEqual([OK]);
  });

  const request = (f: Room, over: object = {}) => ({
    slideId: f.slideId,
    payload: { choice: 2 },
    ...over,
  });

  it.each<[string, string, (f: Room) => unknown[]]>([
    ['no payload', 'invalid_response', (f) => [{ slideId: f.slideId }]],
    ['an unknown key', 'invalid_response', (f) => [request(f, { participantId: f.grace.id })]],
    ['two arguments', 'invalid_response', (f) => [request(f), request(f)]],
    ['a left slide', 'not_current_slide', (f) => [request(f, { slideId: f.slideIds[0] })]],
    ['a later slide', 'not_current_slide', (f) => [request(f, { slideId: f.slideIds[2] })]],
    ['an unknown slide', 'not_current_slide', (f) => [request(f, { slideId: UNKNOWN_ID })]],
    ['a payload of the wrong shape', 'invalid_response', (f) => [request(f, { payload: 'x' })]],
    [
      'the lobby',
      'not_current_slide',
      (f) => {
        f.sqlite.prepare("UPDATE sessions SET status = 'lobby'").run();
        const lobby = f.createRuntime();
        vi.spyOn(f.runtime, 'respond').mockImplementation((...args) => lobby.respond(...args));
        return [request(f)];
      },
    ],
    [
      'a content slide',
      'answers_closed',
      (f) => {
        f.run({ cmd: 'goTo', index: 3 });
        return [request(f, { slideId: f.slideIds[3] })];
      },
    ],
    [
      'an ended session',
      'session_ended',
      (f) => {
        f.repository.end(f.sessionId, new Date(), 'host');
        return [request(f)];
      },
    ],
    [
      'a deleted session',
      'session_ended',
      (f) => {
        f.sqlite.prepare('DELETE FROM sessions').run();
        return [request(f)];
      },
    ],
    [
      'a closed slide',
      'answers_closed',
      (f) => {
        f.run({ cmd: 'closeAnswers' });
        return [request(f)];
      },
    ],
    [
      'a malformed message to an ended session',
      'invalid_response',
      (f) => {
        f.repository.end(f.sessionId, new Date(), 'host');
        return [{}];
      },
    ],
    [
      'an invalid payload for a left slide',
      'not_current_slide',
      (f) => [request(f, { slideId: UNKNOWN_ID, payload: 'x' })],
    ],
    [
      'an invalid payload for a closed slide',
      'invalid_response',
      (f) => {
        f.run({ cmd: 'closeAnswers' });
        return [request(f, { payload: 'x' })];
      },
    ],
  ])('refuses %s with %s and stores nothing', (_name, code, arrange) => {
    const f = room();
    const args = arrange(f);

    const acks = f.adaSocket.send(...args);
    settled();

    expect(acks).toEqual([no(code)]);
    expect(f.stored()).toEqual([]);
    expect(f.adaSocket.disconnect).not.toHaveBeenCalled();
  });

  it('refuses a second answer when change is not allowed, also on a closed slide', () => {
    const f = room({ type: 'graded' });
    f.answer(f.ada.id, 1);
    flushed();
    f.run({ cmd: 'closeAnswers' });

    const acks = f.answer(f.ada.id, 2);
    settled();

    expect(acks).toEqual([no('already_answered')]);
    expect(f.payloadOf(f.ada.id)).toBe('{"choice":1}');
  });

  it.each<Credential>([
    { role: 'host', userId: 'u', authSessionId: 'a' },
    { role: 'display', tokenHash: 'h' },
  ])('refuses a $role as forbidden before reading the message, and keeps it', (credential) => {
    const f = room();
    const sender = f.socket(credential);

    const acks = sender.send('not a request');

    expect(acks).toEqual([no('forbidden')]);
    expect(sender.disconnect).not.toHaveBeenCalled();
  });

  it('answers the late message of a removed participant with forbidden and disconnects', () => {
    const f = room();
    f.run({ cmd: 'removeParticipant', participantId: f.ada.id });

    const acks = f.adaSocket.send({ slideId: f.slideId, payload: { choice: 2 } });
    settled();

    expect(acks).toEqual([no('forbidden')]);
    expect(f.adaSocket.disconnect).toHaveBeenCalledOnce();
    expect(f.stored()).toEqual([]);
  });

  it('answers a removed participant of an ended session with forbidden and disconnects', () => {
    const f = room();
    f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
    f.repository.end(f.sessionId, new Date(), 'host');

    const acks = f.adaSocket.send({ slideId: f.slideId, payload: { choice: 2 } });

    expect(acks).toEqual([no('forbidden')]);
    expect(f.adaSocket.disconnect).toHaveBeenCalledOnce();
  });

  it('stores and shows the answer as the response schema parsed it', () => {
    const f = room();

    f.adaSocket.send({ slideId: f.slideId, payload: { choice: 1, text: '  spaced  ' } });
    flushed();

    expect(f.payloadOf(f.ada.id)).toBe('{"choice":1,"text":"spaced"}');
    expect(responseOf(f.connectParticipant(f.ada.id))).toEqual({ choice: 1, text: 'spaced' });
  });

  it('logs a schema that throws by name only, and no payload that merely does not fit', () => {
    const f = room({
      type: 'custom',
      custom: {
        response: fixtureResponse.transform((response) => {
          if (response.choice === 9) throw new Error('marker-schema');
          return response;
        }),
      },
    });
    const send = (payload: unknown) => f.adaSocket.send({ slideId: f.slideId, payload });

    const misfit = send('x');
    const thrown = send({ choice: 9 });

    expect([misfit, thrown]).toEqual([[no('invalid_response')], [no('invalid_response')]]);
    expect(logged(f, 'error', 'live_response_schema_failed')).toEqual([
      [
        'live_response_schema_failed',
        {
          sessionId: f.sessionId,
          slideId: f.slideId,
          participantId: f.ada.id,
          error: { name: 'Error' },
        },
      ],
    ]);
  });

  it('keeps the other acks and the results when one ack throws', () => {
    const f = room();
    f.runtime.respond(f.ada.id, { slideId: f.slideId, payload: { choice: 1 } }, () => {
      throw new Error('marker-ack');
    });
    const acks = f.answer(f.grace.id, 2);

    flushed();

    expect(acks).toEqual([OK]);
    expect(lastResults(f.host)).toEqual(votes({ 1: 1, 2: 1 }, 2));
    expect(logged(f, 'error', 'live_response_ack_failed')).toHaveLength(1);
  });

  it('answers session_ended after the runtime ended', () => {
    const f = room();
    f.runtime.end('host');

    expect(f.answer(f.ada.id, 2)).toEqual([no('session_ended')]);
  });

  it.each([
    [-1, OK],
    [0, no('answers_closed')],
    [1, no('answers_closed')],
  ])('takes the deadline %i ms as %o although closing was not stored', (offset, expected) => {
    const f = room({ config: { limitMs: 30_000 } });
    const deadline = f.storedState().deadline as number;
    f.failStateWrites();
    vi.advanceTimersByTime(30_000 - 1000);
    vi.setSystemTime(deadline + offset);

    const acks = f.answer(f.ada.id, 2);
    flushed();

    expect(acks).toEqual([expected]);
  });
});

describe('me.response (AC-2)', () => {
  it('sends no state and keeps seq when an answer is stored', () => {
    const f = room();
    const { seq } = f.storedState();

    f.answer(f.ada.id, 2);
    settled();

    expect(f.clients.flatMap((client) => payloadsOf(client, 'state'))).toEqual([]);
    expect(f.storedState().seq).toBe(seq);
  });

  it('shows only the own answer after a reconnect', () => {
    const f = room();
    f.answer(f.ada.id, 2);

    const again = f.connectParticipant(f.ada.id);
    const grace = f.connectParticipant(f.grace.id, 'Grace');

    expect([responseOf(again), responseOf(grace)]).toEqual([{ choice: 2 }, null]);
  });

  it('shows the answer again when the host returns to the slide, not on another slide', () => {
    const f = room();
    f.answer(f.ada.id, 2);
    f.run({ cmd: 'next' });
    const away = responseOf(f.phone);

    f.run({ cmd: 'prev' });

    expect([away, responseOf(f.phone), responseOf(f.other)]).toEqual([null, { choice: 2 }, null]);
  });
});

describe('changing an answer (AC-3)', () => {
  it('replaces the row, keeps submitted_at and sends results but no counts', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    const first = Date.now();
    settled();
    f.clear();

    const acks = f.answer(f.ada.id, 2);
    const second = Date.now();
    settled();

    expect(acks).toEqual([OK]);
    expect(f.stored()).toMatchObject([
      { payload: '{"choice":2}', submittedAt: first, updatedAt: second },
    ]);
    expect(lastResults(f.host)).toEqual(votes({ 2: 1 }, 1));
    expect(payloadsOf(f.host, 'counts')).toEqual([]);
  });

  it('acks an equal payload on a closed slide and changes nothing', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    const first = Date.now();
    settled();
    f.run({ cmd: 'closeAnswers' });
    settled();
    f.clear();

    const acks = f.answer(f.ada.id, 1);
    settled();

    expect(acks).toEqual([OK]);
    expect(f.stored()).toMatchObject([{ updatedAt: first }]);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });

  it('takes the same payload with its keys in another order as unchanged', () => {
    const f = room();
    const send = (payload: object) => f.adaSocket.send({ slideId: f.slideId, payload });
    send({ choice: 1, text: 'a' });
    const first = Date.now();
    settled();
    f.clear();

    const acks = send({ text: 'a', choice: 1 });
    settled();

    expect(acks).toEqual([OK]);
    expect(f.stored()).toMatchObject([{ updatedAt: first }]);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });

  it('refuses a different payload on a closed slide', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    f.run({ cmd: 'closeAnswers' });

    const acks = f.answer(f.ada.id, 2);
    settled();

    expect(acks).toEqual([no('answers_closed')]);
    expect(f.payloadOf(f.ada.id)).toBe('{"choice":1}');
  });

  it('stores the last of two waiting answers and acks both', () => {
    const f = room();
    const first = f.answer(f.ada.id, 1);
    const at = Date.now();
    vi.advanceTimersByTime(10);

    const second = f.answer(f.ada.id, 2);
    vi.advanceTimersByTime(15);

    expect([first, second]).toEqual([[OK], [OK]]);
    expect(f.stored()).toMatchObject([
      { payload: '{"choice":2}', submittedAt: at, updatedAt: at + 10 },
    ]);
  });

  it.each([2, 1])(
    'answers a second tab with payload %i only after the first answer is stored',
    (choice) => {
      const f = room({ type: 'graded' });
      f.answer(f.ada.id, 1);
      const order: unknown[] = [];

      f.runtime.respond(f.ada.id, { slideId: f.slideId, payload: { choice } }, (ack) =>
        order.push(ack, f.payloadOf(f.ada.id)),
      );
      const early = order.length;
      flushed();

      expect(early).toBe(0);
      expect(order).toEqual([no('already_answered'), '{"choice":1}']);
    },
  );
});

describe('batches (AC-4)', () => {
  const crowd = (f: Room, size: number) =>
    Array.from({ length: size }, (_, index) => f.addParticipant(`P${index}`).id);

  it('stores the 100th waiting answer at once in one transaction', () => {
    const f = room();
    const ids = crowd(f, 100);
    const save = vi.spyOn(f.responses, 'save');

    const acks = ids.slice(0, 99).map((id) => f.answer(id, 1));
    const early = save.mock.calls.length;
    acks.push(f.answer(ids[99] as string, 1));

    expect(early).toBe(0);
    expect(save).toHaveBeenCalledOnce();
    expect(acks).toEqual(Array(100).fill([OK]));
    expect(f.stored()).toHaveLength(100);
  });

  it.each([
    ['at the same moment', 0, 2],
    ['over one second', 5, 40],
  ])('stores 200 answers %s, %i ms apart, in at most %i transactions', (_name, step, most) => {
    const f = room();
    const ids = crowd(f, 200);
    const save = vi.spyOn(f.responses, 'save');

    const acks = ids.map((id) => {
      const ack = f.answer(id, 1);
      vi.advanceTimersByTime(step);
      return ack;
    });
    flushed();

    expect(save.mock.calls.length).toBeLessThanOrEqual(most);
    expect(save.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(acks).toEqual(Array(200).fill([OK]));
    expect(f.stored()).toHaveLength(200);
  });

  it('runs no transaction when nothing is waiting', () => {
    const f = room();
    const save = vi.spyOn(f.responses, 'save');

    f.run({ cmd: 'closeAnswers' });
    settled();

    expect(save).not.toHaveBeenCalled();
  });

  it.each<[string, ServerEvent, (f: Room) => unknown]>([
    ['reveal', 'state', (f) => f.run({ cmd: 'revealResults' })],
    ['the next slide', 'state', (f) => f.run({ cmd: 'next' })],
    [
      'removing her',
      'removed',
      (f) => f.run({ cmd: 'removeParticipant', participantId: f.ada.id }),
    ],
    ['ending by command', 'ended', (f) => f.run({ cmd: 'end' }).finish?.()],
    [
      'ending over HTTP',
      'ended',
      (f) => {
        f.repository.end(f.sessionId, new Date(), 'host');
        f.manager.runtime(f.sessionId, () => f.runtime);
        f.manager.end(f.sessionId);
      },
    ],
  ])('stores and acks before %s', (_name, event, act) => {
    const f = room();
    const log: unknown[] = [];
    f.phone.send = (name) => void log.push(name);
    f.runtime.respond(f.ada.id, { slideId: f.slideId, payload: { choice: 1 } }, (ack) =>
      log.push(ack),
    );

    act(f);

    expect(log.indexOf(event)).toBeGreaterThan(0);
    expect(log.indexOf(event)).toBeGreaterThan(log.findIndex((entry) => typeof entry === 'object'));
    expect(f.stored()).toHaveLength(1);
  });

  it('stores before the deadline closes the slide', () => {
    const f = room({ config: { limitMs: 30_000 } });
    vi.advanceTimersByTime(30_000 - 1000 - 1);
    const acks = f.answer(f.ada.id, 1);
    const order: number[] = [];
    f.phone.send = (name) => void order.push(name === 'state' ? acks.length : -1);

    vi.advanceTimersByTime(1);

    expect(order[0]).toBe(1);
  });

  it.each(['restoreParticipant', 'join'])('stores before %s', (trigger) => {
    const f = room();
    f.run({ cmd: 'removeParticipant', participantId: f.grace.id });
    const acks = f.answer(f.ada.id, 1);

    if (trigger === 'join') f.connectParticipant(f.ada.id);
    else f.run({ cmd: 'restoreParticipant', participantId: f.grace.id });

    expect(acks).toEqual([OK]);
  });
});

describe('answers that cannot be stored (AC-5)', () => {
  it('stores the others of a failed batch and lets the failed one try again', () => {
    const f = room();
    const repair = f.failAnswerWrites(f.ada.id);
    const failed = f.answer(f.ada.id, 1);
    const kept = f.answer(f.grace.id, 2);
    settled();
    const afterFailure = { rows: f.stored().length, results: lastResults(f.host) };
    repair();

    const retried = f.answer(f.ada.id, 1);
    flushed();

    expect([failed, kept, retried]).toEqual([[], [OK], [OK]]);
    expect(afterFailure).toEqual({ rows: 1, results: votes({ 2: 1 }, 1) });
    expect(payloadsOf(f.host, 'counts').at(0)).toEqual({ participants: 2, responses: 1 });
    expect(logged(f, 'error', 'live_response_failed')).toEqual([
      [
        'live_response_failed',
        {
          sessionId: f.sessionId,
          slideId: f.slideId,
          participantId: f.ada.id,
          error: { name: expect.any(String), code: 'SQLITE_CONSTRAINT_TRIGGER' },
        },
      ],
    ]);
  });

  it('acks neither an answer that failed nor the message waiting for it', () => {
    const f = room({ type: 'graded' });
    f.failAnswerWrites(f.ada.id);

    const first = f.answer(f.ada.id, 1);
    const second = f.answer(f.ada.id, 2);
    settled();

    expect([first, second]).toEqual([[], []]);
    expect(f.stored()).toEqual([]);
  });

  it('keeps the earlier answer when its replacement fails', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    settled();
    f.failAnswerWrites(f.ada.id, 'UPDATE');
    f.clear();

    const acks = f.answer(f.ada.id, 2);
    settled();
    const again = f.connectParticipant(f.ada.id);
    const screen = f.connectDisplay();

    expect(acks).toEqual([]);
    expect(f.payloadOf(f.ada.id)).toBe('{"choice":1}');
    expect(responseOf(again)).toEqual({ choice: 1 });
    expect(lastResults(screen)).toEqual(votes({ 1: 1 }, 1));
    expect(payloadsOf(f.host, 'results')).toEqual([]);
  });

  it('runs the command although the waiting answer could not be stored', () => {
    const f = room();
    f.failAnswerWrites(f.ada.id);
    f.answer(f.ada.id, 1);

    const outcome = f.run({ cmd: 'revealResults' });

    expect(outcome.ack).toEqual(OK);
    expect(f.storedState().phase).toBe('results');
    expect(payloadsOf(f.phone, 'feedback')).toEqual([]);
  });

  it('drops waiting answers and pending sends and timers on dispose', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    flushed();
    f.answer(f.grace.id, 2);
    flushed();
    // `counts` and `results` for Grace's answer are now due, and a third answer is waiting.
    const acks = f.answer(f.ada.id, 2);
    const save = vi.spyOn(f.responses, 'save');
    f.clear();

    f.runtime.dispose();
    const timers = vi.getTimerCount();
    settled();

    expect(timers).toBe(0);
    expect(save).not.toHaveBeenCalled();
    expect(acks).toEqual([]);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });
});

describe('counts (AC-6)', () => {
  it('sends hosts only at most one per 250 ms, ending with the final numbers', () => {
    const f = room();
    const ids = Array.from({ length: 10 }, (_, index) => f.addParticipant(`P${index}`).id);

    for (const id of ids) {
      f.answer(id, 1);
      vi.advanceTimersByTime(10);
    }
    // The first was sent at 25 ms, so the second is due at 275 ms.
    vi.advanceTimersByTime(174);
    const before = payloadsOf(f.host, 'counts').length;
    vi.advanceTimersByTime(1);

    expect(before).toBe(1);
    expect(payloadsOf(f.host, 'counts')).toHaveLength(2);
    expect(payloadsOf(f.host, 'counts').at(-1)).toEqual({ participants: 12, responses: 10 });
    for (const client of [f.display, f.phone]) expect(names(client)).not.toContain('counts');
  });

  it('sends counts of the new slide after its state, never the old ones', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    flushed();
    f.answer(f.grace.id, 1);
    flushed();
    f.host.events.length = 0;

    f.run({ cmd: 'next' });
    vi.advanceTimersByTime(250);

    const after = f.host.events.slice(names(f.host).indexOf('state'));
    expect(after.filter(([name]) => name === 'counts')).toEqual([
      ['counts', { participants: 2, responses: 0 }],
    ]);
  });

  it('sends counts for a slide change although the numbers stay the same', () => {
    const f = room();

    f.run({ cmd: 'next' });
    vi.advanceTimersByTime(250);

    expect(payloadsOf(f.host, 'counts')).toEqual([{ participants: 2, responses: 0 }]);
  });

  /** Sends one `counts`, so the next one is held for the rest of the window. */
  const openWindow = (f: Room) => {
    f.addParticipant('Zoe');
    f.runtime.participantsChanged();
    f.clear();
  };

  it('sends nothing when a removal and a restore fall into one window', () => {
    const f = room();
    openWindow(f);

    f.run({ cmd: 'removeParticipant', participantId: f.grace.id });
    f.run({ cmd: 'restoreParticipant', participantId: f.grace.id });
    settled();

    expect(payloadsOf(f.host, 'counts')).toEqual([]);
  });

  it('corrects a host that connected while the numbers were different', () => {
    const f = room();
    openWindow(f);
    f.run({ cmd: 'removeParticipant', participantId: f.grace.id });
    const late = f.connectHost();

    f.run({ cmd: 'restoreParticipant', participantId: f.grace.id });
    settled();

    expect(payloadsOf(late, 'counts')).toEqual([
      { participants: 2, responses: 0 },
      { participants: 3, responses: 0 },
    ]);
  });

  it('sends nothing when a host connects after the numbers are back', () => {
    const f = room();
    openWindow(f);
    f.run({ cmd: 'removeParticipant', participantId: f.grace.id });
    f.run({ cmd: 'restoreParticipant', participantId: f.grace.id });

    f.connectHost();
    settled();

    expect(payloadsOf(f.host, 'counts')).toEqual([]);
  });

  it('sends counts after a join in the lobby', () => {
    const f = createRuntimeFixture();
    const host = f.connectHost();
    host.events.length = 0;

    f.addParticipant('Ada');
    f.runtime.participantsChanged();

    expect(payloadsOf(host, 'counts')).toEqual([{ participants: 1, responses: 0 }]);
  });
});

describe('results (AC-7)', () => {
  it('sends hosts and displays at most one per 250 ms with every answer in the last', () => {
    const f = room({ type: 'answering' });
    const ids = Array.from({ length: 10 }, (_, index) => f.addParticipant(`P${index}`).id);

    for (const id of ids) {
      f.answer(id, 1);
      vi.advanceTimersByTime(10);
    }
    const sent = () => [f.host, f.display].map((client) => payloadsOf(client, 'results').length);
    // The first was sent at 25 ms, so the second is due at 275 ms.
    vi.advanceTimersByTime(174);
    const before = sent();
    vi.advanceTimersByTime(1);

    expect(before).toEqual([1, 1]);
    expect(sent()).toEqual([2, 2]);
    for (const client of [f.host, f.display]) {
      expect(lastResults(client)).toEqual(votes({ 1: 10 }, 10));
    }
  });

  it('sends the same results again when the host returns to the slide', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    settled();
    f.clear();

    f.run({ cmd: 'goTo', index: 3 });
    f.run({ cmd: 'goTo', index: 1 });
    settled();

    for (const client of [f.host, f.display]) {
      expect(payloadsOf(client, 'results')).toEqual([
        { slideId: f.slideId, results: votes({ 1: 1 }, 1) },
      ]);
    }
  });

  it('sends empty results when an answering slide is entered', () => {
    const f = room();

    f.run({ cmd: 'next' });
    vi.advanceTimersByTime(250);

    for (const client of [f.host, f.display]) {
      expect(payloadsOf(client, 'results')).toEqual([
        { slideId: f.slideIds[2], results: votes({}, 0) },
      ]);
    }
  });

  it('drops results due for a left slide and sends them on return', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    flushed();
    f.answer(f.grace.id, 2);
    flushed();
    f.host.events.length = 0;

    f.run({ cmd: 'goTo', index: 3 });
    settled();
    const away = payloadsOf(f.host, 'results');
    f.run({ cmd: 'goTo', index: 1 });
    settled();

    expect(away).toEqual([]);
    expect(payloadsOf(f.host, 'results')).toEqual([
      { slideId: f.slideId, results: votes({ 1: 1, 2: 1 }, 2) },
    ]);
  });

  const resultsOf = (client: FakeClient) =>
    payloadsOf(client, 'results').map((event) => event['results']);

  it('corrects a display that connected while the results were different', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    flushed();
    f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
    const late = f.connectDisplay();

    f.run({ cmd: 'restoreParticipant', participantId: f.ada.id });
    settled();

    expect(resultsOf(late)).toEqual([votes({}, 0), votes({ 1: 1 }, 1)]);
  });

  it('corrects a participant who connected while the revealed results were different', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    settled();
    f.run({ cmd: 'revealResults' });
    f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
    const late = f.connectParticipant(f.grace.id, 'Grace');

    f.run({ cmd: 'restoreParticipant', participantId: f.ada.id });
    settled();

    expect(resultsOf(late)).toEqual([votes({}, 0), votes({ 1: 1 }, 1)]);
  });

  it('sends nothing when the results stay the same', () => {
    const f = room({
      type: 'custom',
      custom: { createAggregator: () => ({ ...countingAggregator(), results: () => 'same' }) },
    });

    f.answer(f.ada.id, 1);
    settled();

    expect(payloadsOf(f.host, 'results')).toEqual([]);
  });

  it.each(['open', 'closed'])(
    'gives participants of a sharing type no results while %s',
    (phase) => {
      const f = room();
      const acks = f.answer(f.ada.id, 1);
      if (phase === 'closed') f.run({ cmd: 'closeAnswers' });
      settled();

      const again = f.connectParticipant(f.ada.id);
      settled();

      expect(acks).toEqual([OK]);
      expect(lastResults(f.host)).toEqual(votes({ 1: 1 }, 1));
      expect(lastResults(f.display)).toEqual(votes({ 1: 1 }, 1));
      for (const client of [f.phone, f.other, again]) {
        expect(names(client)).not.toContain('results');
        expect(names(client)).not.toContain('feedback');
      }
    },
  );
});

describe('reveal (AC-8)', () => {
  it('gives each answering socket its own feedback after the state, and nobody else', () => {
    const f = room();
    const tab = f.connectParticipant(f.ada.id);
    f.answer(f.ada.id, 1);
    settled();
    for (const client of [...f.clients, tab]) client.events.length = 0;

    f.run({ cmd: 'revealResults' });

    for (const client of [f.phone, tab]) {
      expect(names(client).slice(0, 2)).toEqual(['state', 'feedback']);
      expect(payloadsOf(client, 'feedback')).toEqual([
        { slideId: f.slideId, feedback: { correct: true, choice: 1 } },
      ]);
    }
    for (const client of [f.host, f.display, f.other]) {
      expect(names(client)).not.toContain('feedback');
    }
  });

  it('sends shared results to every participant although hosts already have them', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    settled();
    f.clear();

    f.run({ cmd: 'revealResults' });
    vi.advanceTimersByTime(250);

    for (const client of [f.phone, f.other]) {
      expect(payloadsOf(client, 'results')).toEqual([
        { slideId: f.slideId, results: votes({ 1: 1 }, 1) },
      ]);
    }
    expect(payloadsOf(f.host, 'results')).toEqual([]);
  });

  it('sends no feedback and no results to participants for a type without them', () => {
    const f = room({ type: 'answering' });
    f.answer(f.ada.id, 1);
    settled();

    f.run({ cmd: 'revealResults' });
    settled();
    const again = f.connectParticipant(f.ada.id);

    for (const client of [f.phone, again]) {
      expect(names(client)).not.toContain('feedback');
      expect(names(client)).not.toContain('results');
    }
  });

  it('sends feedback and shared results again when the host returns', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    f.run({ cmd: 'revealResults' });
    f.run({ cmd: 'next' });
    settled();
    f.clear();

    f.run({ cmd: 'prev' });
    settled();

    expect(names(f.phone)).toEqual(['state', 'feedback', 'results']);
    expect(names(f.other)).toEqual(['state', 'results']);
  });

  it('sends nothing for a second reveal', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    f.run({ cmd: 'revealResults' });
    settled();
    f.clear();

    const outcome = f.run({ cmd: 'revealResults' });
    settled();

    expect(outcome.ack).toEqual(OK);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });

  it('skips only the participant whose feedback throws', () => {
    const f = room({
      type: 'custom',
      custom: {
        feedback: (_config, { choice }) => {
          if (choice === 1) throw new Error('marker-feedback');
          return { correct: false, choice };
        },
      },
    });
    f.answer(f.ada.id, 1);
    f.answer(f.grace.id, 2);

    f.run({ cmd: 'revealResults' });

    expect(names(f.phone)).not.toContain('feedback');
    expect(names(f.other)).toContain('feedback');
    expect(logged(f, 'error', 'live_feedback_failed')).toHaveLength(1);
    expect(JSON.stringify(vi.mocked(f.logger.error).mock.calls)).not.toContain('marker-');
  });
});

describe('on connect (AC-9)', () => {
  it.each<[string, 'host' | 'display' | 'participant', ServerEvent[]]>([
    ['open', 'host', ['state', 'participants', 'counts', 'results']],
    ['open', 'display', ['state', 'participants', 'results']],
    ['open', 'participant', ['state']],
    ['closed', 'participant', ['state']],
    ['results', 'participant', ['state', 'feedback', 'results']],
    ['lobby', 'host', ['state', 'participants', 'counts']],
  ])('in phase %s gives a %s %o', (phase, role, expected) => {
    const f = room();
    f.answer(f.ada.id, 1);
    if (phase === 'closed') f.run({ cmd: 'closeAnswers' });
    if (phase === 'results') f.run({ cmd: 'revealResults' });
    if (phase === 'lobby') f.sqlite.prepare("UPDATE sessions SET status = 'lobby'").run();
    const runtime = phase === 'lobby' ? f.createRuntime() : f.runtime;
    const events: ServerEvent[] = [];
    const identity =
      role === 'host'
        ? { role, userId: 'u' }
        : role === 'display'
          ? { role }
          : { role, participantId: f.ada.id, nickname: 'Ada' };

    runtime.join({ identity, send: (event) => void events.push(event), disconnect: () => {} });

    expect(events).toEqual(expected);
  });
});

describe('remove and restore (AC-10)', () => {
  /** Ada has answered slides 1 and 2, and slide 2 is current. */
  function twoSlides() {
    const f = room();
    f.answer(f.ada.id, 1);
    f.run({ cmd: 'next' });
    f.answer(f.ada.id, 2, f.slideIds[2]);
    settled();
    f.clear();
    return f;
  }

  it('takes the answers out of every slide and keeps the rows', () => {
    const f = twoSlides();

    f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
    settled();
    const current = lastResults(f.host);
    f.run({ cmd: 'prev' });
    settled();

    expect(current).toEqual(votes({}, 0));
    expect(lastResults(f.host)).toEqual(votes({}, 0));
    expect(payloadsOf(f.host, 'counts').at(-1)).toEqual({ participants: 1, responses: 0 });
    expect(f.stored()).toHaveLength(2);
  });

  it('counts them again on restore', () => {
    const f = twoSlides();
    f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
    settled();

    f.run({ cmd: 'restoreParticipant', participantId: f.ada.id });
    settled();
    const current = lastResults(f.host);
    f.run({ cmd: 'prev' });
    settled();

    expect(current).toEqual(votes({ 2: 1 }, 1));
    expect(lastResults(f.host)).toEqual(votes({ 1: 1 }, 1));
    expect(responseOf(f.connectParticipant(f.ada.id))).toEqual({ choice: 1 });
  });

  it('updates the remaining participants during results', () => {
    const f = room();
    f.answer(f.ada.id, 1);
    f.answer(f.grace.id, 2);
    f.run({ cmd: 'revealResults' });
    settled();
    f.clear();

    f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
    settled();

    expect(lastResults(f.other)).toEqual(votes({ 2: 1 }, 1));
    expect(names(f.phone)).toEqual(['removed']);
  });

  it('sends counts but no results for someone without answers', () => {
    const f = twoSlides();

    f.run({ cmd: 'removeParticipant', participantId: f.grace.id });
    settled();
    f.run({ cmd: 'restoreParticipant', participantId: f.grace.id });
    settled();

    expect(payloadsOf(f.host, 'counts')).toHaveLength(2);
    expect(payloadsOf(f.host, 'results')).toEqual([]);
  });
});

describe('failing slide types (AC-11)', () => {
  const failing = (member: 'create' | 'add' | 'remove' | 'results') => {
    const fail = (): never => {
      throw new Error('marker-aggregator');
    };
    return room({
      type: 'custom',
      custom: {
        createAggregator:
          member === 'create' ? fail : () => ({ ...countingAggregator(), [member]: fail }),
      },
    });
  };

  it.each([
    ['create', []],
    // A rebuild leaves out the answer that throws, so there are results without it.
    ['add', ['results']],
    ['results', []],
  ] as const)('keeps storing and controlling the session when %s throws', (member, results) => {
    const f = failing(member);
    const acks = f.answer(f.ada.id, 1);
    settled();
    const outcome = f.run({ cmd: 'closeAnswers' });
    f.run({ cmd: 'next' });
    f.run({ cmd: 'prev' });
    settled();
    f.clear();

    const screen = f.connectDisplay();
    const host = f.connectHost();

    expect(acks).toEqual([OK]);
    expect(outcome.ack).toEqual(OK);
    expect(names(screen)).toEqual(['state', 'participants', ...results]);
    expect(names(host)).toEqual(['state', 'participants', 'counts', ...results]);
    expect(logged(f, 'error', 'live_aggregator_failed').length).toBeGreaterThan(0);
    expect(JSON.stringify(vi.mocked(f.logger.error).mock.calls)).not.toContain('marker-');
  });

  it('removes the participant although remove throws', () => {
    const f = failing('remove');
    f.answer(f.ada.id, 1);
    settled();
    f.clear();

    const outcome = f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
    settled();

    expect(outcome.ack).toEqual(OK);
    expect(names(f.host)).toEqual(['participants', 'counts']);
    expect(logged(f, 'error', 'live_aggregator_failed')).toHaveLength(1);
  });

  it('builds the aggregate again when a socket connects after a failure', () => {
    let failures = 1;
    const f = room({
      type: 'custom',
      custom: {
        createAggregator: () => {
          const real = countingAggregator();
          return {
            ...real,
            add: (id, response) => {
              if (failures > 0) {
                failures -= 1;
                throw new Error('once');
              }
              real.add(id, response);
            },
          };
        },
      },
    });
    f.answer(f.ada.id, 1);
    settled();

    const screen = f.connectDisplay();

    expect(lastResults(screen)).toEqual(votes({ 1: 1 }, 1));
  });
});

const LIMIT = 20_000;
const BAD = no('invalid_response');

/** A room on a scored slide type; `clock` puts the server `offset` ms after the slide opened. */
function scoredRoom(custom: AnsweringOptions = {}, config: Record<string, unknown> = {}) {
  const score = vi.fn<NonNullable<AnsweringOptions['score']>>(
    (_config, { choice }) => choice * 100,
  );
  const f = room({
    type: 'custom',
    config: { limitMs: LIMIT, ...config },
    custom: { allowAnswerChange: true, score, ...custom },
  });
  const opening = (f.storedState().deadline ?? Date.now() + LIMIT) - LIMIT;
  const clock = (offset: number) => vi.setSystemTime(opening + offset);
  const scores = () => f.stored().map((row) => [row['score'], row['responseMs']]);
  return { ...f, score, clock, scores };
}

/** What a failure of a slide type member logs: ids and the error name, nothing else. */
const failureLine = (f: Room, event: string, name = 'Error') => [
  event,
  { sessionId: f.sessionId, slideId: f.slideId, participantId: f.ada.id, error: { name } },
];
const errorLines = (f: Room) => vi.mocked(f.logger.error).mock.calls;
const fail = (): never => {
  throw new Error('marker-member');
};

describe('the slide check (story 100 AC-1)', () => {
  const onlyListed = () =>
    vi.fn((_config: unknown, { choice }: { choice: number }) => choice === 1);

  it('refuses an answer the slide does not accept, then takes a fitting one', () => {
    const accepts = onlyListed();
    const f = scoredRoom({ acceptsResponse: accepts });

    const refused = f.answer(f.ada.id, 2);
    settled();
    const afterRefusal = f.stored().length;
    const accepted = f.answer(f.ada.id, 1);
    flushed();

    expect([refused, afterRefusal, accepted]).toEqual([[BAD], 0, [OK]]);
    expect(f.score).toHaveBeenCalledOnce();
  });

  it('gets the config of the slide and the answer as the schema parsed it', () => {
    const accepts = onlyListed();
    const f = scoredRoom({ acceptsResponse: accepts });

    f.adaSocket.send({ slideId: f.slideId, payload: { choice: 1, text: '  spaced  ' } });

    expect(accepts).toHaveBeenCalledWith({ limitMs: LIMIT }, { choice: 1, text: 'spaced' });
  });

  it('is not called for an answer that fails the schema', () => {
    const accepts = onlyListed();
    const f = scoredRoom({ acceptsResponse: accepts });

    const acks = f.adaSocket.send({ slideId: f.slideId, payload: 'x' });

    expect(acks).toEqual([BAD]);
    expect(accepts).not.toHaveBeenCalled();
  });

  it('comes before the earlier answer and the closed slide, and leaves the answer', () => {
    const f = scoredRoom({ acceptsResponse: onlyListed(), allowAnswerChange: false });
    f.answer(f.ada.id, 1);
    flushed();
    f.run({ cmd: 'closeAnswers' });

    const acks = f.answer(f.ada.id, 2);
    settled();

    expect(acks).toEqual([BAD]);
    expect(f.payloadOf(f.ada.id)).toBe('{"choice":1}');
  });

  it('refuses the answer when it throws and logs ids and the error name only', () => {
    const f = scoredRoom({ acceptsResponse: fail });

    const acks = f.answer(f.ada.id, 2);
    settled();

    expect(acks).toEqual([BAD]);
    expect(f.stored()).toEqual([]);
    expect(f.score).not.toHaveBeenCalled();
    expect(errorLines(f)).toEqual([failureLine(f, 'live_response_check_failed')]);
  });

  it('logs a ZodError of the check too, unlike one of the schema', () => {
    // A check that parses with a schema of its own, and fails.
    const f = scoredRoom({ acceptsResponse: () => z.boolean().parse('marker-member') });

    const acks = f.answer(f.ada.id, 2);
    settled();

    expect(acks).toEqual([BAD]);
    expect(errorLines(f)).toEqual([failureLine(f, 'live_response_check_failed', 'ZodError')]);
  });
});

describe('scoring an answer (story 100 AC-2)', () => {
  it.each([875, 0, -5])('stores the score %i with the answer before the plain ack', (value) => {
    const f = scoredRoom({ score: () => value });
    const atAck: unknown[] = [];

    f.runtime.respond(f.ada.id, { slideId: f.slideId, payload: { choice: 1 } }, (ack) =>
      atAck.push(ack, f.stored()[0]?.['score']),
    );
    settled();

    expect(atAck).toEqual([OK, value]);
    const events = f.clients.flatMap(names);
    expect(events).not.toContain('state');
    expect(events).not.toContain('feedback');
  });

  it.each<[string, (f: Room) => LiveAck[]]>([
    ['a left slide', (f) => f.answer(f.ada.id, 1, f.slideIds[0])],
    ['a payload of the wrong shape', (f) => f.adaSocket.send({ slideId: f.slideId, payload: 'x' })],
    [
      'a closed slide',
      (f) => {
        f.run({ cmd: 'closeAnswers' });
        return f.answer(f.ada.id, 1);
      },
    ],
    [
      'a removed participant',
      (f) => {
        f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
        return f.adaSocket.send({ slideId: f.slideId, payload: { choice: 1 } });
      },
    ],
    [
      'an ended session',
      (f) => {
        f.repository.end(f.sessionId, new Date(), 'host');
        return f.adaSocket.send({ slideId: f.slideId, payload: { choice: 1 } });
      },
    ],
  ])('does not score %s', (_name, act) => {
    const f = scoredRoom();

    const acks = act(f);
    settled();

    expect(acks).toMatchObject([{ ok: false }]);
    expect(f.score).not.toHaveBeenCalled();
  });

  it.each<[string, string, () => number]>([
    ['throws', 'Error', fail],
    ['returns NaN', 'InvalidScoreError', () => Number.NaN],
    ['returns 1.5', 'InvalidScoreError', () => 1.5],
    ['returns no number', 'InvalidScoreError', () => '7' as unknown as number],
  ])('refuses only the answer for which score %s', (_name, errorName, broken) => {
    const f = scoredRoom({ score: (_config, { choice }) => (choice === 1 ? broken() : 7) });

    const failed = f.answer(f.ada.id, 1);
    const kept = f.answer(f.grace.id, 2);
    settled();

    expect([failed, kept]).toEqual([[BAD], [OK]]);
    expect(f.stored()).toMatchObject([{ participantId: f.grace.id, score: 7 }]);
    expect(errorLines(f)).toEqual([failureLine(f, 'live_response_score_failed', errorName)]);
  });

  it('refuses the answer without scoring it when the time limit throws', () => {
    const timeLimitMs = vi.fn((): number | null => LIMIT);
    const f = scoredRoom({ timeLimitMs });
    timeLimitMs.mockImplementation(fail);

    const acks = f.answer(f.ada.id, 1);
    settled();

    expect(acks).toEqual([BAD]);
    expect(f.stored()).toEqual([]);
    expect(f.score).not.toHaveBeenCalled();
    expect(errorLines(f)).toEqual([failureLine(f, 'live_response_score_failed')]);
  });

  it('does not ask for the time limit of a type without score', () => {
    const timeLimitMs = vi.fn((): number | null => LIMIT);
    const f = room({ type: 'custom', custom: { timeLimitMs } });
    timeLimitMs.mockClear();

    f.answer(f.ada.id, 1);
    flushed();

    expect(timeLimitMs).not.toHaveBeenCalled();
    expect(f.stored()).toMatchObject([{ score: null, responseMs: null }]);
  });
});

describe('the answer time (story 100 AC-3)', () => {
  it.each([
    [-1000, 0],
    [0, 0],
    [5000, 5000],
    [LIMIT - 1, LIMIT - 1],
  ])('takes an answer %i ms after the opening as %i ms', (offset, elapsedMs) => {
    const f = scoredRoom();
    f.clock(offset);

    f.answer(f.ada.id, 1);
    flushed();

    expect(f.score).toHaveBeenCalledWith(
      { limitMs: LIMIT },
      { choice: 1 },
      { elapsedMs, limitMs: LIMIT },
    );
    expect(f.scores()).toEqual([[100, elapsedMs]]);
  });

  it('refuses an answer at the deadline without scoring it', () => {
    const f = scoredRoom();
    f.clock(LIMIT);

    const acks = f.answer(f.ada.id, 1);
    flushed();

    expect(acks).toEqual([no('answers_closed')]);
    expect(f.score).not.toHaveBeenCalled();
    expect(f.stored()).toEqual([]);
  });

  it('stores no time for a slide opened without a deadline, whatever the limit is later', () => {
    // `null` at the opening, so the slide has no deadline; a limit when the answer is timed.
    let limit: number | null = null;
    const f = scoredRoom({ timeLimitMs: () => limit });
    limit = LIMIT;

    f.answer(f.ada.id, 1);
    flushed();

    expect(f.score.mock.calls[0]?.[2]).toEqual({ elapsedMs: 0, limitMs: null });
    expect(f.scores()).toEqual([[100, null]]);
  });

  it('counts from the first opening after the host left and returned', () => {
    const f = scoredRoom();
    f.clock(3000);
    f.run({ cmd: 'next' });
    f.clock(6000);
    f.run({ cmd: 'prev' });
    f.clock(8000);

    f.answer(f.ada.id, 1);
    flushed();

    expect(f.scores()).toEqual([[100, 8000]]);
  });

  it.each<[string, AnsweringOptions]>([
    ['returns null', { timeLimitMs: () => null }],
    ['is absent', { timeLimitMs: null }],
  ])('stores no time when the time limit %s', (_name, custom) => {
    const f = scoredRoom(custom);

    f.answer(f.ada.id, 1);
    flushed();

    expect(f.score.mock.calls[0]?.[2]).toEqual({ elapsedMs: 0, limitMs: null });
    expect(f.scores()).toEqual([[100, null]]);
  });

  it.each(['elapsedMs', 'score'])('refuses a message that brings its own %s', (key) => {
    const f = scoredRoom();

    const acks = f.adaSocket.send({ slideId: f.slideId, payload: { choice: 1 }, [key]: 1 });
    settled();

    expect(acks).toEqual([BAD]);
    expect(f.stored()).toEqual([]);
    expect(f.score).not.toHaveBeenCalled();
  });
});

describe('changing a scored answer (story 100 AC-4)', () => {
  /** Ada's answer 1 is stored 2000 ms after the opening. */
  function answered(custom: AnsweringOptions = {}) {
    const f = scoredRoom(custom);
    f.clock(2000);
    const at = Date.now();
    f.answer(f.ada.id, 1);
    flushed();
    f.clock(9000);
    return { ...f, at };
  }

  it('replaces payload, score, time and updated_at and keeps submitted_at', () => {
    const f = answered();

    f.answer(f.ada.id, 2);
    const changedAt = Date.now();
    flushed();

    expect(f.stored()).toMatchObject([
      {
        payload: '{"choice":2}',
        score: 200,
        responseMs: 9000,
        submittedAt: f.at,
        updatedAt: changedAt,
      },
    ]);
  });

  it('stores the score and time of the last of two waiting answers', () => {
    const f = scoredRoom();
    f.clock(2000);
    const first = f.answer(f.ada.id, 1);
    f.clock(2010);

    const second = f.answer(f.ada.id, 2);
    flushed();

    expect([first, second]).toEqual([[OK], [OK]]);
    expect(f.scores()).toEqual([[200, 2010]]);
  });

  it('keeps score, time and updated_at for an equal answer', () => {
    const f = answered();

    const acks = f.answer(f.ada.id, 1);
    settled();

    expect(acks).toEqual([OK]);
    expect(f.stored()).toMatchObject([{ score: 100, responseMs: 2000, updatedAt: f.at }]);
    expect(f.score).toHaveBeenCalledOnce();
  });

  it('keeps the first score when a second answer is not allowed', () => {
    const f = answered({ allowAnswerChange: false });

    const acks = f.answer(f.ada.id, 2);
    settled();

    expect(acks).toEqual([no('already_answered')]);
    expect(f.scores()).toEqual([[100, 2000]]);
    expect(f.score).toHaveBeenCalledOnce();
  });

  it('keeps the earlier payload, score and time when storing the change fails', () => {
    const f = answered();
    f.failAnswerWrites(f.ada.id, 'UPDATE');

    const acks = f.answer(f.ada.id, 2);
    settled();

    expect(acks).toEqual([]);
    expect(f.stored()).toMatchObject([{ payload: '{"choice":1}', score: 100, responseMs: 2000 }]);
  });

  it('stores nothing when a replaced waiting answer fails, and takes a later one', () => {
    const f = scoredRoom();
    const repair = f.failAnswerWrites(f.ada.id);
    const first = f.answer(f.ada.id, 1);
    const second = f.answer(f.ada.id, 2);
    settled();
    const afterFailure = f.stored().length;
    repair();

    const third = f.answer(f.ada.id, 2);
    flushed();

    expect([first, second, afterFailure, third]).toEqual([[], [], 0, [OK]]);
  });
});

describe('feedback with the score (story 100 AC-6)', () => {
  const echo: NonNullable<AnsweringOptions['feedback']> = (_config, { choice }, { score }) => ({
    correct: true,
    choice,
    score,
  });
  const scoreSent = (client: FakeClient) =>
    payloadsOf(client, 'feedback').map(
      (event) => (event['feedback'] as { score: number | null }).score,
    );

  it('passes the stored score at the reveal, on return and on connect, without scoring', () => {
    const f = scoredRoom({ feedback: echo });
    f.answer(f.ada.id, 1);
    flushed();
    // Unlike anything `score` returns, so a second scoring would show.
    f.sqlite.prepare('UPDATE responses SET score = 42').run();

    f.run({ cmd: 'revealResults' });
    f.run({ cmd: 'next' });
    f.run({ cmd: 'prev' });
    const late = f.connectParticipant(f.ada.id);

    expect(scoreSent(f.phone)).toEqual([42, 42]);
    expect(scoreSent(late)).toEqual([42]);
    expect(f.score).toHaveBeenCalledOnce();
    expect(names(f.other)).not.toContain('feedback');
  });

  it('passes null for a type without score', () => {
    const f = room({ type: 'custom', custom: { feedback: echo } });
    f.answer(f.ada.id, 1);

    f.run({ cmd: 'revealResults' });

    expect(scoreSent(f.phone)).toEqual([null]);
  });
});

describe('types with one of the new members (story 100 AC-8)', () => {
  it('stores no score for a type that only checks answers', () => {
    const f = room({ type: 'custom', custom: { acceptsResponse: () => true } });

    const acks = f.answer(f.ada.id, 1);
    flushed();

    expect(acks).toEqual([OK]);
    expect(f.stored()).toMatchObject([{ score: null, responseMs: null }]);
  });

  it('accepts every answer that fits the schema for a type that only scores', () => {
    const f = scoredRoom();

    const acks = f.answer(f.ada.id, 99);
    flushed();

    expect(acks).toEqual([OK]);
    expect(f.scores()).toMatchObject([[9900, expect.any(Number)]]);
  });
});

describe('logs (AC-11)', () => {
  it('logs refused and stored answers by code, ids and batch size only', () => {
    const f = room();

    f.adaSocket.send({ slideId: f.slideId, payload: { choice: 1, text: 'marker-payload' } });
    flushed();
    f.run({ cmd: 'closeAnswers' });
    f.adaSocket.send({ slideId: f.slideId, payload: { choice: 2, text: 'marker-payload' } });

    expect(logged(f, 'info', 'live_responses_stored')).toEqual([
      ['live_responses_stored', { sessionId: f.sessionId, size: 1, result: 'ok' }],
    ]);
    expect(logged(f, 'info', 'live_response')).toEqual([
      [
        'live_response',
        {
          sessionId: f.sessionId,
          slideId: f.slideId,
          participantId: f.ada.id,
          result: 'answers_closed',
        },
      ],
    ]);
    const lines = [f.logger.debug, f.logger.info, f.logger.warn, f.logger.error].map(
      (level) => vi.mocked(level).mock.calls,
    );
    expect(JSON.stringify(lines)).not.toMatch(/marker-|Ada/);
  });
});
