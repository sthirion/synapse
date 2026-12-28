import { randomUUID } from 'node:crypto';
import { createSlideRegistry } from '@synapse/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  answeringType,
  fixtureDefinitions,
  type AnsweringOptions,
} from '../../test/fixtures/slide-types.js';
import {
  OK,
  contentSlide,
  failAnswerWrites,
  holdAnswers,
  liveRoom,
  refused,
  slide,
  storedResponses,
  totalOf,
} from './socket-responses-spec-support.js';
import { registerSocketCleanup, type TestClient } from './socket-spec-support.js';

/** Story 100 over real sockets: the slide check, the score, the answer time and feedback. */

registerSocketCleanup();
afterEach(() => void vi.restoreAllMocks());

const LIMIT = 20_000;
const BAD = refused('invalid_response');
const ONE = { choice: 1 };
const TWO = { choice: 2 };

type Members = Required<AnsweringOptions>;

const echo: Members['feedback'] = (_config, { choice }, { score }) => ({
  correct: true,
  choice,
  score,
});

interface Options {
  names?: string[];
  limitMs?: number;
}

/**
 * A room on a `scored` slide with exactly these members, and a second slide without answers. The
 * server's clock follows the real one until `clock` puts it this long after the slide opened.
 */
async function customRoom(
  members: AnsweringOptions,
  { names = ['Ada'], limitMs = LIMIT }: Options = {},
) {
  let at: number | undefined;
  const room = await liveRoom([slide('scored', limitMs), contentSlide], {
    names,
    app: {
      slideRegistry: createSlideRegistry([...fixtureDefinitions, answeringType('scored', members)]),
      now: () => new Date(at ?? Date.now()),
    },
  });
  const deadline = room.t.storedState(room.session.id)['deadline'] as number | null;
  const clock = (offset: number): number => (at = (deadline ?? 0) - limitMs + offset);
  const scores = () => storedResponses(room.t).map((row) => [row.score, row.response_ms]);
  return { ...room, clock, scores };
}

/** A room whose type scores `choice * 100`, with a spy on `score`. */
async function scoredRoom(members: AnsweringOptions = {}, options: Options = {}) {
  const score = vi.fn<Members['score']>((_config, { choice }) => choice * 100);
  const room = await customRoom({ score, ...members }, options);
  return { ...room, score };
}

type Room = Awaited<ReturnType<typeof scoredRoom>>;

/** The error lines without their time. */
const errorLines = (room: { t: Room['t'] }) =>
  room.t
    .entries()
    .filter((entry) => entry['level'] === 'error')
    .map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'time')));

const failureLine = (
  room: { session: { id: string }; slideId: string; ada: { id: string } },
  msg: string,
  name = 'Error',
) => ({
  level: 'error',
  msg,
  sessionId: room.session.id,
  slideId: room.slideId,
  participantId: room.ada.id,
  error: { name },
});

/** The log text without ids and times, whose digits could look like a marker. */
const logText = (room: { t: Room['t'] }): string =>
  room.t.lines
    .join('')
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '')
    .replace(/"time":("[^"]*"|\d+)/g, '');

const fail = (): never => {
  throw new Error('marker-member');
};

const emptyCounts = async (room: { host: TestClient; quiet: () => Promise<void> }) => {
  await room.quiet();
  expect(room.host.all('counts')).toEqual([]);
  expect(room.host.all('results')).toEqual([]);
};

describe('the slide check (story 100 AC-1)', () => {
  const onlyOne = () => vi.fn<Members['acceptsResponse']>((_config, { choice }) => choice === 1);

  it('refuses an answer the slide does not accept, then takes a fitting one', async () => {
    // Given
    const accepts = onlyOne();
    const room = await scoredRoom({ acceptsResponse: accepts });

    // When
    const first = await room.phone.respond(room.slideId, TWO);
    await emptyCounts(room);
    const afterRefusal = storedResponses(room.t);
    const second = await room.phone.respond(room.slideId, ONE);

    // Then
    expect([first, second]).toEqual([BAD, OK]);
    expect(afterRefusal).toEqual([]);
    expect(room.score).toHaveBeenCalledOnce();
    expect(accepts.mock.calls[0]).toEqual([
      { title: 'Quiz', correct: 1, secret: 'marker-secret', limitMs: LIMIT },
      TWO,
    ]);
    expect(errorLines(room)).toEqual([]);
  });

  it('refuses it as invalid_response on a closed slide and keeps the earlier answer', async () => {
    // Given
    const room = await scoredRoom({ acceptsResponse: onlyOne() });
    await room.phone.respond(room.slideId, ONE);
    await room.host.command({ cmd: 'closeAnswers' });
    const before = storedResponses(room.t);

    // When
    const ack = await room.phone.respond(room.slideId, TWO);

    // Then
    expect(ack).toEqual(BAD);
    expect(storedResponses(room.t)).toEqual(before);
  });

  it('is not called for an answer that fails the schema', async () => {
    // Given
    const accepts = onlyOne();
    const room = await scoredRoom({ acceptsResponse: accepts });

    // When
    const ack = await room.phone.respond(room.slideId, { choice: 'x' });

    // Then
    expect(ack).toEqual(BAD);
    expect(accepts).not.toHaveBeenCalled();
    expect(room.score).not.toHaveBeenCalled();
  });

  it('refuses the answer when it throws and logs one error with ids and the name', async () => {
    // Given
    const room = await scoredRoom({ acceptsResponse: fail });

    // When
    const ack = await room.phone.respond(room.slideId, { choice: 1, text: 'marker-answer' });

    // Then
    expect(ack).toStrictEqual(BAD);
    await emptyCounts(room);
    expect(storedResponses(room.t)).toEqual([]);
    expect(room.score).not.toHaveBeenCalled();
    expect(errorLines(room)).toEqual([failureLine(room, 'live_response_check_failed')]);
    expect(logText(room)).not.toContain('marker-');
  });
});

describe('the stored score (story 100 AC-2)', () => {
  it.each([875, 0])('holds %i with the answer when the plain ack arrives', async (value) => {
    // Given
    const room = await scoredRoom({ score: () => value });
    const atAck: unknown[] = [];

    // When
    await new Promise<void>((resolve) =>
      room.phone.socket.emit('respond', { slideId: room.slideId, payload: ONE }, (ack: unknown) => {
        atAck.push(ack, storedResponses(room.t)[0]?.score);
        resolve();
      }),
    );
    await totalOf(room.host, 1);

    // Then
    expect(atAck).toStrictEqual([OK, value]);
    expect(room.clients.flatMap((client) => client.all('state'))).toEqual([]);
    expect(room.phone.all('feedback')).toEqual([]);
  });

  it.each<[string, string, (room: Room) => Promise<unknown>, AnsweringOptions?]>([
    ['a host', 'forbidden', (r) => r.host.respond(r.slideId, ONE)],
    ['a display', 'forbidden', (r) => r.display.respond(r.slideId, ONE)],
    [
      'an ended session',
      'session_ended',
      (r) => {
        r.t.live.repository.end(r.session.id, new Date(), 'host');
        return r.phone.respond(r.slideId, ONE);
      },
    ],
    ['another slide', 'not_current_slide', (r) => r.phone.respond(randomUUID(), ONE)],
    ['a wrong shape', 'invalid_response', (r) => r.phone.respond(r.slideId, { choice: 'x' })],
    [
      'a refused answer',
      'invalid_response',
      (r) => r.phone.respond(r.slideId, ONE),
      { acceptsResponse: () => false },
    ],
    [
      'a closed slide',
      'answers_closed',
      async (r) => {
        await r.host.command({ cmd: 'closeAnswers' });
        return r.phone.respond(r.slideId, ONE);
      },
    ],
  ])('never scores %s', async (_name, error, act, members) => {
    // Given
    const room = await scoredRoom(members);

    // When
    const ack = await act(room);

    // Then
    expect(ack).toEqual(refused(error));
    expect(room.score).not.toHaveBeenCalled();
    expect(storedResponses(room.t)).toEqual([]);
  });

  it('never scores a second answer and keeps the first score', async () => {
    // Given
    const room = await scoredRoom();
    await room.phone.respond(room.slideId, ONE);
    const before = storedResponses(room.t);

    // When
    const ack = await room.phone.respond(room.slideId, TWO);

    // Then
    expect(ack).toEqual(refused('already_answered'));
    expect(room.score).toHaveBeenCalledOnce();
    expect(storedResponses(room.t)).toEqual(before);
  });

  it('never scores a removed participant, who is disconnected', async () => {
    // Given: removed behind the runtime, like a message that was already queued
    const room = await scoredRoom();
    room.t.sqlite
      .prepare("UPDATE participants SET status = 'removed' WHERE id = ?")
      .run(room.ada.id);

    // When
    const ack = await room.phone.respond(room.slideId, ONE);
    await room.phone.next('disconnect');

    // Then
    expect(ack).toEqual(refused('forbidden'));
    expect(room.phone.socket.connected).toBe(false);
    expect(room.score).not.toHaveBeenCalled();
    expect(storedResponses(room.t)).toEqual([]);
  });

  it.each<[string, string, () => number]>([
    ['throws', 'Error', fail],
    ['returns NaN', 'InvalidScoreError', () => Number.NaN],
    ['returns 1.5', 'InvalidScoreError', () => 1.5],
  ])('refuses only the answer for which score %s', async (_name, errorName, broken) => {
    // Given
    const room = await scoredRoom(
      { score: (_config, { choice }) => (choice === 1 ? broken() : 7) },
      { names: ['Ada', 'Grace'] },
    );

    // When
    const failed = await room.phone.respond(room.slideId, { choice: 1, text: 'marker-answer' });
    const kept = await room.gracePhone.respond(room.slideId, TWO);

    // Then
    expect([failed, kept]).toEqual([BAD, OK]);
    expect(await totalOf(room.host, 1)).toMatchObject({ results: { votes: { 2: 1 } } });
    expect(storedResponses(room.t)).toMatchObject([{ participant_id: room.grace.id, score: 7 }]);
    expect(errorLines(room)).toEqual([failureLine(room, 'live_response_score_failed', errorName)]);
    expect(logText(room)).not.toContain('marker-');
  });

  it('refuses the answer before scoring when the time limit throws', async () => {
    // Given: opening the slide reads the limit too, so it throws only afterwards
    const timeLimitMs = vi.fn<NonNullable<Members['timeLimitMs']>>(() => LIMIT);
    const room = await scoredRoom({ timeLimitMs });
    timeLimitMs.mockImplementation(fail);

    // When
    const ack = await room.phone.respond(room.slideId, ONE);

    // Then
    expect(ack).toEqual(BAD);
    await emptyCounts(room);
    expect(room.score).not.toHaveBeenCalled();
    expect(storedResponses(room.t)).toEqual([]);
    expect(errorLines(room)).toEqual([failureLine(room, 'live_response_score_failed')]);
    expect(logText(room)).not.toContain('marker-');
  });
});

describe('the answer time (story 100 AC-3)', () => {
  it.each([
    [-1000, 0],
    [0, 0],
    [5000, 5000],
    [LIMIT - 1, LIMIT - 1],
  ])('takes an answer %i ms after the opening as %i ms', async (offset, elapsedMs) => {
    // Given
    const room = await scoredRoom();
    const receivedAt = room.clock(offset);

    // When
    const ack = await room.phone.respond(room.slideId, ONE);

    // Then
    expect(ack).toEqual(OK);
    expect(room.score.mock.calls[0]?.[2]).toEqual({ elapsedMs, limitMs: LIMIT });
    expect(storedResponses(room.t)).toMatchObject([
      { score: 100, response_ms: elapsedMs, updated_at: receivedAt },
    ]);
  });

  it('refuses an answer at the deadline', async () => {
    // Given
    const room = await scoredRoom();
    room.clock(LIMIT);

    // When
    const ack = await room.phone.respond(room.slideId, ONE);

    // Then
    expect(ack).toEqual(refused('answers_closed'));
    expect(room.score).not.toHaveBeenCalled();
    expect(storedResponses(room.t)).toEqual([]);
  });

  it('counts from the first opening after the host left and returned', async () => {
    // Given
    const room = await scoredRoom();
    room.clock(3000);
    await room.host.command({ cmd: 'next' });
    room.clock(6000);
    await room.host.command({ cmd: 'prev' });
    room.clock(8000);

    // When
    const ack = await room.phone.respond(room.slideId, ONE);

    // Then
    expect(ack).toEqual(OK);
    expect(room.scores()).toEqual([[100, 8000]]);
  });

  it('stores a score and no time on a slide without a time limit', async () => {
    // Given
    const room = await scoredRoom({ timeLimitMs: () => null });

    // When
    const ack = await room.phone.respond(room.slideId, ONE);

    // Then
    expect(ack).toEqual(OK);
    expect(room.score.mock.calls[0]?.[2]).toEqual({ elapsedMs: 0, limitMs: null });
    expect(room.scores()).toEqual([[100, null]]);
  });

  it.each(['elapsedMs', 'score'])('refuses a message that brings its own %s', async (key) => {
    // Given
    const room = await scoredRoom();

    // When
    const ack = await room.phone.answer({ slideId: room.slideId, payload: ONE, [key]: 1 });

    // Then
    expect(ack).toStrictEqual(BAD);
    expect(room.score).not.toHaveBeenCalled();
    expect(storedResponses(room.t)).toEqual([]);
  });
});

describe('changing a scored answer (story 100 AC-4)', () => {
  const changeable = { allowAnswerChange: true };

  /** Ada's answer 1 is stored 2000 ms after the opening; the clock then stands at 9000 ms. */
  async function answered(members: AnsweringOptions = changeable) {
    const room = await scoredRoom(members);
    room.clock(2000);
    expect(await room.phone.respond(room.slideId, ONE)).toEqual(OK);
    const [first] = storedResponses(room.t);
    const changedAt = room.clock(9000);
    return { ...room, first, changedAt };
  }

  it('replaces payload, score, time and updated_at and keeps submitted_at', async () => {
    // Given
    const room = await answered();

    // When
    const ack = await room.phone.respond(room.slideId, TWO);

    // Then
    expect(ack).toEqual(OK);
    expect(storedResponses(room.t)).toEqual([
      { ...room.first, payload: TWO, score: 200, response_ms: 9000, updated_at: room.changedAt },
    ]);
  });

  it('keeps score, time and updated_at for an equal answer', async () => {
    // Given
    const room = await answered();

    // When
    const ack = await room.phone.respond(room.slideId, ONE);

    // Then
    expect(ack).toEqual(OK);
    expect(storedResponses(room.t)).toEqual([room.first]);
    expect(room.score).toHaveBeenCalledOnce();
  });

  it('keeps the earlier answer whole and sends no ack when storing the change fails', async () => {
    // Given
    const room = await answered();
    failAnswerWrites(room.t, room.ada.id, 'UPDATE');
    room.phone.clear();

    // When
    void room.phone.respond(room.slideId, TWO);
    await room.t.logged('live_response_failed');
    await room.quiet();

    // Then
    expect(room.phone.all('ack')).toEqual([]);
    expect(storedResponses(room.t)).toEqual([room.first]);
    // Exact lines, so none of them can hold a score or a time.
    const error = { name: expect.any(String), code: 'SQLITE_CONSTRAINT_TRIGGER' };
    expect(errorLines(room)).toStrictEqual([
      {
        level: 'error',
        msg: 'live_responses_batch_failed',
        sessionId: room.session.id,
        size: 1,
        error,
      },
      { ...failureLine(room, 'live_response_failed'), error },
    ]);
    expect(logText(room)).not.toMatch(/marker-|Ada/);
  });

  it('stores one row with the last score and time for two waiting answers', async () => {
    // Given
    const holds = holdAnswers();
    const room = await scoredRoom(changeable);
    room.clock(2000);
    const first = room.phone.respond(room.slideId, ONE);
    await holds.accepted(1);
    room.clock(2010);

    // When
    const second = room.phone.respond(room.slideId, TWO);
    await holds.accepted(2);
    await room.quiet();

    // Then
    expect(await Promise.all([first, second])).toEqual([OK, OK]);
    expect(storedResponses(room.t)).toMatchObject([{ payload: TWO }]);
    expect(room.scores()).toEqual([[200, 2010]]);
  });

  it('stores and acks nothing when a replaced waiting answer fails, then takes one', async () => {
    // Given
    const holds = holdAnswers();
    const room = await scoredRoom(changeable);
    const repair = failAnswerWrites(room.t, room.ada.id);
    void room.phone.respond(room.slideId, ONE);
    void room.phone.respond(room.slideId, TWO);
    await holds.accepted(2);

    // When
    await room.quiet();
    const afterFailure = [storedResponses(room.t), room.phone.all('ack')];
    const counted = room.host.all<{ responses: number }>('counts').filter((c) => c.responses > 0);
    repair();
    const third = room.phone.respond(room.slideId, TWO);
    await holds.accepted(3);
    await room.quiet();

    // Then
    expect(afterFailure).toEqual([[], []]);
    expect(counted).toEqual([]);
    expect(await third).toEqual(OK);
    expect(room.scores()).toEqual([[200, expect.any(Number)]]);
  });
});

describe('feedback with the stored score (story 100 AC-6)', () => {
  const sent = (score: number | null) => ({ correct: true, choice: 1, score });
  const names = { names: ['Ada', 'Grace'] };

  it('passes it at the reveal, on return and on connect, without scoring again', async () => {
    // Given: a stored score unlike anything `score` returns
    const feedback = vi.fn<Members['feedback']>(echo);
    const room = await scoredRoom({ feedback }, names);
    await room.phone.respond(room.slideId, ONE);
    room.t.sqlite.prepare('UPDATE responses SET score = 42').run();

    // When
    await room.host.command({ cmd: 'revealResults' });
    await room.host.command({ cmd: 'next' });
    await room.host.command({ cmd: 'prev' });
    await room.quiet();
    const late = await room.t.connected(room.session, 'participant', room.ada.cookie);
    await late.next('feedback');

    // Then
    const event = { slideId: room.slideId, feedback: sent(42) };
    expect(room.phone.all('feedback')).toEqual([event, event]);
    expect(late.all('feedback')).toEqual([event]);
    expect(room.gracePhone.all('feedback')).toEqual([]);
    expect(feedback.mock.calls.map((call) => [call[1], call[2]])).toEqual(
      Array(3).fill([ONE, { score: 42 }]),
    );
    expect(room.score).toHaveBeenCalledOnce();
  });

  it('passes null for a type without score', async () => {
    // Given
    const room = await customRoom({ feedback: echo });
    await room.phone.respond(room.slideId, ONE);

    // When
    await room.host.command({ cmd: 'revealResults' });

    // Then
    expect(await room.phone.next('feedback')).toEqual({
      slideId: room.slideId,
      feedback: sent(null),
    });
  });

  it('costs only the participant whose feedback throws, and logs no score', async () => {
    // Given
    const feedback: Members['feedback'] = (config, response, answer) =>
      response.choice === 1 ? fail() : echo(config, response, answer);
    const room = await scoredRoom({ feedback, score: () => 987_654 }, names);
    await room.phone.respond(room.slideId, ONE);
    await room.gracePhone.respond(room.slideId, TWO);

    // When
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();

    // Then
    expect(room.phone.all('feedback')).toEqual([]);
    expect(room.gracePhone.all('feedback')).toMatchObject([{ feedback: { score: 987_654 } }]);
    expect(errorLines(room)).toEqual([failureLine(room, 'live_feedback_failed')]);
    expect(logText(room)).not.toMatch(/marker-|Ada|Grace|987654/);
  });
});

describe('types without both new members (story 100 AC-8)', () => {
  it('keeps acks, counts, results and two-argument feedback for a type with neither', async () => {
    // Given
    const room = await liveRoom([slide('graded', LIMIT)]);

    // When
    const ack = await room.phone.respond(room.slideId, ONE);
    const results = await totalOf(room.host, 1);
    await room.host.command({ cmd: 'revealResults' });

    // Then
    expect(ack).toStrictEqual(OK);
    expect(results).toMatchObject({ results: { votes: { 1: 1 } } });
    expect(await room.phone.next('feedback')).toEqual({
      slideId: room.slideId,
      feedback: { correct: true, choice: 1 },
    });
    expect(room.host.all('counts').at(-1)).toEqual({ participants: 1, responses: 1 });
    expect(storedResponses(room.t)).toMatchObject([{ score: null, response_ms: null }]);
  });

  it('only checks answers for a type with acceptsResponse alone', async () => {
    // Given
    const room = await customRoom({ acceptsResponse: (_config, { choice }) => choice === 1 });

    // When
    const acks = [
      await room.phone.respond(room.slideId, TWO),
      await room.phone.respond(room.slideId, ONE),
    ];

    // Then
    expect(acks).toEqual([BAD, OK]);
    expect(storedResponses(room.t)).toMatchObject([
      { payload: ONE, score: null, response_ms: null },
    ]);
  });

  it('accepts every answer that fits the schema for a type with score alone', async () => {
    // Given
    const room = await scoredRoom();

    // When
    const ack = await room.phone.respond(room.slideId, { choice: 99 });

    // Then
    expect(ack).toEqual(OK);
    expect(room.scores()).toEqual([[9900, expect.any(Number)]]);
  });
});
