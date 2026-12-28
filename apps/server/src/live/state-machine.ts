import type { ControlCommand, SessionState } from '@synapse/shared';
import { allowedStandings } from './standings.js';

/** The part of a session that commands change. */
export interface LiveState {
  status: 'lobby' | 'live';
  state: SessionState;
}

/** What entering a slide for the first time needs to know about it. */
export interface SlideInfo {
  id: string;
  acceptsResponses: boolean;
  timeLimitMs: number | null;
}

export interface Slides {
  count: number;
  idAt(index: number): string;
  /** May throw for a slide whose type cannot be read. */
  at(index: number): SlideInfo;
  /** False for a slide whose type cannot be read. */
  isScored(index: number): boolean;
}

export type Transition =
  { kind: 'invalid' } | { kind: 'noop' } | { kind: 'change'; next: LiveState };

/** The commands that change `state`; `end` and the participant commands do not. */
export type StateCommand = Exclude<
  ControlCommand,
  { cmd: 'end' | 'removeParticipant' | 'restoreParticipant' }
>;

const INVALID: Transition = { kind: 'invalid' };
const NOOP: Transition = { kind: 'noop' };

const change = ({ status }: LiveState, state: SessionState): Transition => ({
  kind: 'change',
  next: { status, state },
});

const isExpired = (deadline: number | null, now: number): boolean =>
  deadline !== null && deadline <= now;

function enter(
  state: SessionState,
  slides: Slides,
  index: number,
  now: number,
): Pick<SessionState, 'slideIndex' | 'phase' | 'deadline' | 'slideStates' | 'standings'> {
  const slideStates = { ...state.slideStates };
  if (state.slideIndex >= 0) {
    slideStates[slides.idAt(state.slideIndex)] = { phase: state.phase, deadline: state.deadline };
  }
  const id = slides.idAt(index);
  const visited = slideStates[id];
  delete slideStates[id];
  if (visited) {
    // The deadline kept running while the host was away.
    const closed = visited.phase === 'open' && isExpired(visited.deadline, now);
    return {
      slideIndex: index,
      phase: closed ? 'closed' : visited.phase,
      deadline: closed ? null : visited.deadline,
      slideStates,
      standings: 'hidden',
    };
  }
  const { acceptsResponses, timeLimitMs } = slides.at(index);
  return {
    slideIndex: index,
    standings: 'hidden',
    phase: acceptsResponses ? 'open' : 'idle',
    deadline: acceptsResponses && timeLimitMs !== null ? now + timeLimitMs : null,
    slideStates,
  };
}

/** The slide a navigation command asks for, or `undefined` when there is no such slide. */
function targetOf(
  command: Extract<StateCommand, { cmd: 'next' | 'prev' | 'goTo' }>,
  current: number,
  count: number,
): number | undefined {
  if (command.cmd === 'next') return Math.min(current + 1, count - 1);
  if (command.cmd === 'prev') return Math.max(current - 1, 0);
  return command.index < count ? command.index : undefined;
}

function toggle(
  current: LiveState,
  key: 'joinLocked' | 'bannerVisible' | 'blank',
  value: boolean,
): Transition {
  if (current.state[key] === value) return NOOP;
  return change(current, { ...current.state, [key]: value });
}

/** The session after one command; `seq` is the caller's to raise. */
export function transition(
  current: LiveState,
  command: StateCommand,
  slides: Slides,
  now: number,
): Transition {
  const { status, state } = current;
  switch (command.cmd) {
    case 'start':
      if (status === 'live') return NOOP;
      return {
        kind: 'change',
        next: { status: 'live', state: { ...state, ...enter(state, slides, 0, now) } },
      };
    case 'next':
    case 'prev':
    case 'goTo': {
      if (status === 'lobby') return INVALID;
      const target = targetOf(command, state.slideIndex, slides.count);
      if (target === undefined) return INVALID;
      if (target === state.slideIndex) return NOOP;
      return change(current, { ...state, ...enter(state, slides, target, now) });
    }
    case 'closeAnswers':
      if (status === 'lobby' || state.phase === 'idle') return INVALID;
      if (state.phase !== 'open') return NOOP;
      return change(current, { ...state, phase: 'closed', deadline: null });
    case 'revealResults':
      if (status === 'lobby' || state.phase === 'idle') return INVALID;
      if (state.phase === 'results') return NOOP;
      return change(current, { ...state, phase: 'results', deadline: null });
    case 'setJoinLocked':
      return toggle(current, 'joinLocked', command.locked);
    case 'setBanner':
      return toggle(current, 'bannerVisible', command.visible);
    case 'setBlank':
      return toggle(current, 'blank', command.blank);
    case 'showStandings': {
      // Before the no-op rule: `hidden` is already set in the lobby, and is still refused there.
      if (status === 'lobby') return INVALID;
      const { view } = command;
      if (view === state.standings) return NOOP;
      if (view !== 'hidden' && !allowedStandings(current, slides).includes(view)) return INVALID;
      return change(current, { ...state, standings: view });
    }
  }
}

/** An open slide whose deadline has passed closes; anything else stays. */
export function expireDeadline(current: LiveState, now: number): Transition {
  const { status, state } = current;
  if (status !== 'live' || state.phase !== 'open' || !isExpired(state.deadline, now)) return NOOP;
  return change(current, { ...state, phase: 'closed', deadline: null });
}
