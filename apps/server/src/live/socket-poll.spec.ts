import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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

/** Story 107 over real sockets, with the server's own slide registry and the real poll type. */

registerSocketCleanup();

const BAD = refused('invalid_response');
const CLOSED = refused('answers_closed');
const QUESTION = 'zq-question-95';

interface PollSeedOptions {
  multiple?: boolean;
  hideResults?: boolean;
  count?: number;
}

/** A poll slide whose option texts are `zq-option-N`. */
function pollSeed({ multiple = false, hideResults = false, count = 2 }: PollSeedOptions = {}) {
  const options = Array.from({ length: count }, (_, index) => ({
    id: randomUUID(),
    text: `zq-option-${index}`,
  }));
  const seed: SlideSeed = {
    type: 'poll',
    config: { title: QUESTION, options, multiple, hideResults },
  };
  return { seed, options, ids: options.map(({ id }) => id), multiple, hideResults };
}

interface PollState {
  phase: string;
  slide: { id: string; type: string; config: unknown } | null;
}
interface PollResultsMessage {
  slideId: string;
  results: { answered: number; counts: Record<string, number> };
}

async function pollRoom(options?: PollSeedOptions) {
  const poll = pollSeed(options);
  const other = pollSeed();
  const room = await liveRoom([poll.seed, other.seed, contentSlide], {
    names: ['Ada', 'Grace'],
    app: { slideRegistry },
  });
  const vote = (client: TestClient, ...indexes: number[]) =>
    client.respond(room.slideId, { optionIds: indexes.map((index) => poll.ids[index]) });
  /** The counts by option position. */
  const tally = (...counts: number[]) =>
    Object.fromEntries(poll.ids.map((id, index) => [id, counts[index] ?? 0]));
  return { ...room, poll, other, vote, tally };
}

type Room = Awaited<ReturnType<typeof pollRoom>>;

const audienceConfig = ({ poll }: Room) => ({
  title: QUESTION,
  multiple: poll.multiple,
  options: poll.options,
});

const displayConfig = (room: Room) => ({
  ...audienceConfig(room),
  hideResults: room.poll.hideResults,
});

/** New sockets of the three roles, each with its first `state`. */
async function reconnected(room: Room) {
  const host = await room.t.hostClient(room.session);
  const display = await room.t.connected(room.session, 'display', room.screen);
  const phone = await room.t.connected(room.session, 'participant', room.ada.cookie);
  return { host, display, phone };
}

const lastState = (client: TestClient): PollState =>
  client.all<PollState>('state').at(-1) as PollState;

const resultsOf = (client: TestClient, answered: number) =>
  until<PollResultsMessage>(client, 'results', (message) => message.results.answered === answered);

/** The results a new host socket is sent. */
async function currentResults(room: Room) {
  await room.quiet();
  const host = await room.t.hostClient(room.session);
  return (await host.next<PollResultsMessage>('results')).results;
}

/** No raw message so far to these participants holds results or `hideResults`. */
function expectNoResults(phones: TestClient[]): void {
  for (const phone of phones) {
    expect(phone.log.length).toBeGreaterThan(0);
    expect(phone.all('results')).toEqual([]);
    expect(JSON.stringify(phone.log)).not.toMatch(/hideResults|"results":|"counts"/);
  }
}

describe('what each role receives (story 107 AC-7)', () => {
  it.each([
    ['both settings off', { multiple: false, hideResults: false }],
    ['both settings on', { multiple: true, hideResults: true }],
  ])('builds the role configs in every phase with %s', async (_name, settings) => {
    // Given
    const room = await pollRoom(settings);

    // When
    const open = await reconnected(room);
    await room.host.command({ cmd: 'closeAnswers' });
    const closed = await reconnected(room);
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();
    const revealed = await reconnected(room);

    // Then
    for (const [phase, roles] of Object.entries({ open, closed, results: revealed })) {
      expect(lastState(roles.host).slide?.config).toStrictEqual(room.poll.seed.config);
      expect(lastState(roles.display).slide?.config).toStrictEqual(displayConfig(room));
      expect(lastState(roles.phone).slide?.config).toStrictEqual(audienceConfig(room));
      if (phase === 'results') expect(lastState(roles.phone).phase).toBe('results');
    }
    expect(lastState(room.phone).slide?.config).toStrictEqual(audienceConfig(room));
    expect(lastState(room.display).slide?.config).toStrictEqual(displayConfig(room));
  });

  it('sends participants no results and no hideResults while open and closed', async () => {
    // Given
    const room = await pollRoom({ hideResults: true });
    await room.vote(room.phone, 0);
    await room.vote(room.gracePhone, 1);
    await resultsOf(room.host, 2);
    const open = await reconnected(room);

    // When
    await room.host.command({ cmd: 'closeAnswers' });
    const closed = await reconnected(room);
    await room.quiet();

    // Then
    expect(lastState(room.phone).phase).toBe('closed');
    expectNoResults([...room.phones, open.phone, closed.phone]);
  });

  it('sends every role the results at the reveal', async () => {
    // Given
    const room = await pollRoom();
    await room.vote(room.phone, 0);

    // When
    await room.host.command({ cmd: 'revealResults' });

    // Then
    const expected = { slideId: room.slideId, results: { answered: 1, counts: room.tally(1) } };
    expect(await resultsOf(room.phone, 1)).toStrictEqual(expected);
    expect(await resultsOf(room.display, 1)).toStrictEqual(expected);
    expect(await resultsOf(room.host, 1)).toStrictEqual(expected);
  });
});

describe('votes that are stored (story 107 AC-7)', () => {
  it('gives answered 0 and every option 0 without votes', async () => {
    // Given
    const room = await pollRoom({ count: 3 });

    // When
    const results = await currentResults(room);

    // Then
    expect(results).toStrictEqual({ answered: 0, counts: room.tally(0, 0, 0) });
  });

  it.each([
    ['one id on a single-choice poll', { multiple: false }, [1], [0, 1]],
    ['one id with multiple on', { multiple: true }, [1], [0, 1]],
    [
      'all 8 ids with multiple on',
      { multiple: true, count: 8 },
      [0, 1, 2, 3, 4, 5, 6, 7],
      Array<number>(8).fill(1),
    ],
  ])('accepts %s and stores it without a score', async (_name, settings, indexes, counts) => {
    // Given
    const room = await pollRoom(settings);

    // When
    const ack = await room.vote(room.phone, ...indexes);
    const results = await currentResults(room);

    // Then
    expect(ack).toStrictEqual(OK);
    expect(results).toStrictEqual({ answered: 1, counts: room.tally(...counts) });
    expect(storedResponses(room.t)).toMatchObject([
      { score: null, payload: { optionIds: indexes.map((index) => room.poll.ids[index]) } },
    ]);
  });

  it('replaces the earlier vote while the poll is open', async () => {
    // Given
    const room = await pollRoom();
    await room.vote(room.phone, 0);

    // When
    const ack = await room.vote(room.phone, 1);
    const results = await currentResults(room);

    // Then
    expect(ack).toStrictEqual(OK);
    expect(results).toStrictEqual({ answered: 1, counts: room.tally(0, 1) });
    expect(storedResponses(room.t)).toMatchObject([
      { score: null, payload: { optionIds: [room.poll.ids[1]] } },
    ]);
  });

  it('leaves a removed participant out of the results', async () => {
    // Given
    const room = await pollRoom();
    await room.vote(room.phone, 0);
    await room.vote(room.gracePhone, 1);

    // When
    await room.host.command({ cmd: 'removeParticipant', participantId: room.ada.id });
    const results = await currentResults(room);

    // Then
    expect(results).toStrictEqual({ answered: 1, counts: room.tally(0, 1) });
  });
});

describe('votes that do not fit (story 107 AC-7)', () => {
  const ids = (room: Room, ...indexes: number[]) => indexes.map((index) => room.poll.ids[index]);

  it.each<[string, boolean, (room: Room) => unknown]>([
    ['an unknown id', false, () => ({ optionIds: [randomUUID()] })],
    ['an id of another slide', false, (r) => ({ optionIds: [r.other.ids[0]] })],
    ['two known ids on a single choice', false, (r) => ({ optionIds: ids(r, 0, 1) })],
    ['a known and an unknown id', true, (r) => ({ optionIds: [...ids(r, 1), randomUUID()] })],
    ['no ids', false, () => ({ optionIds: [] })],
    ['no ids with multiple on', true, () => ({ optionIds: [] })],
    ['9 ids with multiple on', true, (r) => ({ optionIds: [...r.poll.ids, randomUUID()] })],
    ['a repeated id', false, (r) => ({ optionIds: ids(r, 1, 1) })],
    ['a repeated id with multiple on', true, (r) => ({ optionIds: ids(r, 1, 1) })],
    ['an id that is no UUID', true, () => ({ optionIds: ['sea'] })],
    ['an extra key', false, (r) => ({ optionIds: ids(r, 1), extra: 1 })],
    ['no optionIds', false, () => ({})],
  ])('refuses %s and keeps the earlier vote', async (_name, multiple, payload) => {
    // Given
    const room = await pollRoom({ multiple, count: 8 });
    await room.vote(room.phone, 0);
    const before = await currentResults(room);
    const rows = storedResponses(room.t);

    // When
    const ack = await room.phone.respond(room.slideId, payload(room));
    const after = await currentResults(room);

    // Then
    expect(ack).toStrictEqual(BAD);
    expect(after).toStrictEqual(before);
    expect(after.answered).toBe(1);
    expect(after.counts[room.poll.ids[0]!]).toBe(1);
    expect(storedResponses(room.t)).toEqual(rows);
  });
});

describe('votes after closing (story 107 AC-7)', () => {
  const PHASES = [
    ['closed', 'closeAnswers'],
    ['results', 'revealResults'],
  ] as const;

  it.each(PHASES)('refuses a changed and a first vote in phase %s', async (_phase, cmd) => {
    // Given
    const room = await pollRoom();
    await room.vote(room.phone, 0);
    await room.host.command({ cmd });
    await room.quiet();
    const rows = storedResponses(room.t);

    // When
    const acks = [await room.vote(room.phone, 1), await room.vote(room.gracePhone, 1)];
    const results = await currentResults(room);

    // Then
    expect(acks).toStrictEqual([CLOSED, CLOSED]);
    expect(storedResponses(room.t)).toEqual(rows);
    expect(results).toStrictEqual({ answered: 1, counts: room.tally(1) });
  });

  it.each(PHASES)('accepts the stored vote again in phase %s', async (_phase, cmd) => {
    // Given
    const room = await pollRoom();
    await room.vote(room.phone, 0);
    await room.host.command({ cmd });
    await room.quiet();
    const rows = storedResponses(room.t);

    // When
    const ack = await room.vote(room.phone, 0);
    const results = await currentResults(room);

    // Then
    expect(ack).toStrictEqual(OK);
    expect(storedResponses(room.t)).toEqual(rows);
    expect(results).toStrictEqual({ answered: 1, counts: room.tally(1) });
  });
});

describe('poll content in the live logs (story 107 AC-9)', () => {
  it('logs no question, option text or vote for accepted and refused votes', async () => {
    // Given
    const room = await pollRoom();

    // When
    await room.phone.respond(room.slideId, { optionIds: [room.poll.ids[0]], extra: 'zq-extra-96' });
    await room.vote(room.phone, 0);
    await room.host.command({ cmd: 'closeAnswers' });
    await room.vote(room.phone, 1);
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();

    // Then
    const text = room.t.lines.join('\n');
    expect(room.t.lines.length).toBeGreaterThan(0);
    for (const secret of ['zq-question', 'zq-option', 'zq-extra', ...room.poll.ids]) {
      expect(text).not.toContain(secret);
    }
  });
});
