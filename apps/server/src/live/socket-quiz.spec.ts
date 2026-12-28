import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { slideRegistry } from '../slides/registry.js';
import {
  OK,
  contentSlide,
  liveRoom,
  refused,
  storedResponses,
  until,
} from './socket-responses-spec-support.js';
import { registerSocketCleanup, type SlideSeed, type TestClient } from './socket-spec-support.js';

/** Story 102 over real sockets, with the server's own slide registry and the real quiz type. */

registerSocketCleanup();
afterEach(() => void vi.restoreAllMocks());

const LIMIT_SECONDS = 20;
const LIMIT = LIMIT_SECONDS * 1000;
const BAD = refused('invalid_response');
const QUESTION = 'zq-question-81';

type Marks = readonly boolean[];

/** A quiz slide whose option texts are `zq-option-N`, correct where `marks` says so. */
function quizSeed(marks: Marks = [true, false, false]) {
  const options = marks.map((correct, index) => ({
    id: randomUUID(),
    text: `zq-option-${index}`,
    correct,
  }));
  const seed: SlideSeed = {
    type: 'quiz',
    config: { title: QUESTION, options, timeLimitSeconds: LIMIT_SECONDS },
  };
  return { seed, options, ids: options.map(({ id }) => id) };
}

interface QuizState {
  phase: string;
  slide: { id: string; type: string; config: unknown } | null;
}
interface QuizResultsMessage {
  slideId: string;
  results: { answered: number; counts: Record<string, number> };
}

async function quizRoom(marks?: Marks, names = ['Ada', 'Grace']) {
  const quiz = quizSeed(marks);
  const other = quizSeed([true, false]);
  let at: number | undefined;
  const room = await liveRoom([quiz.seed, other.seed, contentSlide], {
    names,
    app: { slideRegistry, now: () => new Date(at ?? Date.now()) },
  });
  const deadline = room.t.storedState(room.session.id)['deadline'] as number;
  /** Freezes the server's clock this long after the slide opened. */
  const clock = (elapsed: number): void => void (at = deadline - LIMIT + elapsed);
  const answer = (client: TestClient, ...indexes: number[]) =>
    client.respond(room.slideId, { optionIds: indexes.map((index) => quiz.ids[index]) });
  /** The counts by option position. */
  const tally = (...counts: number[]) =>
    Object.fromEntries(quiz.ids.map((id, index) => [id, counts[index] ?? 0]));
  return { ...room, quiz, other, clock, answer, tally };
}

type Room = Awaited<ReturnType<typeof quizRoom>>;

const roleConfig = (room: Room, reveal = false) => ({
  title: QUESTION,
  multiple: room.quiz.options.filter(({ correct }) => correct).length > 1,
  options: room.quiz.options.map(({ id, text, correct }) => ({
    id,
    text,
    ...(reveal ? { correct } : {}),
  })),
});

const fullConfig = (room: Room) => room.quiz.seed.config;

/** New sockets of the three roles, each with its first `state`. */
async function reconnected(room: Room) {
  const host = await room.t.hostClient(room.session);
  const display = await room.t.connected(room.session, 'display', room.screen);
  const phone = await room.t.connected(room.session, 'participant', room.ada.cookie);
  return { host, display, phone };
}

const lastState = (client: TestClient): QuizState =>
  client.all<QuizState>('state').at(-1) as QuizState;

/** Every message so far to a participant or display, as text. */
const audienceText = (clients: TestClient[]): string =>
  JSON.stringify(clients.map((client) => client.log));

const resultsOf = (client: TestClient, answered: number) =>
  until<QuizResultsMessage>(client, 'results', (message) => message.results.answered === answered);

describe('what each role receives (story 102 AC-7)', () => {
  it.each([
    ['one correct option', [true, false, false]],
    ['two correct options', [true, true, false]],
  ] as const)('keeps correct from phones and displays with %s', async (_name, marks) => {
    // Given
    const room = await quizRoom(marks);

    // When
    const open = await reconnected(room);
    await room.answer(room.phone, 0);
    await room.host.command({ cmd: 'closeAnswers' });
    const closed = await reconnected(room);
    await room.quiet();

    // Then
    for (const roles of [open, closed]) {
      expect(lastState(roles.phone).slide?.config).toStrictEqual(roleConfig(room));
      expect(lastState(roles.display).slide?.config).toStrictEqual(roleConfig(room));
      expect(lastState(roles.host).slide?.config).toEqual(fullConfig(room));
    }
    expect(lastState(room.phone).phase).toBe('closed');
    expect(lastState(room.phone).slide?.config).toStrictEqual(roleConfig(room));
    expect(lastState(room.display).slide?.config).toStrictEqual(roleConfig(room));
    const audience = [room.display, ...room.phones, open.phone, open.display];
    expect(audienceText([...audience, closed.phone, closed.display])).not.toContain('correct');
  });

  it('keeps correct hidden when the host leaves the slide and returns', async () => {
    // Given
    const room = await quizRoom();
    await room.answer(room.phone, 1);

    // When
    await room.host.command({ cmd: 'next' });
    await room.host.command({ cmd: 'prev' });
    const whileOpen = lastState(room.host).phase;
    await room.host.command({ cmd: 'closeAnswers' });
    await room.host.command({ cmd: 'next' });
    await room.host.command({ cmd: 'prev' });
    await room.quiet();
    const back = await reconnected(room);
    await back.display.next('results');

    // Then
    expect(whileOpen).not.toBe('results');
    expect(lastState(back.phone).phase).not.toBe('results');
    expect(lastState(back.phone).slide?.id).toBe(room.slideId);
    expect(lastState(back.phone).slide?.config).toStrictEqual(roleConfig(room));
    expect(lastState(back.host).slide?.config).toEqual(fullConfig(room));
    expect(audienceText([room.display, ...room.phones, back.phone, back.display])).not.toContain(
      'correct',
    );
  });

  it('adds correct to every option at the reveal, also after a reconnect', async () => {
    // Given
    const room = await quizRoom([true, true, false]);
    await room.host.command({ cmd: 'closeAnswers' });

    // When
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();
    const back = await reconnected(room);

    // Then
    for (const client of [room.phone, room.display, back.phone, back.display]) {
      expect(lastState(client).phase).toBe('results');
      expect(lastState(client).slide?.config).toStrictEqual(roleConfig(room, true));
    }
    expect(lastState(back.host).slide?.config).toEqual(fullConfig(room));
  });

  it('counts answers for host and display only, without marking the correct option', async () => {
    // Given
    const room = await quizRoom();

    // When
    await room.answer(room.phone, 0);
    await room.answer(room.gracePhone, 0);
    const host = await resultsOf(room.host, 2);
    const display = await resultsOf(room.display, 2);
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();
    const back = await reconnected(room);

    // Then
    const expected = {
      slideId: room.slideId,
      results: { answered: 2, counts: room.tally(2, 0, 0) },
    };
    expect([host, display]).toStrictEqual([expected, expected]);
    expect(await back.display.next('results')).toStrictEqual(expected);
    expect([...room.phones, back.phone].flatMap((phone) => phone.all('results'))).toEqual([]);
  });

  it('counts each chosen option once per participant', async () => {
    // Given
    const room = await quizRoom([true, true, false]);

    // When
    await room.answer(room.phone, 0, 1);
    await room.answer(room.gracePhone, 1);

    // Then
    expect((await resultsOf(room.host, 2)).results.counts).toEqual(room.tally(1, 2, 0));
  });

  it('gives host and display answered 0 and every option 0 without answers', async () => {
    // Given
    const room = await quizRoom();

    // When
    const back = await reconnected(room);
    const results = [await back.host.next('results'), await back.display.next('results')];

    // Then
    const expected = {
      slideId: room.slideId,
      results: { answered: 0, counts: room.tally(0, 0, 0) },
    };
    expect(results).toStrictEqual([expected, expected]);
  });

  it('leaves a removed participant out of the results and includes them after restore', async () => {
    // Given
    const room = await quizRoom();
    await room.answer(room.phone, 0);
    await room.answer(room.gracePhone, 0);
    await resultsOf(room.host, 2);
    await resultsOf(room.display, 2);
    const participantId = room.ada.id;

    // When
    await room.host.command({ cmd: 'removeParticipant', participantId });
    const removed = [await resultsOf(room.host, 1), await resultsOf(room.display, 1)];
    await room.host.command({ cmd: 'restoreParticipant', participantId });
    const restored = [await resultsOf(room.host, 2), await resultsOf(room.display, 2)];

    // Then
    expect(removed.map(({ results }) => results.counts)).toEqual(Array(2).fill(room.tally(1)));
    expect(restored.map(({ results }) => results.counts)).toEqual(Array(2).fill(room.tally(2)));
  });
});

describe('answers that fit and do not fit (story 102 AC-8)', () => {
  it('accepts one known option on a one-answer question', async () => {
    // Given
    const room = await quizRoom();

    // When
    const ack = await room.answer(room.phone, 2);

    // Then
    expect(ack).toStrictEqual(OK);
  });

  it.each([[[2]], [[0, 2]], [[0, 1, 2]]])(
    'accepts the options %j with several correct options, also when wrong',
    async (indexes) => {
      // Given
      const room = await quizRoom([true, true, false]);

      // When
      const ack = await room.answer(room.phone, ...indexes);

      // Then
      expect(ack).toStrictEqual(OK);
      expect(storedResponses(room.t)).toHaveLength(1);
    },
  );

  const ONE_CORRECT = [true, false, false];
  const TWO_CORRECT = [true, true, false];

  it.each<[string, Marks, (room: Room) => unknown]>([
    ['an unknown id', TWO_CORRECT, () => ({ optionIds: [randomUUID()] })],
    [
      'a known and an unknown id',
      TWO_CORRECT,
      (r) => ({ optionIds: [r.quiz.ids[0], randomUUID()] }),
    ],
    ['an id of another slide', TWO_CORRECT, (r) => ({ optionIds: [r.other.ids[0]] })],
    [
      'two ids when one option is correct',
      ONE_CORRECT,
      (r) => ({ optionIds: r.quiz.ids.slice(0, 2) }),
    ],
    ['no ids', TWO_CORRECT, () => ({ optionIds: [] })],
    ['7 ids', TWO_CORRECT, () => ({ optionIds: Array.from({ length: 7 }, () => randomUUID()) })],
    ['a repeated id', TWO_CORRECT, (r) => ({ optionIds: [r.quiz.ids[0], r.quiz.ids[0]] })],
    ['an id that is no UUID', TWO_CORRECT, () => ({ optionIds: ['jupiter'] })],
    ['an extra key', TWO_CORRECT, (r) => ({ optionIds: [r.quiz.ids[0]], extra: 1 })],
    ['no optionIds', TWO_CORRECT, () => ({})],
  ])('refuses %s and stores and counts nothing', async (_name, marks, payload) => {
    // Given
    const room = await quizRoom(marks);

    // When
    const ack = await room.phone.respond(room.slideId, payload(room));
    await room.quiet();

    // Then
    expect(ack).toStrictEqual(BAD);
    expect(storedResponses(room.t)).toEqual([]);
    expect(room.host.all('counts')).toEqual([]);
    expect(room.host.all('results')).toEqual([]);
  });

  it('keeps the first answer when a second valid one is sent', async () => {
    // Given
    const room = await quizRoom();
    await room.answer(room.phone, 1);
    await resultsOf(room.host, 1);
    const before = storedResponses(room.t);

    // When
    const ack = await room.answer(room.phone, 0);
    await room.quiet();

    // Then
    expect(ack).toStrictEqual(refused('already_answered'));
    expect(storedResponses(room.t)).toEqual(before);
    expect(before).toMatchObject([{ payload: { optionIds: [room.quiz.ids[1]] } }]);
  });
});

describe('scoring and feedback (story 102 AC-9)', () => {
  it.each([
    [0, 1000],
    [5000, 875],
    [10_000, 750],
    [19_999, 500],
  ])('stores the exact set after %i ms as %i points', async (elapsed, score) => {
    // Given
    const room = await quizRoom([true, true, false]);
    room.clock(elapsed);

    // When
    const ack = await room.answer(room.phone, 1, 0);

    // Then
    expect(ack).toStrictEqual(OK);
    expect(storedResponses(room.t)).toMatchObject([{ score, response_ms: elapsed }]);
  });

  it.each<[string, number[]]>([
    ['only one of the correct options', [0]],
    ['the correct options and a wrong one', [0, 1, 2]],
    ['a wrong option', [2]],
  ])('scores %s as 0 and says so at the reveal', async (_name, indexes) => {
    // Given
    const room = await quizRoom([true, true, false]);
    room.clock(0);
    await room.answer(room.phone, ...indexes);

    // When
    await room.host.command({ cmd: 'revealResults' });
    const feedback = await room.phone.next('feedback');

    // Then
    expect(storedResponses(room.t)).toMatchObject([{ score: 0 }]);
    expect(feedback).toStrictEqual({
      slideId: room.slideId,
      feedback: { correct: false, points: 0 },
    });
  });

  it('sends the stored points to who answered, also on reconnect, and nothing to others', async () => {
    // Given
    const room = await quizRoom();
    room.clock(5000);
    await room.answer(room.phone, 0);
    await room.host.command({ cmd: 'closeAnswers' });
    await room.quiet();
    const beforeReveal = room.phone.all('feedback');

    // When
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();
    const back = await reconnected(room);
    const again = await back.phone.next('feedback');

    // Then
    const expected = { slideId: room.slideId, feedback: { correct: true, points: 875 } };
    expect(beforeReveal).toEqual([]);
    expect(room.phone.all('feedback')).toStrictEqual([expected]);
    expect(again).toStrictEqual(expected);
    expect(room.gracePhone.all('feedback')).toEqual([]);
    expect(room.display.all('feedback')).toEqual([]);
  });

  it('gives 0 points in the feedback when no score is stored', async () => {
    // Given
    const room = await quizRoom();
    await room.answer(room.phone, 0);
    await room.quiet();
    room.t.sqlite.prepare('UPDATE responses SET score = NULL').run();

    // When
    await room.host.command({ cmd: 'revealResults' });

    // Then
    expect(await room.phone.next('feedback')).toStrictEqual({
      slideId: room.slideId,
      feedback: { correct: true, points: 0 },
    });
  });
});

describe('quiz text in the live logs (story 102 AC-11)', () => {
  it('logs no question, option text or answer for accepted and refused answers', async () => {
    // Given
    const room = await quizRoom();

    // When
    await room.phone.respond(room.slideId, { optionIds: [room.quiz.ids[0]], extra: 'zq-extra-82' });
    await room.answer(room.phone, 0);
    await room.answer(room.phone, 1);
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();

    // Then
    const text = room.t.lines.join('\n');
    expect(room.t.lines.length).toBeGreaterThan(0);
    for (const secret of ['zq-question', 'zq-option', 'zq-extra', ...room.quiz.ids]) {
      expect(text).not.toContain(secret);
    }
  });
});
