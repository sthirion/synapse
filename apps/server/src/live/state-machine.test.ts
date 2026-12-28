import type { Phase, SessionState } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import {
  expireDeadline,
  transition,
  type LiveState,
  type Slides,
  type StateCommand,
  type Transition,
} from './state-machine.js';

const NOW = 1_000_000;
const IDS = ['a', 'b', 'c'];
const LIMITS: (number | null)[] = [null, 30_000, null];

/** Slide `b` takes answers with a limit of 30 seconds, and is the only scored one. */
const slides: Slides = {
  count: 3,
  isScored: (index) => index === 1,
  idAt: (index) => IDS[index] ?? '',
  at: (index) => ({
    id: IDS[index] ?? '',
    acceptsResponses: index === 1,
    timeLimitMs: LIMITS[index] ?? null,
  }),
};

const state = (values: Partial<SessionState> = {}): SessionState => ({
  seq: 3,
  slideIndex: 0,
  phase: 'idle',
  deadline: null,
  joinLocked: false,
  bannerVisible: true,
  blank: false,
  standings: 'hidden',
  slideStates: {},
  ...values,
});

const live = (values: Partial<SessionState> = {}): LiveState => ({
  status: 'live',
  state: state(values),
});
const lobby = (): LiveState => ({ status: 'lobby', state: state({ slideIndex: -1 }) });

const run = (current: LiveState, command: StateCommand): Transition =>
  transition(current, command, slides, NOW);

const changed = (result: Transition): LiveState => {
  if (result.kind !== 'change') throw new Error(`expected a change, got ${result.kind}`);
  return result.next;
};

describe('transition: start and navigation', () => {
  it('start in the lobby goes live on slide 0 with no entry for any slide', () => {
    const next = changed(run(lobby(), { cmd: 'start' }));

    expect(next).toEqual({
      status: 'live',
      state: state({ slideIndex: 0, phase: 'idle', deadline: null, slideStates: {} }),
    });
  });

  it('start while live has no effect', () => {
    expect(run(live(), { cmd: 'start' }).kind).toBe('noop');
  });

  it.each<StateCommand>([{ cmd: 'next' }, { cmd: 'prev' }, { cmd: 'goTo', index: 0 }])(
    '$cmd in the lobby is invalid',
    (command) => {
      expect(run(lobby(), command).kind).toBe('invalid');
    },
  );

  it.each<[string, number, StateCommand, Transition['kind']]>([
    ['next on the last slide', 2, { cmd: 'next' }, 'noop'],
    ['prev on slide 0', 0, { cmd: 'prev' }, 'noop'],
    ['goTo the current slide', 1, { cmd: 'goTo', index: 1 }, 'noop'],
    ['goTo at the slide count', 0, { cmd: 'goTo', index: 3 }, 'invalid'],
  ])('%s gives %s', (_name, slideIndex, command, kind) => {
    expect(run(live({ slideIndex }), command).kind).toBe(kind);
  });

  it.each<[StateCommand, number]>([
    [{ cmd: 'next' }, 2],
    [{ cmd: 'prev' }, 0],
    [{ cmd: 'goTo', index: 2 }, 2],
  ])('%o from slide 1 goes to slide %i', (command, expected) => {
    expect(changed(run(live({ slideIndex: 1 }), command)).state.slideIndex).toBe(expected);
  });

  it('opens an answering slide on the first visit with its deadline', () => {
    const next = changed(run(live(), { cmd: 'next' }));

    expect(next.state).toMatchObject({ phase: 'open', deadline: NOW + 30_000 });
  });

  it('keeps the left slide in slideStates and never the current one', () => {
    const current = live({ slideIndex: 1, phase: 'results', slideStates: { a: idle() } });

    const next = changed(run(current, { cmd: 'prev' }));

    expect(next.state.slideStates).toEqual({ b: { phase: 'results', deadline: null } });
  });

  function idle() {
    return { phase: 'idle' as Phase, deadline: null };
  }

  it.each<[string, Phase, number | null, Phase, number | null]>([
    ['open before its deadline', 'open', NOW + 1, 'open', NOW + 1],
    ['open at its deadline', 'open', NOW, 'closed', null],
    ['open without a deadline', 'open', null, 'open', null],
    ['in results', 'results', null, 'results', null],
    ['closed', 'closed', null, 'closed', null],
  ])(
    'restores a visited slide that was %s',
    (_name, phase, deadline, expectedPhase, expectedDeadline) => {
      const current = live({ slideStates: { b: { phase, deadline } } });

      const next = changed(run(current, { cmd: 'next' }));

      expect(next.state).toMatchObject({ phase: expectedPhase, deadline: expectedDeadline });
    },
  );

  it('does not move the deadline of an open slide that is left', () => {
    const current = live({ slideIndex: 1, phase: 'open', deadline: NOW + 5000 });

    const next = changed(run(current, { cmd: 'next' }));

    expect(next.state.slideStates['b']).toEqual({ phase: 'open', deadline: NOW + 5000 });
  });
});

describe('transition: phases', () => {
  const answering = (phase: Phase): LiveState =>
    live({ slideIndex: 1, phase, deadline: phase === 'open' ? NOW + 1 : null });

  it.each<[StateCommand['cmd'], Phase, Phase | 'noop' | 'invalid']>([
    ['closeAnswers', 'open', 'closed'],
    ['closeAnswers', 'closed', 'noop'],
    ['closeAnswers', 'results', 'noop'],
    ['closeAnswers', 'idle', 'invalid'],
    ['revealResults', 'open', 'results'],
    ['revealResults', 'closed', 'results'],
    ['revealResults', 'results', 'noop'],
    ['revealResults', 'idle', 'invalid'],
  ])('%s in phase %s gives %s', (cmd, phase, expected) => {
    const result = run(answering(phase), { cmd } as StateCommand);

    const outcome = result.kind === 'change' ? result.next.state.phase : result.kind;
    expect(outcome).toBe(expected);
  });

  it.each(['closeAnswers', 'revealResults'] as const)('%s clears the deadline', (cmd) => {
    expect(changed(run(answering('open'), { cmd })).state.deadline).toBeNull();
  });

  it.each(['closeAnswers', 'revealResults'] as const)('%s in the lobby is invalid', (cmd) => {
    expect(run(lobby(), { cmd }).kind).toBe('invalid');
  });
});

describe('transition: join lock, banner and blank', () => {
  const cases: [StateCommand, keyof SessionState, boolean][] = [
    [{ cmd: 'setJoinLocked', locked: true }, 'joinLocked', true],
    [{ cmd: 'setBanner', visible: false }, 'bannerVisible', false],
    [{ cmd: 'setBlank', blank: true }, 'blank', true],
  ];

  it.each(cases)('%o changes %s in the lobby and live', (command, key, value) => {
    expect(changed(run(lobby(), command)).state[key]).toBe(value);
    expect(changed(run(live(), command)).state[key]).toBe(value);
  });

  it.each(cases)('%o a second time has no effect', (command) => {
    const once = changed(run(live(), command));

    expect(run(once, command).kind).toBe('noop');
  });

  it('keeps the three flags when the slide changes', () => {
    const current = live({ joinLocked: true, bannerVisible: false, blank: true });

    const next = changed(run(current, { cmd: 'next' }));

    expect(next.state).toMatchObject({ joinLocked: true, bannerVisible: false, blank: true });
  });
});

describe('transition: showStandings', () => {
  const show = (view: 'hidden' | 'leaderboard' | 'podium'): StateCommand => ({
    cmd: 'showStandings',
    view,
  });
  const revealed = (values: Partial<SessionState> = {}): LiveState =>
    live({ slideIndex: 1, phase: 'results', ...values });

  it.each(['leaderboard', 'podium'] as const)('shows %s on the revealed scored slide', (view) => {
    expect(changed(run(revealed(), show(view))).state.standings).toBe(view);
  });

  it('switches from one view to the other, and hides', () => {
    const shown = revealed({ standings: 'leaderboard' });

    expect(changed(run(shown, show('podium'))).state.standings).toBe('podium');
    expect(changed(run(shown, show('hidden'))).state.standings).toBe('hidden');
  });

  it.each(['hidden', 'leaderboard', 'podium'] as const)(
    'has no effect when %s is already set',
    (view) => {
      expect(run(revealed({ standings: view }), show(view)).kind).toBe('noop');
    },
  );

  it.each<[string, LiveState]>([
    ['the lobby', lobby()],
    ['an unscored slide', live({ slideIndex: 0, phase: 'results' })],
    ['an open slide', live({ slideIndex: 1, phase: 'open' })],
    ['a closed slide', live({ slideIndex: 1, phase: 'closed' })],
  ])('refuses the leaderboard in %s', (_name, current) => {
    expect(run(current, show('leaderboard')).kind).toBe('invalid');
  });

  it('refuses hidden in the lobby although it is already set', () => {
    expect(run(lobby(), show('hidden')).kind).toBe('invalid');
  });

  it('refuses the podium while a scored slide follows', () => {
    const later: Slides = { ...slides, isScored: () => true };

    const result = transition(revealed(), show('podium'), later, NOW);

    expect(result.kind).toBe('invalid');
  });

  it.each<StateCommand>([{ cmd: 'next' }, { cmd: 'prev' }, { cmd: 'goTo', index: 2 }])(
    '$cmd to another slide hides the standings, also on the way back',
    (command) => {
      const left = changed(run(revealed({ standings: 'podium' }), command));
      const back = changed(run(left, { cmd: 'goTo', index: 1 }));

      expect([left.state.standings, back.state.standings]).toEqual(['hidden', 'hidden']);
      expect(back.state.phase).toBe('results');
    },
  );

  it('hides the standings on the way to a visited slide', () => {
    const current = revealed({
      standings: 'leaderboard',
      slideStates: { a: { phase: 'idle', deadline: null } },
    });

    expect(changed(run(current, { cmd: 'prev' })).state.standings).toBe('hidden');
  });

  it.each<StateCommand>([
    { cmd: 'setJoinLocked', locked: true },
    { cmd: 'setBanner', visible: false },
    { cmd: 'setBlank', blank: true },
  ])('$cmd keeps the view', (command) => {
    const next = changed(run(revealed({ standings: 'leaderboard' }), command));

    expect(next.state.standings).toBe('leaderboard');
  });
});

describe('expireDeadline', () => {
  it('closes an open slide at its deadline', () => {
    const next = changed(expireDeadline(live({ phase: 'open', deadline: NOW }), NOW));

    expect(next.state).toMatchObject({ phase: 'closed', deadline: null });
  });

  it.each<[string, LiveState]>([
    ['before the deadline', live({ phase: 'open', deadline: NOW + 1 })],
    ['an open slide without a deadline', live({ phase: 'open', deadline: null })],
    ['a slide already closed', live({ phase: 'closed', deadline: NOW - 1 })],
    ['a slide in results', live({ phase: 'results', deadline: NOW - 1 })],
    ['the lobby', { status: 'lobby', state: state({ phase: 'open', deadline: NOW }) }],
  ])('leaves %s alone', (_name, current) => {
    expect(expireDeadline(current, NOW).kind).toBe('noop');
  });
});
