import { describe, expect, it } from 'vitest';
import { OK, until } from './socket-responses-spec-support.js';
import { registerSocketCleanup, type TestClient } from './socket-spec-support.js';
import {
  BOTH_REVEALED,
  EXAMPLE_ENTRIES,
  REVEAL_UNSCORED,
  SLIDES,
  entry,
  breakTotalsQuery,
  seedResponse,
  slideIdsOf,
  standingsRoom,
  unscoredSlides,
} from './standings-spec-support.js';

/** Story 104 over real sockets: removals and restores, failures and what gets logged. */

registerSocketCleanup();

const LEADERBOARD = { cmd: 'showStandings', view: 'leaderboard' } as const;
const HIDDEN = { cmd: 'showStandings', view: 'hidden' } as const;
const WITHOUT_ADA = [entry(1, 'Grace', 1200), entry(1, 'Linus', 1200), entry(3, 'Ken', 0)];

type Room = Awaited<ReturnType<typeof standingsRoom>>;

const standingsOf = (client: TestClient) => client.all('standings');
const remove = (room: Room, name: string) =>
  ({ cmd: 'removeParticipant', participantId: room.idOf(name) }) as const;
const restore = (room: Room, name: string) =>
  ({ cmd: 'restoreParticipant', participantId: room.idOf(name) }) as const;

/** The example, both scored slides revealed, the second one current. */
async function exampleRoom(shown: boolean): Promise<Room> {
  const room = await standingsRoom();
  room.seedExample();
  await room.given(...BOTH_REVEALED, ...(shown ? [LEADERBOARD] : []));
  return room;
}

describe('removing and restoring a participant (story 104 AC-6)', () => {
  it('updates everyone within 1 second and keeps the view and seq', async () => {
    // Given
    const room = await exampleRoom(true);
    const { seq } = room.t.storedState(room.session.id);
    const [ada, ...others] = room.phones as [TestClient, ...TestClient[]];
    const command = remove(room, 'Ada');
    const sentAt = performance.now();

    // When
    await room.run(command);
    for (const client of [...room.staff, ...others]) await client.next('standings');
    const elapsed = performance.now() - sentAt;
    await ada.next('disconnect');
    await room.quiet();

    // Then
    expect(elapsed).toBeLessThan(1000);
    for (const client of room.staff) {
      expect(standingsOf(client)).toEqual([{ view: 'leaderboard', entries: WITHOUT_ADA }]);
    }
    expect(others.map(standingsOf)).toEqual([
      [{ total: 1200, rank: 1, players: 3 }],
      [{ total: 1200, rank: 1, players: 3 }],
      [{ total: 0, rank: 3, players: 3 }],
    ]);
    expect(ada.names()).toContain('removed');
    expect(standingsOf(ada)).toEqual([]);
    // `quiet` changes the banner, so it is one above the removal.
    expect(room.t.storedState(room.session.id)).toMatchObject({
      seq: (seq as number) + 1,
      standings: 'leaderboard',
    });
  });

  it('brings back the stored total, also for the restored participant who connects', async () => {
    // Given
    const room = await exampleRoom(true);
    await room.given(remove(room, 'Ada'));
    const sentAt = performance.now();

    // When
    await room.run(restore(room, 'Ada'));
    const staffEvents = await Promise.all(room.staff.map((client) => client.next('standings')));
    const elapsed = performance.now() - sentAt;
    const phone = await room.t.connected(room.session, 'participant', room.ada.cookie);

    // Then
    expect(elapsed).toBeLessThan(1000);
    expect(staffEvents).toEqual(Array(2).fill({ view: 'leaderboard', entries: EXAMPLE_ENTRIES }));
    expect(await phone.next('standings')).toEqual({ total: 1500, rank: 1, players: 4 });
  });

  it('sends the state at send time for two removals in a row', async () => {
    // Given
    const room = await exampleRoom(true);
    const sentAt = performance.now();

    // When
    await room.run(remove(room, 'Ada'), remove(room, 'Linus'));
    const last = await until<{ entries: object[] }>(
      room.display,
      'standings',
      (event) => event.entries.length === 2,
    );

    // Then
    expect(performance.now() - sentAt).toBeLessThan(1000);
    expect(last.entries).toEqual([entry(1, 'Grace', 1200), entry(2, 'Ken', 0)]);
  });

  it.each(['remove', 'restore'] as const)(
    'sends staff nothing on %s while hidden, and participants their own',
    async (action) => {
      // Given
      const room = await exampleRoom(false);
      if (action === 'restore') await room.given(remove(room, 'Ken'));

      // When
      await room.run(action === 'remove' ? remove(room, 'Ken') : restore(room, 'Ken'));
      await room.quiet();

      // Then
      const players = action === 'remove' ? 3 : 4;
      for (const client of room.staff) expect(standingsOf(client)).toEqual([]);
      for (const phone of room.phones.slice(0, 3)) {
        expect(standingsOf(phone)).toEqual([expect.objectContaining({ players })]);
      }
    },
  );

  it.each([
    ['an unrevealed slide', SLIDES, []],
    ['a content slide', SLIDES, [{ cmd: 'goTo', index: 2 }]],
    ['a revealed answering slide', unscoredSlides('answering'), REVEAL_UNSCORED],
    ['a revealed shared slide', unscoredSlides('shared'), REVEAL_UNSCORED],
  ] as const)('sends nobody standings on %s', async (_name, slides, commands) => {
    // Given
    const room = await standingsRoom({ slides: [...slides] });
    await room.given(...commands);

    // When
    await room.run(remove(room, 'Ken'), restore(room, 'Ken'));
    await room.quiet();

    // Then
    for (const client of room.clients) expect(standingsOf(client)).toEqual([]);
  });

  it('sends nothing for a participant who is already removed', async () => {
    // Given
    const room = await exampleRoom(true);
    await room.given(remove(room, 'Ada'));

    // When
    const ack = await room.host.command(remove(room, 'Ada'));
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    for (const client of room.clients) expect(standingsOf(client)).toEqual([]);
  });
});

const failures = (room: Room) => room.t.entries('live_standings_failed');

interface Action {
  name: string;
  before: (room: Room) => Parameters<TestClient['command']>[0][];
  act: (room: Room) => Parameters<TestClient['command']>[0];
  /** What the host still gets besides the ack. */
  sends: 'state' | 'participants';
  /** The states the command itself sends the host; its slide is the first one. */
  states: object[];
}

const ACTIONS: Action[] = [
  {
    name: 'shows the leaderboard',
    before: () => [{ cmd: 'revealResults' }],
    act: () => LEADERBOARD,
    sends: 'state',
    states: [{ phase: 'results', standings: 'leaderboard' }],
  },
  {
    name: 'reveals a scored slide',
    before: () => [],
    act: () => ({ cmd: 'revealResults' }),
    sends: 'state',
    states: [{ phase: 'results', standings: 'hidden' }],
  },
  {
    name: 'returns to a revealed slide',
    before: () => [{ cmd: 'revealResults' }, { cmd: 'next' }],
    act: () => ({ cmd: 'prev' }),
    sends: 'state',
    states: [{ phase: 'results', standings: 'hidden' }],
  },
  {
    name: 'removes a participant',
    before: () => [{ cmd: 'revealResults' }, LEADERBOARD],
    act: (room) => remove(room, 'Ken'),
    sends: 'participants',
    states: [],
  },
  {
    name: 'restores a participant',
    before: (room) => [{ cmd: 'revealResults' }, LEADERBOARD, remove(room, 'Ken')],
    act: (room) => restore(room, 'Ken'),
    sends: 'participants',
    states: [],
  },
];

describe('a failing standings query (story 104 AC-8)', () => {
  it.each(ACTIONS)(
    'acks and sends the rest when the host $name, and logs one error',
    async ({ before, act, sends, states }) => {
      // Given
      const room = await standingsRoom();
      await room.given(...before(room));
      const repair = breakTotalsQuery(room.sqlite);

      // When
      const ack = await room.host.command(act(room));
      await room.quiet();
      repair();

      // Then
      expect(ack).toEqual(OK);
      expect(room.host.names()).toContain(sends);
      // The last state is that of the banner change `quiet` made.
      const [firstSlide] = slideIdsOf(room.sqlite, room.session.id);
      expect(room.host.all('state').slice(0, -1)).toMatchObject(
        states.map((state) => ({ ...state, slide: { id: firstSlide } })),
      );
      for (const client of room.clients) expect(standingsOf(client)).toEqual([]);
      expect(failures(room)).toEqual([
        expect.objectContaining({ level: 'error', sessionId: room.session.id }),
      ]);
    },
  );

  it('keeps connecting clients, and sends standings on reconnect once it works', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' }, LEADERBOARD);
    const repair = breakTotalsQuery(room.sqlite);
    const connect = async () => [
      await room.t.connected(room.session, 'display', room.screen),
      await room.t.connected(room.session, 'participant', room.ada.cookie),
    ];

    // When
    const clients = await connect();
    await room.quiet();
    const failed = clients.map((client) => [client.socket.connected, standingsOf(client)]);
    const logged = failures(room).length;
    repair();
    const [display, phone] = (await connect()) as [TestClient, TestClient];

    // Then
    expect(failed).toEqual([
      [true, []],
      [true, []],
    ]);
    expect(logged).toBe(2);
    expect(await display.next('standings')).toMatchObject({ view: 'leaderboard' });
    expect(await phone.next('standings')).toEqual({ total: 0, rank: 1, players: 4 });
  });

  it('sends them again after hiding and showing once the query works', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' });
    const repair = breakTotalsQuery(room.sqlite);
    await room.given(LEADERBOARD);
    repair();

    // When
    await room.run(HIDDEN, LEADERBOARD);

    // Then
    for (const client of room.staff) {
      expect(await client.next('standings')).toMatchObject({ view: 'leaderboard' });
    }
  });

  it('gives no ack and changes nothing when the state cannot be written', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' });
    const before = room.t.row(room.session.id);
    const repair = room.t.failStateWrites(room.session.id);

    // When
    void room.host.command(LEADERBOARD);
    await room.t.logged('live_message_failed');
    repair();
    await room.quiet();

    // Then
    // The one ack is that of the banner change `quiet` made afterwards.
    expect(room.host.all('ack')).toEqual([OK]);
    for (const client of room.clients) {
      expect(client.all('state')).toHaveLength(1);
      expect(standingsOf(client)).toEqual([]);
    }
    expect(JSON.parse(before?.state ?? '{}')).toMatchObject({ standings: 'hidden' });
    expect(room.t.storedState(room.session.id)['standings']).toBe('hidden');
  });
});

describe('logs (story 104)', () => {
  it('hold no nickname, total, rank or answer time, with a working and a failing query', async () => {
    // Given
    const names = ['Zqada', 'Zqgrace'];
    const room = await standingsRoom({ names });
    const [first = ''] = slideIdsOf(room.sqlite, room.session.id);
    seedResponse(room.sqlite, room.session.id, first, room.idOf('Zqada'), 987_654, 876_543);
    room.t.lines.length = 0;

    // When
    await room.given({ cmd: 'revealResults' }, LEADERBOARD);
    const repair = breakTotalsQuery(room.sqlite);
    await room.given(HIDDEN, LEADERBOARD);
    repair();

    // Then
    expect(failures(room).length).toBeGreaterThan(0);
    const text = room.t.lines
      .join('')
      .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '')
      .replace(/"time":("[^"]*"|\d+)/g, '');
    expect(text).not.toMatch(/Zqada|Zqgrace|987654|876543/);
    const keys = room.t.entries().flatMap((line) => Object.keys(line));
    expect(keys.filter((key) => /nickname|total|rank|players|entries|time_?ms/i.test(key))).toEqual(
      [],
    );
  });
});
