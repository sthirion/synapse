import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { slideRegistry } from '../slides/registry.js';
import {
  QUESTION,
  expectNoResults,
  pollSeed,
  type PollResultsMessage,
  type PollSeedOptions,
} from './poll-spec-support.js';
import {
  OK,
  contentSlide,
  liveRoom,
  refused,
  storedResponses,
  until,
} from './socket-responses-spec-support.js';
import { registerSocketCleanup, type TestClient } from './socket-spec-support.js';

/** Story 107 over real sockets, with the server's own slide registry and the real poll type. */

registerSocketCleanup();

const BAD = refused('invalid_response');
const CLOSED = refused('answers_closed');

interface PollState {
  phase: string;
  slide: { id: string; type: string; config: unknown } | null;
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
      const onConnect = [roles.host, roles.display, roles.phone].map(
        (each) => each.all<PollState>('state')[0]?.phase,
      );
      expect(onConnect).toEqual(Array(3).fill(phase));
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

describe('phones before and at the reveal (story 108 AC-6)', () => {
  it.each([
    ['on', true],
    ['off', false],
  ])(
    'sends no results while votes change and people are removed, hideResults %s',
    async (_name, hideResults) => {
      // Given
      const room = await pollRoom({ hideResults });
      const remove = { cmd: 'removeParticipant', participantId: room.grace.id } as const;
      const restore = { cmd: 'restoreParticipant', participantId: room.grace.id } as const;
      const phoneOf = (cookie: string) => room.t.connected(room.session, 'participant', cookie);

      // When
      await room.vote(room.phone, 0);
      await room.vote(room.gracePhone, 0);
      await room.vote(room.phone, 1);
      await resultsOf(room.host, 2);
      await room.host.command(remove);
      await resultsOf(room.host, 1);
      await room.host.command(restore);
      await resultsOf(room.host, 2);
      const open = [await phoneOf(room.ada.cookie), await phoneOf(room.grace.cookie)];
      await room.host.command({ cmd: 'closeAnswers' });
      await room.host.command(remove);
      await resultsOf(room.host, 1);
      await room.host.command(restore);
      await resultsOf(room.host, 2);
      const closed = [await phoneOf(room.ada.cookie), await phoneOf(room.grace.cookie)];
      await room.quiet();

      // Then
      expect(lastState(room.phone).phase).toBe('closed');
      expectNoResults([...room.phones, ...open, ...closed]);
    },
  );

  it.each([
    ['open', []],
    ['closed', [{ cmd: 'closeAnswers' }]],
  ] as const)(
    'sends no results after leaving and returning to a poll that is %s',
    async (phase, commands) => {
      // Given
      const room = await pollRoom();
      await room.vote(room.phone, 0);
      for (const command of commands) await room.host.command(command);

      // When
      await room.host.command({ cmd: 'goTo', index: 2 });
      await room.host.command({ cmd: 'goTo', index: 0 });
      const returned = await room.t.connected(room.session, 'participant', room.ada.cookie);
      await room.quiet();

      // Then
      expect(lastState(room.phone).phase).toBe(phase);
      expectNoResults([...room.phones, returned]);
    },
  );

  it('sends the results after the state to a non-voter and to later connections', async () => {
    // Given
    const room = await pollRoom();
    await room.vote(room.phone, 0);
    await room.quiet();
    room.clear();

    // When
    await room.host.command({ cmd: 'revealResults' });
    const nonVoter = await resultsOf(room.gracePhone, 1);
    const reload = await room.t.connected(room.session, 'participant', room.grace.cookie);
    const reloaded = await resultsOf(reload, 1);
    const alan = await room.t.join(room.session, 'Alan');
    const late = await room.t.connected(room.session, 'participant', alan.cookie);
    const joinedLate = await resultsOf(late, 1);

    // Then
    const expected = { slideId: room.slideId, results: { answered: 1, counts: room.tally(1) } };
    expect([nonVoter, reloaded, joinedLate]).toStrictEqual([expected, expected, expected]);
    for (const phone of [room.gracePhone, reload, late]) {
      expect(phone.names().filter((name) => name === 'state' || name === 'results')).toEqual([
        'state',
        'results',
      ]);
    }
  });
});

describe('counting votes (story 108 AC-8, AC-10)', () => {
  it('counts each chosen option and each voter once on a multiple-choice poll', async () => {
    // Given
    const room = await pollRoom({ multiple: true });

    // When
    await room.vote(room.phone, 0, 1);
    await room.vote(room.gracePhone, 1);

    // Then
    const expected = { slideId: room.slideId, results: { answered: 2, counts: room.tally(1, 2) } };
    expect(await resultsOf(room.host, 2)).toStrictEqual(expected);
    expect(await resultsOf(room.display, 2)).toStrictEqual(expected);
  });

  it.each([
    ['open', []],
    ['closed', [{ cmd: 'closeAnswers' }]],
    ['results', [{ cmd: 'revealResults' }]],
  ] as const)(
    'takes the only voter out and back in while the poll is %s',
    async (phase, commands) => {
      // Given
      const room = await pollRoom();
      await room.vote(room.phone, 0);
      for (const command of commands) await room.host.command(command);
      await room.quiet();
      room.clear();
      const participantId = room.ada.id;
      const viewers = [room.host, room.display, ...(phase === 'results' ? [room.gracePhone] : [])];
      const next = (answered: number) =>
        Promise.all(viewers.map(async (each) => (await resultsOf(each, answered)).results));

      // When
      await room.host.command({ cmd: 'removeParticipant', participantId });
      const removed = await next(0);
      await room.host.command({ cmd: 'restoreParticipant', participantId });
      const restored = await next(1);
      await room.quiet();

      // Then
      expect(removed).toStrictEqual(viewers.map(() => ({ answered: 0, counts: room.tally(0, 0) })));
      expect(restored).toStrictEqual(viewers.map(() => ({ answered: 1, counts: room.tally(1) })));
      if (phase !== 'results') expectNoResults([room.gracePhone]);
    },
  );

  it.each([
    ['open', []],
    ['closed', [{ cmd: 'closeAnswers' }]],
    ['results', [{ cmd: 'revealResults' }]],
  ] as const)(
    'leaves out a voter removed while another slide is current, on a poll that is %s',
    async (_phase, commands) => {
      // Given
      const room = await pollRoom();
      await room.vote(room.phone, 0);
      await room.vote(room.gracePhone, 1);
      for (const command of commands) await room.host.command(command);
      await room.host.command({ cmd: 'goTo', index: 2 });
      await room.host.command({ cmd: 'removeParticipant', participantId: room.ada.id });
      await room.quiet();
      room.clear();

      // When
      await room.host.command({ cmd: 'goTo', index: 0 });
      const without = await resultsOf(room.host, 1);
      await room.host.command({ cmd: 'restoreParticipant', participantId: room.ada.id });
      const restored = await resultsOf(room.host, 2);

      // Then
      expect(without.results).toStrictEqual({ answered: 1, counts: room.tally(0, 1) });
      expect(restored.results).toStrictEqual({ answered: 2, counts: room.tally(1, 1) });
    },
  );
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
