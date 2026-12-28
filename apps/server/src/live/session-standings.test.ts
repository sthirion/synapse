import {
  participantStandingsEvent,
  staffStandingsEvent,
  type ControlCommand,
  type StandingsView,
} from '@synapse/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scoredRegistry } from '../../test/fixtures/slide-types.js';
import { ADA, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { JoinService } from './join-service.js';
import {
  createRuntimeFixture,
  fakeClient,
  payloadsOf,
  type FakeClient,
  type FixtureSlide,
} from './live-runtime-test-support.js';
import { createMessageHandler } from './message-handler.js';

const START = new Date('2026-12-24T18:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});

afterEach(() => {
  vi.useRealTimers();
});

const SLIDES: FixtureSlide[] = [
  { type: 'scored', config: { title: 'One' } },
  { type: 'scored', config: { title: 'Two' } },
  { type: 'content', config: { title: 'Three', body: '' } },
];

const show = (view: StandingsView): ControlCommand => ({ cmd: 'showStandings', view });
const standingsOf = (client: FakeClient) => payloadsOf(client, 'standings');
const lastState = (client: FakeClient) => payloadsOf(client, 'state').at(-1) ?? {};

/** On slide 1 (open), with four players; the example of AC-4 is stored for both slides. */
function room(slides: FixtureSlide[] = SLIDES) {
  const f = createRuntimeFixture(slides, scoredRegistry);
  const [ada, linus, grace, ken] = ['Ada', 'Linus', 'Grace', 'Ken'].map(
    (nickname) => f.addParticipant(nickname).id,
  ) as [string, string, string, string];
  const run = (command: ControlCommand) => f.runtime.execute(command);
  const answer = (slide: number, participantId: string, score: number | null, ms: number | null) =>
    f.responses.save([
      {
        sessionId: f.sessionId,
        slideId: f.slideIds[slide] ?? '',
        participantId,
        payload: { choice: 1 },
        score,
        responseMs: ms,
        submittedAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);
  answer(0, ada, 900, 2000);
  answer(0, linus, 700, 6000);
  answer(0, grace, 600, 4000);
  answer(1, ada, 600, 8000);
  answer(1, linus, 500, 9000);
  answer(1, grace, 600, 4000);
  run({ cmd: 'start' });

  const host = f.connectHost();
  const display = f.connectDisplay();
  const phones = {
    ada: f.connectParticipant(ada, 'Ada'),
    linus: f.connectParticipant(linus, 'Linus'),
    ken: f.connectParticipant(ken, 'Ken'),
  };
  const clients = [host, display, ...Object.values(phones)];
  const clear = () => {
    for (const client of clients) client.events.length = 0;
  };
  /** Reveals both scored slides and stays on the second. */
  const revealBoth = () => {
    run({ cmd: 'revealResults' });
    run({ cmd: 'next' });
    run({ cmd: 'revealResults' });
    vi.advanceTimersByTime(1000);
    clear();
  };
  const totals = vi.spyOn(f.responses, 'listTotals');
  const failTotals = () =>
    totals.mockImplementation(() => {
      throw Object.assign(new Error('Ada 1500'), { code: 'SQLITE_ERROR' });
    });
  clear();
  return {
    ...f,
    ids: { ada, linus, grace, ken },
    run,
    answer,
    host,
    display,
    phones,
    clients,
    clear,
    revealBoth,
    totals,
    failTotals,
  };
}

const EXAMPLE = [
  { rank: 1, nickname: 'Ada', total: 1500 },
  { rank: 2, nickname: 'Grace', total: 1200 },
  { rank: 2, nickname: 'Linus', total: 1200 },
  { rank: 4, nickname: 'Ken', total: 0 },
];

describe('showStandings (AC-1, AC-2)', () => {
  it('sends hosts and displays the standings after the state, participants the state only', () => {
    const f = room();
    f.revealBoth();
    const { seq } = f.storedState();

    const outcome = f.run(show('leaderboard'));

    expect(outcome.ack).toEqual({ ok: true });
    for (const client of [f.host, f.display]) {
      expect(client.events.map(([event]) => event)).toEqual(['state', 'standings']);
      expect(standingsOf(client)).toEqual([{ view: 'leaderboard', entries: EXAMPLE }]);
      expect(staffStandingsEvent.safeParse(standingsOf(client)[0]).success).toBe(true);
    }
    for (const client of f.clients) {
      expect(lastState(client)).toMatchObject({ standings: 'leaderboard', seq: seq + 1 });
    }
    for (const phone of Object.values(f.phones)) {
      expect(phone.events.map(([event]) => event)).toEqual(['state']);
    }
    expect(f.storedState().standings).toBe('leaderboard');
  });

  it('switches to the podium with one state and the first three', () => {
    const f = room();
    f.revealBoth();
    f.run(show('leaderboard'));
    f.clear();

    f.run(show('podium'));

    expect(payloadsOf(f.host, 'state')).toHaveLength(1);
    expect(standingsOf(f.host)).toEqual([{ view: 'podium', entries: EXAMPLE.slice(0, 3) }]);
  });

  it('keeps a blank screen blank', () => {
    const f = room();
    f.revealBoth();
    f.run({ cmd: 'setBlank', blank: true });

    f.run(show('leaderboard'));

    expect(lastState(f.display)).toMatchObject({ blank: true, standings: 'leaderboard' });
  });

  it('gives a session without players an empty list', () => {
    const f = createRuntimeFixture(SLIDES, scoredRegistry);
    f.runtime.execute({ cmd: 'start' });
    f.runtime.execute({ cmd: 'revealResults' });
    const host = f.connectHost();

    f.runtime.execute(show('leaderboard'));

    expect(standingsOf(host)).toEqual([{ view: 'leaderboard', entries: [] }]);
  });

  it('tells hosts only which views are accepted, also while one is shown', () => {
    const f = room();
    const open = lastState(f.connectHost())['allowedStandings'];
    f.run({ cmd: 'revealResults' });
    const first = lastState(f.host)['allowedStandings'];
    f.run({ cmd: 'next' });
    f.run({ cmd: 'revealResults' });
    f.run(show('podium'));

    expect([open, first, lastState(f.host)['allowedStandings']]).toEqual([
      [],
      ['leaderboard'],
      ['leaderboard', 'podium'],
    ]);
    expect(lastState(f.display)).not.toHaveProperty('allowedStandings');
    expect(lastState(f.phones.ada)).not.toHaveProperty('allowedStandings');
  });

  it('counts a later slide with an unreadable type as not scored', () => {
    const f = room([
      SLIDES[0] as FixtureSlide,
      SLIDES[1] as FixtureSlide,
      { type: 'zq-unknown' as FixtureSlide['type'] },
    ]);
    f.revealBoth();

    const outcome = f.run(show('podium'));

    expect(outcome.ack).toEqual({ ok: true });
    expect(lastState(f.host)['allowedStandings']).toEqual(['leaderboard', 'podium']);
    expect(standingsOf(f.host)).toHaveLength(1);
  });

  it('shows the podium while an earlier scored slide is unrevealed, without its points', () => {
    const f = room();
    f.run({ cmd: 'next' });
    f.run({ cmd: 'revealResults' });
    f.clear();

    const outcome = f.run(show('podium'));

    expect(outcome.ack).toEqual({ ok: true });
    expect(standingsOf(f.host)).toEqual([
      {
        view: 'podium',
        entries: [
          { rank: 1, nickname: 'Grace', total: 600 },
          { rank: 1, nickname: 'Ada', total: 600 },
          { rank: 3, nickname: 'Linus', total: 500 },
        ],
      },
    ]);
  });

  it('refuses the podium with a scored slide still to come, and sends nothing', () => {
    const f = room();
    f.run({ cmd: 'revealResults' });
    const stored = f.storedState();
    f.clear();

    const outcome = f.run(show('podium'));

    expect(outcome.ack).toEqual({ ok: false, error: 'invalid_command' });
    expect(f.storedState()).toEqual(stored);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });

  it('changes and sends nothing when the state cannot be written', () => {
    const f = room();
    f.revealBoth();
    const stored = f.storedState();
    f.failStateWrites();

    expect(() => f.run(show('leaderboard'))).toThrow();

    expect(f.storedState()).toEqual(stored);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });
});

describe('hiding and navigation (AC-3)', () => {
  it('sends no standings when they are hidden', () => {
    const f = room();
    f.revealBoth();
    f.run(show('leaderboard'));
    f.clear();

    f.run(show('hidden'));

    expect(lastState(f.phones.ada)['standings']).toBe('hidden');
    expect(f.clients.flatMap(standingsOf)).toEqual([]);
  });

  it.each<ControlCommand>([
    show('leaderboard'),
    { cmd: 'setBanner', visible: false },
    { cmd: 'setBlank', blank: true },
    { cmd: 'setJoinLocked', locked: true },
  ])('does not send the shown standings again after %o', (command) => {
    const f = room();
    f.revealBoth();
    f.run(show('leaderboard'));
    f.clear();

    f.run(command);

    expect(f.clients.flatMap(standingsOf)).toEqual([]);
  });

  it('keeps the view on next on the last slide, without sending it again', () => {
    const f = room(SLIDES.slice(0, 2));
    f.revealBoth();
    f.run(show('leaderboard'));
    f.clear();

    f.run({ cmd: 'next' });

    expect(f.storedState().standings).toBe('leaderboard');
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });
});

describe('totals (AC-4)', () => {
  it('counts an answered slide only once it is revealed, and only once', () => {
    const f = room();
    f.run({ cmd: 'next' });
    f.run({ cmd: 'revealResults' });
    const before = standingsOf(f.phones.ada).at(-1);
    f.run({ cmd: 'prev' });
    f.run({ cmd: 'revealResults' });
    f.run({ cmd: 'next' });

    expect(before).toEqual({ total: 600, rank: 1, players: 4 });
    expect(standingsOf(f.phones.ada).at(-1)).toEqual({ total: 1500, rank: 1, players: 4 });
  });

  it('leaves out the participants of another session', () => {
    const f = room();
    const other = f.sessions.start(WORKSPACE_ID, ADA, f.addPresentation(['Other']));
    new JoinService({ repository: f.repository, maxParticipants: 500 }).join(
      { code: other.joinCode ?? '', nickname: 'Zed' },
      () => undefined,
    );
    f.revealBoth();

    f.run(show('leaderboard'));
    const ken = f.connectParticipant(f.ids.ken, 'Ken');

    expect(standingsOf(f.host)).toEqual([{ view: 'leaderboard', entries: EXAMPLE }]);
    expect(standingsOf(ken)).toEqual([{ total: 0, rank: 4, players: 4 }]);
  });

  it('counts a null score and a null time as 0', () => {
    const f = room();
    f.answer(0, f.ids.ken, null, null);
    f.revealBoth();

    f.run(show('leaderboard'));

    expect(standingsOf(f.host)).toEqual([{ view: 'leaderboard', entries: EXAMPLE }]);
  });
});

describe('a participant’s own standing (AC-5)', () => {
  it('reaches every participant after the state, computed once', () => {
    const f = room();

    f.run({ cmd: 'revealResults' });

    for (const phone of Object.values(f.phones)) {
      const names = phone.events.map(([event]) => event);
      expect(names.indexOf('standings')).toBeGreaterThan(names.indexOf('state'));
      expect(participantStandingsEvent.safeParse(standingsOf(phone)[0]).success).toBe(true);
    }
    expect(standingsOf(f.phones.ken)).toEqual([{ total: 0, rank: 4, players: 4 }]);
    expect(standingsOf(f.phones.linus)).toEqual([{ total: 700, rank: 2, players: 4 }]);
    expect(standingsOf(f.host)).toEqual([]);
    expect(standingsOf(f.display)).toEqual([]);
    expect(f.totals).toHaveBeenCalledOnce();
  });

  it('computes once for 500 participants', () => {
    const f = room();
    const phones = Array.from({ length: 496 }, (_, index) =>
      f.connectParticipant(f.addParticipant(`P${index}`).id, `P${index}`),
    );

    f.run({ cmd: 'revealResults' });

    expect(f.totals).toHaveBeenCalledOnce();
    expect(phones.every((phone) => standingsOf(phone).length === 1)).toBe(true);
  });

  it('is sent again when the host returns to a revealed slide', () => {
    const f = room();
    f.run({ cmd: 'revealResults' });
    f.run({ cmd: 'next' });
    f.clear();

    f.run({ cmd: 'prev' });

    expect(standingsOf(f.phones.ada)).toEqual([{ total: 900, rank: 1, players: 4 }]);
  });

  it('is sent on connect while standings are hidden, with total 0 for a late joiner', () => {
    const f = room();
    f.run({ cmd: 'revealResults' });
    const late = f.addParticipant('Late').id;

    const phone = f.connectParticipant(late, 'Late');

    expect(phone.events.map(([event]) => event)).toEqual(['state', 'standings']);
    expect(standingsOf(phone)).toEqual([{ total: 0, rank: 4, players: 5 }]);
  });

  it.each<[string, ControlCommand[]]>([
    ['open', []],
    ['closed', [{ cmd: 'closeAnswers' }]],
    ['on a slide that is not scored', [{ cmd: 'goTo', index: 2 }]],
  ])('is not sent while the slide is %s', (_name, commands) => {
    const f = room();
    for (const command of commands) f.run(command);

    const phone = f.connectParticipant(f.ids.ada, 'Ada');

    expect(standingsOf(phone)).toEqual([]);
    expect(f.clients.flatMap(standingsOf)).toEqual([]);
    expect(f.totals).not.toHaveBeenCalled();
  });
});

describe('connecting hosts and displays (AC-1)', () => {
  it.each(['connectHost', 'connectDisplay'] as const)(
    '%s while shown gets the standings after the state',
    (connect) => {
      const f = room();
      f.revealBoth();
      f.run(show('leaderboard'));

      const client = f[connect]();

      const names = client.events.map(([event]) => event);
      expect(names[0]).toBe('state');
      expect(standingsOf(client)).toEqual([{ view: 'leaderboard', entries: EXAMPLE }]);
    },
  );

  it('gets none while hidden', () => {
    const f = room();
    f.revealBoth();
    f.totals.mockClear();

    expect(standingsOf(f.connectHost())).toEqual([]);
    expect(f.totals).not.toHaveBeenCalled();
  });
});

describe('removing and restoring (AC-6)', () => {
  function shown() {
    const f = room();
    f.revealBoth();
    f.run(show('leaderboard'));
    vi.advanceTimersByTime(1000);
    f.clear();
    return f;
  }

  it('sends the standings without the removed participant, keeping view and seq', () => {
    const f = shown();
    const { seq } = f.storedState();

    f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });

    const entries = [
      { rank: 1, nickname: 'Grace', total: 1200 },
      { rank: 1, nickname: 'Linus', total: 1200 },
      { rank: 3, nickname: 'Ken', total: 0 },
    ];
    expect(standingsOf(f.host)).toEqual([{ view: 'leaderboard', entries }]);
    expect(standingsOf(f.display)).toEqual([{ view: 'leaderboard', entries }]);
    expect(standingsOf(f.phones.ken)).toEqual([{ total: 0, rank: 3, players: 3 }]);
    expect(f.phones.ada.events).toEqual([['removed', {}]]);
    expect(f.storedState()).toMatchObject({ seq, standings: 'leaderboard' });
  });

  it('gives a restored participant the stored total again', () => {
    const f = shown();
    f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });
    vi.advanceTimersByTime(1000);
    f.clear();

    f.run({ cmd: 'restoreParticipant', participantId: f.ids.ada });
    const phone = f.connectParticipant(f.ids.ada, 'Ada');

    expect(standingsOf(f.host)).toEqual([{ view: 'leaderboard', entries: EXAMPLE }]);
    expect(standingsOf(phone)).toEqual([{ total: 1500, rank: 1, players: 4 }]);
  });

  it('sends a change inside the window at its end, within one second', () => {
    const f = shown();
    f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });
    f.run({ cmd: 'removeParticipant', participantId: f.ids.linus });
    const atOnce = standingsOf(f.host).length;

    vi.advanceTimersByTime(250);

    expect(atOnce).toBe(1);
    expect(standingsOf(f.host)).toHaveLength(2);
    expect(standingsOf(f.phones.ken).at(-1)).toEqual({ total: 0, rank: 2, players: 2 });
  });

  it('sends staff nothing after a hide, and nothing at all after leaving the slide', () => {
    const f = shown();
    f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });
    f.run({ cmd: 'removeParticipant', participantId: f.ids.linus });
    f.run(show('hidden'));
    f.run({ cmd: 'next' });
    f.clear();

    vi.advanceTimersByTime(1000);

    expect(f.clients.flatMap(standingsOf)).toEqual([]);
  });

  it('sends staff nothing while hidden, participants their own', () => {
    const f = room();
    f.revealBoth();

    f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });

    expect(standingsOf(f.host)).toEqual([]);
    expect(standingsOf(f.display)).toEqual([]);
    expect(standingsOf(f.phones.ken)).toEqual([{ total: 0, rank: 3, players: 3 }]);
  });

  it('sends nobody anything on a slide that is not revealed', () => {
    const f = room();

    f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });
    vi.advanceTimersByTime(1000);

    expect(f.clients.flatMap(standingsOf)).toEqual([]);
  });

  it('sends nothing for an already removed participant', () => {
    const f = shown();
    f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });
    vi.advanceTimersByTime(1000);
    f.clear();

    const outcome = f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });
    vi.advanceTimersByTime(1000);

    expect(outcome.ack).toEqual({ ok: true });
    expect(f.clients.flatMap(standingsOf)).toEqual([]);
  });

  it('leaves no timer behind a disposed runtime', () => {
    const f = shown();
    f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });
    f.run({ cmd: 'removeParticipant', participantId: f.ids.linus });

    f.runtime.dispose();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a failing standings query (AC-8)', () => {
  const errors = (f: ReturnType<typeof room>) => vi.mocked(f.logger.error).mock.calls;
  const onRevealedFirst = (f: ReturnType<typeof room>) => f.run({ cmd: 'revealResults' });

  it.each<[string, (f: ReturnType<typeof room>) => void, ControlCommand]>([
    ['showing', onRevealedFirst, show('leaderboard')],
    ['a reveal', () => {}, { cmd: 'revealResults' }],
    [
      'a return',
      (f) => {
        onRevealedFirst(f);
        f.run({ cmd: 'next' });
      },
      { cmd: 'prev' },
    ],
  ])('leaves the command working on %s, with one error', (_name, prepare, command) => {
    const f = room();
    prepare(f);
    vi.advanceTimersByTime(1000);
    f.clear();
    f.failTotals();

    const outcome = f.run(command);

    expect(outcome.ack).toEqual({ ok: true });
    expect(payloadsOf(f.host, 'state')).toHaveLength(1);
    expect(f.clients.flatMap(standingsOf)).toEqual([]);
    expect(errors(f)).toEqual([
      [
        'live_standings_failed',
        { sessionId: f.sessionId, error: { name: 'Error', code: 'SQLITE_ERROR' } },
      ],
    ]);
  });

  it.each(['removeParticipant', 'restoreParticipant'] as const)(
    'leaves %s working, with one error',
    (cmd) => {
      const f = room();
      onRevealedFirst(f);
      f.run(show('leaderboard'));
      if (cmd === 'restoreParticipant') {
        f.run({ cmd: 'removeParticipant', participantId: f.ids.ada });
      }
      vi.advanceTimersByTime(1000);
      f.clear();
      f.failTotals();

      const outcome = f.run({ cmd, participantId: f.ids.ada });
      vi.advanceTimersByTime(1000);

      expect(outcome.ack).toEqual({ ok: true });
      expect(payloadsOf(f.host, 'participants')).toHaveLength(1);
      expect(f.clients.flatMap(standingsOf)).toEqual([]);
      expect(errors(f)).toHaveLength(1);
    },
  );

  it('keeps a connecting client, and sends the standings again once the query works', () => {
    const f = room();
    onRevealedFirst(f);
    f.run(show('leaderboard'));
    f.failTotals();

    const display = f.connectDisplay();
    const failed = display.events.map(([event]) => event);
    f.totals.mockRestore();
    const again = f.connectDisplay();
    f.run(show('hidden'));
    f.run(show('leaderboard'));

    expect(display.disconnected).toBe(false);
    expect(failed).toContain('state');
    expect(failed).not.toContain('standings');
    expect(errors(f)).toHaveLength(1);
    expect(standingsOf(again)).toHaveLength(2);
    expect(standingsOf(display)).toHaveLength(1);
  });
});

describe('authorization and logging', () => {
  const handlerFor = (f: ReturnType<typeof room>, role: 'participant' | 'display') => {
    const ack = vi.fn();
    const handle = createMessageHandler({
      sessionId: f.sessionId,
      credential:
        role === 'display'
          ? { role, tokenHash: 'x' }
          : { role, participantId: f.ids.ada, nickname: 'Ada' },
      access: { now: () => Date.now() } as Parameters<typeof createMessageHandler>[0]['access'],
      runtime: f.runtime,
      client: fakeClient({ role: 'display' }),
      logger: f.logger,
    });
    return { ack, send: () => handle('control', show('leaderboard'), ack) };
  };

  it.each(['participant', 'display'] as const)('refuses a %s', (role) => {
    const f = room();
    f.revealBoth();
    const stored = f.storedState();
    const { ack, send } = handlerFor(f, role);

    send();

    expect(ack).toHaveBeenCalledWith({ ok: false, error: 'forbidden' });
    expect(f.storedState()).toEqual(stored);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });

  it.each([false, true])('logs no nickname, total or time (failing query: %s)', (failing) => {
    const f = room();
    f.revealBoth();
    for (const log of Object.values(f.logger)) vi.mocked(log).mockClear();
    if (failing) f.failTotals();

    f.run(show('leaderboard'));

    const lines = Object.values(f.logger).flatMap((log) => vi.mocked(log).mock.calls);
    expect(JSON.stringify(lines)).not.toMatch(/Ada|Linus|Grace|Ken|1500|1200|8000|rank|total/);
  });
});
