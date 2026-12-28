import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { slideRegistry } from '../slides/registry.js';
import { expectNoResults, pollSeed, type PollResultsMessage } from './poll-spec-support.js';
import { createWorld, registerRestartCleanup, type World } from './restart-spec-support.js';
import {
  OK,
  contentSlide,
  liveRoom,
  refused,
  storedResponses,
} from './socket-responses-spec-support.js';
import {
  registerSocketCleanup,
  type LiveSession,
  type SlideSeed,
  type TestClient,
} from './socket-spec-support.js';

/**
 * Story 108 over real sockets with the real quiz and poll types: a stored vote over a restart on
 * the same database, and a session that mixes content, quiz and poll slides.
 */

registerSocketCleanup();
registerRestartCleanup();

interface State {
  phase: string;
  slide: { id: string };
  me: { response: unknown };
}

const lastState = (client: TestClient): State => client.all<State>('state').at(-1) as State;

/** A live poll with Ada joined, on a server that can be stopped and started again. */
async function votedWorld(hideResults: boolean) {
  const poll = pollSeed({ hideResults });
  const w: World = createWorld();
  await w.start({ slideRegistry });
  const user = await w.signUp();
  const session: LiveSession = await w.startSession(user, [poll.seed]);
  const ada = await w.join(session, 'Ada');
  const host = await w.connected(session, 'host', user.cookie);
  expect(await host.command({ cmd: 'start' })).toEqual(OK);
  const slideId = lastState(host).slide.id;
  const phone = await w.connected(session, 'participant', ada.cookie);
  const vote = (client: TestClient, index: number) =>
    client.respond(slideId, { optionIds: [poll.ids[index]] });
  expect(await vote(phone, 0)).toEqual(OK);

  /** Stops and starts the server, then connects the host and Ada again. */
  async function restart() {
    await w.stop();
    await w.start({ slideRegistry });
    const newHost = await w.connected(session, 'host', user.cookie);
    const newPhone = await w.connected(session, 'participant', ada.cookie);
    return { host: newHost, phone: newPhone };
  }

  /** Resolves once everything sent to the phone before this call has arrived. */
  async function barrier(from: TestClient, to: TestClient): Promise<void> {
    const before = to.all('state').length;
    expect(await from.command({ cmd: 'setBanner', visible: false })).toEqual(OK);
    while (to.all('state').length <= before) await to.next('state');
  }

  const counts = (first: number, second: number) => ({
    [poll.ids[0]!]: first,
    [poll.ids[1]!]: second,
  });
  return { w, poll, host, phone, vote, restart, barrier, counts };
}

describe('a stored vote over a restart (story 108 AC-3, AC-6)', () => {
  it.each([
    ['on', true],
    ['off', false],
  ])(
    'is kept, counted once and changeable while open, with hideResults %s',
    async (_name, hideResults) => {
      // Given
      const room = await votedWorld(hideResults);

      // When
      const after = await room.restart();
      const restored = lastState(after.phone);
      const counted = await after.host.next<PollResultsMessage>('results');
      const ack = await room.vote(after.phone, 1);
      const changed = await after.host.next<PollResultsMessage>('results');
      await room.barrier(after.host, after.phone);

      // Then
      expect(restored.phase).toBe('open');
      expect(restored.me.response).toStrictEqual({ optionIds: [room.poll.ids[0]] });
      expect(counted.results).toStrictEqual({ answered: 1, counts: room.counts(1, 0) });
      expect(ack).toStrictEqual(OK);
      expect(changed.results).toStrictEqual({ answered: 1, counts: room.counts(0, 1) });
      expectNoResults([after.phone]);
    },
  );

  it.each([
    ['on', true],
    ['off', false],
  ])(
    'comes back without results on a closed poll, with hideResults %s',
    async (_name, hideResults) => {
      // Given
      const room = await votedWorld(hideResults);
      expect(await room.host.command({ cmd: 'closeAnswers' })).toEqual(OK);

      // When
      const after = await room.restart();
      const restored = lastState(after.phone);
      const counted = await after.host.next<PollResultsMessage>('results');
      await room.barrier(after.host, after.phone);

      // Then
      expect(restored.phase).toBe('closed');
      expect(restored.me.response).toStrictEqual({ optionIds: [room.poll.ids[0]] });
      expect(counted.results).toStrictEqual({ answered: 1, counts: room.counts(1, 0) });
      expectNoResults([after.phone]);
    },
  );
});

/** A live session of a content, a quiz and a poll slide, on the content slide. */
async function mixedRoom() {
  const right = randomUUID();
  const wrong = randomUUID();
  const quiz: SlideSeed = {
    type: 'quiz',
    config: {
      title: 'Capital?',
      options: [
        { id: right, text: 'Right', correct: true },
        { id: wrong, text: 'Wrong', correct: false },
      ],
      timeLimitSeconds: 60,
    },
  };
  const poll = pollSeed();
  const room = await liveRoom([contentSlide, quiz, poll.seed], {
    names: ['Ada', 'Grace'],
    app: { slideRegistry },
  });
  const goTo = async (index: number): Promise<string> => {
    expect(await room.host.command({ cmd: 'goTo', index })).toEqual(OK);
    await room.quiet();
    return lastState(room.host).slide.id;
  };
  const answer = async (client: TestClient, slideId: string, optionId: string) =>
    expect(await client.respond(slideId, { optionIds: [optionId] })).toEqual(OK);

  /** Answers and reveals the quiz; Ada is right, Grace is not. */
  async function playQuiz(): Promise<void> {
    const slideId = await goTo(1);
    await answer(room.phone, slideId, right);
    await answer(room.gracePhone, slideId, wrong);
    expect(await room.host.command({ cmd: 'revealResults' })).toEqual(OK);
    await room.quiet();
  }

  /** Everyone's totals and ranks as sent now, on a revealed scored slide. */
  async function standings() {
    for (const client of room.clients) client.clear();
    expect(await room.host.command({ cmd: 'showStandings', view: 'leaderboard' })).toEqual(OK);
    await room.quiet();
    const staff = room.host.all('standings');
    expect(await room.host.command({ cmd: 'showStandings', view: 'hidden' })).toEqual(OK);
    return staff;
  }

  const own = () => room.phones.map((phone) => phone.all('standings'));
  return { ...room, poll, goTo, answer, playQuiz, standings, own };
}

describe('content, quiz and poll in one session (story 108 AC-12)', () => {
  it('leaves every total and rank as before and stores votes without a score', async () => {
    // Given
    const room = await mixedRoom();
    await room.playQuiz();
    const atReveal = room.own();
    const staffBefore = await room.standings();

    // When
    const pollId = await room.goTo(2);
    await room.answer(room.phone, pollId, room.poll.ids[0]!);
    await room.answer(room.gracePhone, pollId, room.poll.ids[1]!);
    await room.answer(room.phone, pollId, room.poll.ids[1]!);
    expect(await room.host.command({ cmd: 'revealResults' })).toEqual(OK);
    await room.quiet();
    room.clear();
    await room.goTo(1);
    const afterReturn = room.own();
    const staffAfter = await room.standings();

    // Then
    expect(atReveal.map((events) => events.at(-1))).toMatchObject([
      { rank: 1, players: 2 },
      { total: 0, rank: 2, players: 2 },
    ]);
    expect(afterReturn).toStrictEqual(atReveal.map((events) => [events.at(-1)]));
    expect(staffBefore).toHaveLength(1);
    expect(staffAfter).toStrictEqual(staffBefore);
    expect(
      storedResponses(room.t)
        .filter(({ slide_id }) => slide_id === pollId)
        .map(({ score }) => score),
    ).toEqual([null, null]);
  });

  it('accepts the podium on the last quiz question when a poll follows it', async () => {
    // Given
    const room = await mixedRoom();
    await room.playQuiz();
    const pollId = await room.goTo(2);
    await room.answer(room.phone, pollId, room.poll.ids[0]!);
    await room.goTo(1);

    // When
    const ack = await room.host.command({ cmd: 'showStandings', view: 'podium' });

    // Then
    expect(ack).toStrictEqual(OK);
    expect(await room.host.next('standings')).toMatchObject({ view: 'podium' });
  });

  it.each([
    ['open', []],
    ['closed', [{ cmd: 'closeAnswers' }]],
    ['results', [{ cmd: 'revealResults' }]],
  ] as const)('refuses the leaderboard on a poll that is %s', async (phase, commands) => {
    // Given
    const room = await mixedRoom();
    await room.playQuiz();
    await room.goTo(2);
    for (const command of commands) expect(await room.host.command(command)).toEqual(OK);
    await room.quiet();
    room.clear();

    // When
    const ack = await room.host.command({ cmd: 'showStandings', view: 'leaderboard' });
    await room.quiet();

    // Then
    expect(ack).toStrictEqual(refused('invalid_command'));
    expect(lastState(room.phone).phase).toBe(phase);
    expect(room.clients.flatMap((client) => client.all('standings'))).toEqual([]);
  });
});
