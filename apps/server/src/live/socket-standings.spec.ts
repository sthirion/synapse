import { describe, expect, it } from 'vitest';
import { OK, refused, slide } from './socket-responses-spec-support.js';
import { createSession, registerSocketCleanup, type TestClient } from './socket-spec-support.js';
import {
  BOTH_REVEALED,
  EXAMPLE_ENTRIES,
  REVEAL_UNSCORED,
  SLIDES,
  entry,
  lobby,
  seedResponse,
  slideIdsOf,
  standingsRoom,
  unreadableRegistry,
  unscoredSlides,
} from './standings-spec-support.js';

/** Story 104 over real sockets: the `showStandings` command, totals and what each role receives. */

registerSocketCleanup();

const show = (view: 'hidden' | 'leaderboard' | 'podium') =>
  ({ cmd: 'showStandings', view }) as const;
const INVALID = refused('invalid_command');

type State = {
  seq: number;
  standings: string;
  allowedStandings?: string[];
  blank: boolean;
  slide: { id: string } | null;
};

const statesOf = (client: TestClient) => client.all<State>('state');
const standingsOf = (client: TestClient) => client.all('standings');

/** Both staff clients got exactly these events, and no participant got one. */
function expectStaffOnly(
  room: { staff: TestClient[]; phones: TestClient[] },
  events: object[],
): void {
  for (const client of room.staff) expect(standingsOf(client)).toStrictEqual(events);
  for (const phone of room.phones) expect(standingsOf(phone)).toEqual([]);
}

/** Runs a command that must change and send nothing. `quiet` adds the one `state` seen here. */
async function expectNothing(
  room: Awaited<ReturnType<typeof standingsRoom>>,
  client: TestClient,
  payload: unknown,
  ack: object,
): Promise<void> {
  const before = room.t.row(room.session.id);
  expect(await client.send(payload)).toEqual(ack);
  expect(room.t.row(room.session.id)).toEqual(before);
  await room.quiet();
  for (const each of room.clients) {
    expect(statesOf(each)).toHaveLength(1);
    expect(standingsOf(each)).toEqual([]);
  }
}

describe('showing the leaderboard (story 104 AC-1)', () => {
  it('sends the state to every role, then the entries to the host and display only', async () => {
    // Given
    const room = await standingsRoom();
    room.seedExample();
    await room.given(...BOTH_REVEALED);
    const seq = room.t.storedState(room.session.id)['seq'] as number;

    // When
    const ack = await room.host.command(show('leaderboard'));
    for (const client of room.staff) await client.next('standings');
    const hostNames = room.host.names();
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    expect(hostNames.indexOf('state')).toBeLessThan(hostNames.indexOf('standings'));
    for (const client of room.clients) {
      expect(statesOf(client)[0]).toMatchObject({ seq: seq + 1, standings: 'leaderboard' });
    }
    expectStaffOnly(room, [{ view: 'leaderboard', entries: EXAMPLE_ENTRIES }]);
  });

  it('sends exactly five entries when the sixth player ties with the fifth', async () => {
    // Given
    const names = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'];
    const room = await standingsRoom({ names });
    const [first = ''] = slideIdsOf(room.sqlite, room.session.id);
    for (const [index, name] of names.entries()) {
      const score = index < 4 ? 900 - index : 100;
      seedResponse(room.sqlite, room.session.id, first, room.idOf(name), score, 1000 * index);
    }
    await room.given({ cmd: 'revealResults' });

    // When
    await room.run(show('leaderboard'));

    // Then
    expect(await room.host.next('standings')).toEqual({
      view: 'leaderboard',
      entries: [
        entry(1, 'P1', 900),
        entry(2, 'P2', 899),
        entry(3, 'P3', 898),
        entry(4, 'P4', 897),
        entry(5, 'P5', 100),
      ],
    });
  });

  it('sends them after the first state to a host and a display that connect', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' }, show('leaderboard'));

    // When
    const host = await room.t.hostClient(room.session);
    const display = await room.t.connected(room.session, 'display', room.screen);

    // Then
    for (const client of [host, display]) {
      expect(await client.next('standings')).toMatchObject({ view: 'leaderboard' });
      expect(client.names().indexOf('state')).toBe(0);
    }
  });

  it('leaves a blank big screen blank', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' }, { cmd: 'setBlank', blank: true });

    // When
    await room.run(show('leaderboard'));

    // Then
    expect(await room.display.next('state')).toMatchObject({
      blank: true,
      standings: 'leaderboard',
    });
  });

  it.each([
    ['an open slide', []],
    ['a closed slide', [{ cmd: 'closeAnswers' }]],
    ['a slide without scores', [{ cmd: 'goTo', index: 2 }]],
  ] as const)('refuses it on %s, storing and sending nothing', async (_name, commands) => {
    // Given
    const room = await standingsRoom();
    await room.given(...commands);

    // When / Then
    await expectNothing(room, room.host, show('leaderboard'), INVALID);
  });

  it.each(['leaderboard', 'hidden'] as const)(
    'refuses %s in the lobby, storing and sending nothing',
    async (view) => {
      // Given
      const { t, session, host } = await lobby();
      const before = t.row(session.id);

      // When
      const ack = await host.command(show(view));

      // Then
      expect(ack).toEqual(INVALID);
      expect(t.row(session.id)).toEqual(before);
      expect(host.names()).toEqual(['ack']);
    },
  );
});

describe('the podium (story 104 AC-2)', () => {
  it('sends three players on the last scored slide, although the first was never revealed', async () => {
    // Given
    const room = await standingsRoom();
    room.seedExample();
    await room.given({ cmd: 'next' }, { cmd: 'revealResults' });

    // When
    await room.run(show('podium'));
    await room.quiet();

    // Then: the second slide alone, ordered by total, then time
    expectStaffOnly(room, [
      {
        view: 'podium',
        entries: [entry(1, 'Grace', 600), entry(1, 'Ada', 600), entry(3, 'Linus', 500)],
      },
    ]);
  });

  it('switches from the leaderboard in one change', async () => {
    // Given
    const room = await standingsRoom();
    await room.given(...BOTH_REVEALED, show('leaderboard'));
    const seq = room.t.storedState(room.session.id)['seq'] as number;

    // When
    await room.run(show('podium'));
    await room.host.next('standings');

    // Then
    expect(statesOf(room.host)).toHaveLength(1);
    expect(statesOf(room.host)[0]).toMatchObject({ seq: seq + 1, standings: 'podium' });
  });

  it('is refused while a scored slide is still to come', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' });

    // When / Then
    await expectNothing(room, room.host, show('podium'), INVALID);
  });

  it.each([
    ['an open slide', [], []],
    ['the revealed first scored slide', [{ cmd: 'revealResults' }], ['leaderboard']],
    ['the revealed last scored slide', BOTH_REVEALED, ['leaderboard', 'podium']],
  ] as const)('lists the accepted views to hosts only on %s', async (_name, commands, allowed) => {
    // Given
    const room = await standingsRoom();
    await room.given(...commands);

    // When
    const host = await room.t.hostClient(room.session);
    const display = await room.t.connected(room.session, 'display', room.screen);
    const phone = await room.t.connected(room.session, 'participant', room.ada.cookie);

    // Then
    expect(statesOf(host)[0]?.allowedStandings).toEqual(allowed);
    expect(statesOf(display)[0]).not.toHaveProperty('allowedStandings');
    expect(statesOf(phone)[0]).not.toHaveProperty('allowedStandings');
  });

  it('lists no view in the lobby', async () => {
    // Given
    const { t, session } = await lobby();

    // When
    const host = await t.hostClient(session);

    // Then
    expect(statesOf(host)[0]).toMatchObject({ standings: 'hidden', allowedStandings: [] });
  });

  it('counts a later slide whose type cannot be read as not scored, also in totals', async () => {
    // Given: the third slide is revealed while it can still be read
    const unreadable = unreadableRegistry();
    const room = await standingsRoom({
      slides: [slide('scored'), slide('scored'), slide('graded')],
      registry: unreadable.registry,
    });
    room.seedExample();
    const third = slideIdsOf(room.sqlite, room.session.id)[2] ?? '';
    seedResponse(room.sqlite, room.session.id, third, room.idOf('Ken'), 5000, 1);
    await room.given(...BOTH_REVEALED, { cmd: 'next' }, { cmd: 'revealResults' });
    unreadable.breakType();

    // When
    await room.run({ cmd: 'prev' }, show('podium'));
    await room.quiet();

    // Then
    expect(statesOf(room.host)[0]?.allowedStandings).toEqual(['leaderboard', 'podium']);
    expect(standingsOf(room.host)).toEqual([
      { view: 'podium', entries: EXAMPLE_ENTRIES.slice(0, 3) },
    ]);
  });
});

describe('hiding, navigation and refused commands (story 104 AC-3)', () => {
  it('hides them for every role without a standings event', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' }, show('leaderboard'));

    // When
    const ack = await room.host.command(show('hidden'));
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    for (const client of room.clients) {
      expect(statesOf(client)[0]?.standings).toBe('hidden');
      expect(standingsOf(client)).toEqual([]);
    }
  });

  it.each([
    ['next', { cmd: 'next' }, { cmd: 'prev' }],
    ['prev', { cmd: 'prev' }, { cmd: 'next' }],
    ['goTo', { cmd: 'goTo', index: 2 }, { cmd: 'goTo', index: 1 }],
  ] as const)('hides them for good when %s moves to another slide', async (_name, away, back) => {
    // Given
    const room = await standingsRoom();
    await room.given(...BOTH_REVEALED, show('leaderboard'));
    const shownSlide = slideIdsOf(room.sqlite, room.session.id)[1];

    // When
    await room.run(away);
    const moved = statesOf(room.host);
    await room.run(back);
    await room.quiet();

    // Then
    expect(moved).toHaveLength(1);
    expect(moved[0]?.slide?.id).not.toBe(shownSlide);
    expect(moved[0]?.standings).toBe('hidden');
    expect(statesOf(room.host)[1]).toMatchObject({
      slide: { id: shownSlide },
      standings: 'hidden',
    });
    for (const client of room.staff) expect(standingsOf(client)).toEqual([]);
  });

  it.each(['leaderboard', 'hidden'] as const)(
    'acks the %s view that is already set and does nothing',
    async (view) => {
      // Given
      const room = await standingsRoom();
      await room.given({ cmd: 'revealResults' }, ...(view === 'hidden' ? [] : [show(view)]));

      // When / Then
      await expectNothing(room, room.host, show(view), OK);
    },
  );

  it('keeps the view without sending again for next on the last slide and other changes', async () => {
    // Given: the scored slide is also the last one
    const room = await standingsRoom({ slides: [slide('scored')] });
    await room.given({ cmd: 'revealResults' }, show('leaderboard'));

    // When
    await room.run(
      { cmd: 'next' },
      { cmd: 'setBanner', visible: false },
      { cmd: 'setBlank', blank: true },
      { cmd: 'setJoinLocked', locked: true },
    );
    await room.quiet();

    // Then
    expect(statesOf(room.host).length).toBeGreaterThanOrEqual(3);
    expect(statesOf(room.host).every(({ standings }) => standings === 'leaderboard')).toBe(true);
    for (const client of room.clients) expect(standingsOf(client)).toEqual([]);
  });

  it.each([
    ['no view', { cmd: 'showStandings' }],
    ['an unknown view', { cmd: 'showStandings', view: 'table' }],
    ['an extra key', { cmd: 'showStandings', view: 'leaderboard', extra: 1 }],
  ])('refuses the command with %s', async (_name, payload) => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' });

    // When / Then
    await expectNothing(room, room.host, payload, INVALID);
  });
});

describe('totals and ranks (story 104 AC-4)', () => {
  const leaderboard = async (room: Awaited<ReturnType<typeof standingsRoom>>) => {
    room.host.clear();
    await room.run(show('leaderboard'));
    return (await room.host.next<{ entries: object[] }>('standings')).entries;
  };

  it('counts a slide left without a reveal only once it is revealed, and only once', async () => {
    // Given: the first slide was answered and left unrevealed
    const room = await standingsRoom();
    room.seedExample();
    await room.given({ cmd: 'next' }, { cmd: 'revealResults' });

    // When
    const before = await leaderboard(room);
    await room.run({ cmd: 'prev' }, { cmd: 'revealResults' });
    const revealed = await leaderboard(room);
    await room.run({ cmd: 'next' }, { cmd: 'prev' }, { cmd: 'next' });
    const revisited = await leaderboard(room);

    // Then
    expect(before).toEqual([
      entry(1, 'Grace', 600),
      entry(1, 'Ada', 600),
      entry(3, 'Linus', 500),
      entry(4, 'Ken', 0),
    ]);
    expect(revealed).toEqual(EXAMPLE_ENTRIES);
    expect(revisited).toEqual(EXAMPLE_ENTRIES);
  });

  it('counts a null score and a null answer time as 0', async () => {
    // Given
    const room = await standingsRoom();
    const [first = ''] = slideIdsOf(room.sqlite, room.session.id);
    seedResponse(room.sqlite, room.session.id, first, room.idOf('Ada'), null, null);
    seedResponse(room.sqlite, room.session.id, first, room.idOf('Linus'), 100, null);
    seedResponse(room.sqlite, room.session.id, first, room.idOf('Grace'), 100, 1);
    await room.given({ cmd: 'revealResults' });

    // When
    const entries = await leaderboard(room);

    // Then: Linus has time 0, so is before Grace; Ada and Ken share 0 points and 0 ms
    expect(entries).toEqual([
      entry(1, 'Linus', 100),
      entry(1, 'Grace', 100),
      entry(3, 'Ada', 0),
      entry(3, 'Ken', 0),
    ]);
  });

  it('leaves a removed participant out of the entries and ranks', async () => {
    // Given
    const room = await standingsRoom();
    room.seedExample();
    await room.given(...BOTH_REVEALED, {
      cmd: 'removeParticipant',
      participantId: room.idOf('Ada'),
    });

    // When
    const entries = await leaderboard(room);

    // Then
    expect(entries).toEqual([entry(1, 'Grace', 1200), entry(1, 'Linus', 1200), entry(3, 'Ken', 0)]);
  });
});

describe('a participant’s own standing (story 104 AC-5)', () => {
  const OWN = [
    { total: 1500, rank: 1, players: 4 },
    { total: 1200, rank: 2, players: 4 },
    { total: 1200, rank: 2, players: 4 },
    { total: 0, rank: 4, players: 4 },
  ];

  it('sends every participant exactly total, rank and players after the reveal state', async () => {
    // Given
    const room = await standingsRoom();
    room.seedExample();
    await room.given({ cmd: 'revealResults' }, { cmd: 'next' });

    // When
    await room.run({ cmd: 'revealResults' });
    await room.quiet();

    // Then
    expect(room.phones.map((phone) => standingsOf(phone))).toStrictEqual(OWN.map((own) => [own]));
    for (const phone of room.phones) {
      expect(phone.names().indexOf('state')).toBeLessThan(phone.names().indexOf('standings'));
    }
    for (const client of room.staff) expect(standingsOf(client)).toEqual([]);
  });

  it('sends it again when the host returns to a revealed slide', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' }, { cmd: 'next' });

    // When
    await room.run({ cmd: 'prev' });
    await room.quiet();

    // Then
    for (const phone of room.phones) {
      expect(standingsOf(phone)).toEqual([{ total: 0, rank: 1, players: 4 }]);
    }
  });

  it.each(['hidden', 'leaderboard'] as const)(
    'sends it to a participant who reconnects while standings are %s',
    async (view) => {
      // Given
      const room = await standingsRoom();
      room.seedExample();
      await room.given(...BOTH_REVEALED, ...(view === 'hidden' ? [] : [show(view)]));

      // When
      const phone = await room.t.connected(room.session, 'participant', room.ada.cookie);

      // Then
      expect(await phone.next('standings')).toStrictEqual(OWN[0]);
      expect(phone.names()[0]).toBe('state');
    },
  );

  it('gives a late joiner total 0', async () => {
    // Given
    const room = await standingsRoom();
    room.seedExample();
    await room.given(...BOTH_REVEALED);
    const late = await room.t.join(room.session, 'Late');

    // When
    const phone = await room.t.connected(room.session, 'participant', late.cookie);

    // Then
    expect(await phone.next('standings')).toEqual({ total: 0, rank: 4, players: 5 });
  });

  it.each([
    ['an open slide', []],
    ['a closed slide', [{ cmd: 'closeAnswers' }]],
    ['a content slide', [{ cmd: 'goTo', index: 2 }]],
  ] as const)('sends nothing on %s', async (_name, commands) => {
    // Given
    const room = await standingsRoom();
    await room.run(...commands);
    await room.quiet();

    // When
    const phone = await room.t.connected(room.session, 'participant', room.ada.cookie);
    await room.quiet();

    // Then
    expect(statesOf(phone).length).toBeGreaterThan(0);
    for (const client of [phone, ...room.phones]) expect(standingsOf(client)).toEqual([]);
  });
});

describe.each(['answering', 'shared'] as const)(
  'a revealed %s slide, which has no scores (story 104 AC-1, AC-5)',
  (type) => {
    it('sends nobody standings at the reveal, nor a participant who connects', async () => {
      // Given
      const room = await standingsRoom({ slides: unscoredSlides(type) });

      // When
      await room.run(...REVEAL_UNSCORED);
      const phone = await room.t.connected(room.session, 'participant', room.ada.cookie);
      await room.quiet();

      // Then
      expect(statesOf(phone).length).toBeGreaterThan(0);
      for (const client of [...room.clients, phone]) expect(standingsOf(client)).toEqual([]);
    });

    it('refuses the leaderboard and lists no view to the host', async () => {
      // Given
      const room = await standingsRoom({ slides: unscoredSlides(type) });
      await room.given(...REVEAL_UNSCORED);

      // When
      await expectNothing(room, room.host, show('leaderboard'), INVALID);
      const host = await room.t.hostClient(room.session);

      // Then
      expect(statesOf(host)[0]).toMatchObject({ phase: 'results', allowedStandings: [] });
    });
  },
);

describe('authorization and the message limit (story 104)', () => {
  it.each(['participant', 'display'] as const)(
    'refuses a %s with forbidden, storing and sending nothing',
    async (role) => {
      // Given
      const room = await standingsRoom();
      await room.given({ cmd: 'revealResults' });
      const client = role === 'display' ? room.display : room.phone;

      // When / Then
      await expectNothing(room, client, show('leaderboard'), refused('forbidden'));
      expect(client.socket.connected).toBe(true);
    },
  );

  it('refuses and disconnects a host who lost the right to run the session', async () => {
    // Given: an editor hosts in an organization and is then made a viewer
    const { t, host: owner } = await createSession();
    const workspaceId = await t.organization(owner);
    const editor = await t.signUp('editor@example.com', 'Editor');
    t.addMember(workspaceId, editor, 'editor');
    const session = await t.startSession(editor, { workspaceId, slides: SLIDES.slice(2) });
    const host = await t.hostClient(session);
    const demoted = await t.request(
      'PATCH',
      `/api/workspaces/${workspaceId}/members/${editor.id}`,
      { cookie: owner.cookie, body: { role: 'viewer' } },
    );
    expect(demoted.status).toBe(200);
    const before = t.row(session.id);
    host.clear();

    // When
    const ack = await host.command(show('leaderboard'));
    await host.next('disconnect');

    // Then
    expect(ack).toEqual(refused('forbidden'));
    expect(host.names()).toEqual(['ack', 'disconnect']);
    expect(t.row(session.id)).toEqual(before);
  });

  it('counts toward the message limit', async () => {
    // Given
    const room = await standingsRoom();
    await room.given({ cmd: 'revealResults' });
    room.t.advanceClock(1000);
    await Promise.all(
      Array.from({ length: 20 }, () => room.host.command({ cmd: 'setBlank', blank: false })),
    );

    // When
    const ack = await room.host.command(show('leaderboard'));

    // Then
    expect(ack).toEqual(refused('rate_limited'));
    expect(room.t.storedState(room.session.id)['standings']).toBe('hidden');
  });
});
