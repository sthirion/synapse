import '../zod-config';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  countsEvent,
  createSlideRegistry,
  displayParticipantsEvent,
  displayStateView,
  endedEvent,
  feedbackEvent,
  hostParticipantsEvent,
  hostStateView,
  liveAck,
  liveConnectErrorCode,
  participantStandingsEvent,
  participantStateView,
  removedEvent,
  resultsEvent,
  slideTypeDefinitions,
  staffStandingsEvent,
  type ControlCommand,
  type CountsEvent,
  type DisplayParticipantsEvent,
  type DisplayStateView,
  type EndedReason,
  type HostParticipantsEvent,
  type HostStateView,
  type LiveErrorCode,
  type LiveRole,
  type ParticipantStandingsEvent,
  type ParticipantStateView,
  type StaffStandingsEvent,
} from '@synapse/shared';
import { io, type Socket } from 'socket.io-client';

const LIVE_NAMESPACE = '/live';
export const ACK_TIMEOUT_MS = 5000;
export const HIDDEN_REFRESH_MS = 30_000;
export const RETRY_MAX_MS = 5000;
const RETRY_BASE_MS = 500;

const slideDefinitions = createSlideRegistry(slideTypeDefinitions);

/** The first stored answer to a slide of this type stays; a later attempt cannot change it. */
function keepsFirstAnswer(type: string): boolean {
  const live = slideDefinitions.get(type)?.live;
  return live?.acceptsResponses === true && !live.allowAnswerChange;
}

/** A later answer to a slide of this type replaces the stored one. */
function replacesAnswer(type: string): boolean {
  const live = slideDefinitions.get(type)?.live;
  return live?.acceptsResponses === true && live.allowAnswerChange;
}

type BySlide<T> = Readonly<Record<string, T>>;

function without<T>(entries: BySlide<T>, slideId: string): BySlide<T> {
  return Object.fromEntries(Object.entries(entries).filter(([id]) => id !== slideId));
}

export interface LiveViewByRole {
  readonly host: HostStateView;
  readonly display: DisplayStateView;
  readonly participant: ParticipantStateView;
}

const VIEW_SCHEMAS = {
  host: hostStateView,
  display: displayStateView,
  participant: participantStateView,
} as const;

export interface LiveStandingsByRole {
  readonly host: StaffStandingsEvent;
  readonly display: StaffStandingsEvent;
  readonly participant: ParticipantStandingsEvent;
}

const STANDINGS_SCHEMAS = {
  host: staffStandingsEvent,
  display: staffStandingsEvent,
  participant: participantStandingsEvent,
} as const;

export type LiveFailure = LiveErrorCode | 'not_connected' | 'timeout' | 'invalid_ack';
export type LiveOutcome =
  { readonly ok: true } | { readonly ok: false; readonly error: LiveFailure };
/** Why the session screen is over; the hook no longer connects once it is set. */
export type LiveEnding = 'unauthorized' | 'removed' | 'ended';

export interface AnswerError {
  readonly error: LiveFailure;
  /** Changes with every answer, so a repeated failure is announced again. */
  readonly key: number;
  /** The answer that failed, as sent. */
  readonly sent: string;
}

interface LiveData<R extends LiveRole> {
  readonly state: LiveViewByRole[R] | null;
  /** `performance.now()` when `state` arrived. */
  readonly receivedAt: number;
  /** A drop or failed attempt since the last `state`. */
  readonly reconnecting: boolean;
  /** The last `state` could not be read. */
  readonly outOfDate: boolean;
  readonly ending: LiveEnding | null;
  /** Why the session ended, when the server said so. */
  readonly endedReason: EndedReason | null;
  readonly participants: HostParticipantsEvent | DisplayParticipantsEvent | null;
  readonly counts: CountsEvent | null;
  /**
   * The last readable `standings`. The event carries no slide id, so it belongs to the slide of the
   * last `state`: for hosts and displays also to its view, for a participant to its results.
   */
  readonly standings: LiveStandingsByRole[R] | null;
  readonly results: Readonly<Record<string, unknown>>;
  readonly feedback: Readonly<Record<string, unknown>>;
  /** An acknowledged answer, shown until the next `state`. */
  readonly accepted: { readonly slideId: string; readonly payload: unknown } | null;
  readonly answerError: AnswerError | null;
  /** The answer on its way, per slide: an earlier slide never blocks the current one. */
  readonly pending: BySlide<{ readonly payload: unknown }>;
  /** Slides the server holds an answer to that is not known here. */
  readonly refused: BySlide<true>;
}

const INITIAL: LiveData<LiveRole> = {
  state: null,
  receivedAt: 0,
  reconnecting: false,
  outOfDate: false,
  ending: null,
  endedReason: null,
  participants: null,
  counts: null,
  standings: null,
  results: {},
  feedback: {},
  accepted: null,
  answerError: null,
  pending: {},
  refused: {},
};

/** Grows to at most 5 seconds; the upper half is random so phones do not return all at once. */
export function retryDelay(attempt: number, random: number = Math.random()): number {
  const ceiling = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
  return ceiling / 2 + (random * ceiling) / 2;
}

function slideIdOf(state: LiveViewByRole[LiveRole] | null): string | null {
  return state?.status === 'live' ? state.slide.id : null;
}

function emitWithLimit(socket: Socket, event: string, message: unknown): Promise<LiveOutcome> {
  return new Promise((resolve) => {
    socket.timeout(ACK_TIMEOUT_MS).emit(event, message, (failure: Error | null, ack: unknown) => {
      if (failure) return resolve({ ok: false, error: 'timeout' });
      const parsed = liveAck.safeParse(ack);
      resolve(parsed.success ? parsed.data : { ok: false, error: 'invalid_ack' });
    });
  });
}

const NOT_CONNECTED: LiveOutcome = { ok: false, error: 'not_connected' };

/**
 * One live connection that recovers by itself. The server accepts one handshake per connection, so
 * every attempt opens a new one; the library's own reconnection is off.
 */
export function useLiveSession<R extends LiveRole>(role: R, sessionId: string) {
  const [data, setData] = useState<LiveData<R>>(INITIAL as LiveData<R>);
  const socketRef = useRef<Socket | null>(null);
  const stateRef = useRef<LiveViewByRole[R] | null>(null);
  const answers = useRef(0);
  /** The latest answer of each slide. */
  const latestAnswers = useRef(new Map<string, number>());
  /** Slides whose answer a `state` has shown, and which cannot change. */
  const storedSlides = useRef(new Set<string>());
  /** Payloads per slide that were sent and got no readable reply: any may have been stored. */
  const unreplied = useRef(new Map<string, Set<string>>());
  /** The answer on its way, per slide. */
  const onTheWay = useRef(new Map<string, { readonly key: number; readonly sent: string }>());
  /** Attempts whose answer a `state` has shown to be stored, although it can change. */
  const settled = useRef(new Set<number>());

  useEffect(() => {
    let socket: Socket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let finished = false;
    /** The last `state` could be read, so that a `standings` can be linked to it. */
    let readable = false;
    let hiddenSince = document.visibilityState === 'hidden' ? Date.now() : null;
    stateRef.current = null;
    latestAnswers.current.clear();
    storedSlides.current.clear();
    unreplied.current.clear();
    onTheWay.current.clear();
    settled.current.clear();
    setData(INITIAL as LiveData<R>);

    const update = (change: (current: LiveData<R>) => Partial<LiveData<R>>) =>
      setData((current) => ({ ...current, ...change(current) }));

    function dispose() {
      clearTimeout(timer);
      const old = socket;
      socket = null;
      socketRef.current = null;
      old?.off();
      old?.disconnect();
    }

    function finish(ending: LiveEnding, endedReason: EndedReason | null = null) {
      finished = true;
      dispose();
      update(() => ({ ending, endedReason }));
    }

    function drop() {
      dispose();
      update(() => ({ reconnecting: true }));
      timer = setTimeout(open, retryDelay(attempt));
      attempt += 1;
    }

    function onState(payload: unknown) {
      attempt = 0;
      const parsed = VIEW_SCHEMAS[role].safeParse(payload);
      readable = parsed.success;
      if (!parsed.success) {
        update(() => ({ reconnecting: false, outOfDate: true }));
        return;
      }
      const next = parsed.data as LiveViewByRole[R];
      const previous = stateRef.current;
      if (previous && next.seq < previous.seq) {
        update(() => ({ reconnecting: false }));
        return;
      }
      stateRef.current = next;
      const receivedAt = performance.now();
      const sameSlide = slideIdOf(previous) === slideIdOf(next);
      const slideId = slideIdOf(next) ?? '';
      const response = 'me' in next ? next.me.response : null;
      const stored =
        next.status === 'live' && response !== null && keepsFirstAnswer(next.slide.type);
      if (stored) storedSlides.current.add(slideId);
      const held =
        next.status === 'live' && response !== null && replacesAnswer(next.slide.type)
          ? JSON.stringify(response)
          : null;
      const attempted = onTheWay.current.get(slideId);
      if (attempted && attempted.sent === held) settled.current.add(attempted.key);
      const keepsStandings =
        sameSlide &&
        (role === 'participant'
          ? next.phase === 'results'
          : previous?.standings === next.standings);
      update((current) => {
        const sent = current.pending[slideId];
        const arrived =
          sent !== undefined && JSON.stringify(response) === JSON.stringify(sent.payload);
        let answerError = sameSlide ? current.answerError : null;
        // What is stored is shown, so an alert about sending it would contradict it.
        if (stored || answerError?.sent === held) answerError = null;
        return {
          state: next,
          receivedAt,
          reconnecting: false,
          outOfDate: false,
          accepted: null,
          answerError,
          pending: stored || arrived ? without(current.pending, slideId) : current.pending,
          // The answer the server refused for is known now.
          refused: stored ? without(current.refused, slideId) : current.refused,
          // The server sends the counts of a new slide after its `state`.
          counts: sameSlide ? current.counts : null,
          standings: keepsStandings ? current.standings : null,
        };
      });
    }

    function onStandings(payload: unknown) {
      const parsed = STANDINGS_SCHEMAS[role].safeParse(payload);
      const current = stateRef.current;
      if (!parsed.success || !readable || !current) return;
      const event = parsed.data as LiveStandingsByRole[R];
      const belongs =
        'view' in event ? current.standings === event.view : current.phase === 'results';
      if (belongs) update(() => ({ standings: event }));
    }

    function open() {
      dispose();
      const next = io(LIVE_NAMESPACE, {
        auth: { sessionId, role },
        forceNew: true,
        reconnection: false,
      });
      socket = next;
      socketRef.current = next;
      next.on('disconnect', drop);
      next.on('connect_error', (error: Error) => {
        const code = liveConnectErrorCode.safeParse(error.message);
        if (!code.success || code.data === 'unavailable') return drop();
        if (code.data === 'unauthorized') return finish('unauthorized');
        finish(code.data === 'session_ended' ? 'ended' : 'removed');
      });
      next.on('state', onState);
      next.on('standings', onStandings);
      next.on('ended', (payload: unknown) => {
        const parsed = endedEvent.safeParse(payload);
        if (parsed.success) finish('ended', parsed.data.reason);
      });
      next.on('results', (payload: unknown) => {
        const parsed = resultsEvent.safeParse(payload);
        if (!parsed.success) return;
        const { slideId, results } = parsed.data;
        update((current) => ({ results: { ...current.results, [slideId]: results } }));
      });
      if (role === 'participant') {
        next.on('feedback', (payload: unknown) => {
          const parsed = feedbackEvent.safeParse(payload);
          if (!parsed.success) return;
          const { slideId, feedback } = parsed.data;
          update((current) => ({ feedback: { ...current.feedback, [slideId]: feedback } }));
        });
        next.on('removed', (payload: unknown) => {
          if (removedEvent.safeParse(payload).success) finish('removed');
        });
        return;
      }
      const participantsSchema = role === 'host' ? hostParticipantsEvent : displayParticipantsEvent;
      next.on('participants', (payload: unknown) => {
        const parsed = participantsSchema.safeParse(payload);
        if (parsed.success) update(() => ({ participants: parsed.data }));
      });
      if (role === 'host') {
        next.on('counts', (payload: unknown) => {
          const parsed = countsEvent.safeParse(payload);
          if (parsed.success) update(() => ({ counts: parsed.data }));
        });
      }
    }

    function retryNow() {
      if (finished || socket?.connected) return;
      open();
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        hiddenSince ??= Date.now();
        return;
      }
      const long = hiddenSince !== null && Date.now() - hiddenSince >= HIDDEN_REFRESH_MS;
      hiddenSince = null;
      if (!long) return retryNow();
      if (finished) return;
      // A connection that slept this long may look alive and be dead.
      attempt = 0;
      if (socket?.connected) update(() => ({ reconnecting: true }));
      open();
    }

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', retryNow);
    open();
    return () => {
      finished = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', retryNow);
      dispose();
    };
  }, [role, sessionId]);

  const answer = useCallback(
    async (payload: unknown, slideId: string, key: number): Promise<LiveOutcome> => {
      const message = { slideId, payload };
      const sent = JSON.stringify(payload);
      const attempt = async (socket: Socket) => {
        const outcome = await emitWithLimit(socket, 'respond', message);
        if (!outcome.ok && (outcome.error === 'timeout' || outcome.error === 'invalid_ack')) {
          const payloads = unreplied.current.get(slideId) ?? new Set<string>();
          unreplied.current.set(slideId, payloads.add(sent));
        }
        return outcome;
      };
      const first = socketRef.current;
      if (!first?.connected) return NOT_CONNECTED;
      const outcome = await attempt(first);
      if (outcome.ok || outcome.error !== 'timeout') return outcome;
      // Repeating an answer after a newer one was chosen would store the old one over it.
      if (key !== latestAnswers.current.get(slideId)) return outcome;
      const second = socketRef.current;
      if (!second?.connected) return NOT_CONNECTED;
      const again = await attempt(second);
      if (again.ok || again.error !== 'already_answered') return again;
      // The first attempt was stored and only its ack was lost, unless another answer may be.
      const other = [...(unreplied.current.get(slideId) ?? [])].some((one) => one !== sent);
      return other ? again : { ok: true };
    },
    [],
  );

  /** Sends my answer to the current slide; used by `Audience` views. */
  const respond = useCallback(
    async (payload: unknown): Promise<LiveOutcome> => {
      const key = ++answers.current;
      const current = stateRef.current;
      const answeredSlideId = slideIdOf(current);
      const slideKey = answeredSlideId ?? '';
      const openSlideId = current?.phase === 'open' ? answeredSlideId : null;
      const sent = JSON.stringify(payload);
      latestAnswers.current.set(slideKey, key);
      onTheWay.current.set(slideKey, { key, sent });
      setData((previous) => ({
        ...previous,
        answerError: null,
        pending: { ...previous.pending, [slideKey]: { payload } },
      }));
      let outcome: LiveOutcome;
      if (!socketRef.current?.connected) outcome = NOT_CONNECTED;
      else if (openSlideId === null) outcome = { ok: false, error: 'answers_closed' };
      else outcome = await answer(payload, openSlideId, key);
      const shownAsStored = settled.current.delete(key);
      if (key !== latestAnswers.current.get(slideKey)) return outcome;
      onTheWay.current.delete(slideKey);
      // The host may have moved on while the answer was on its way.
      const stillCurrent = slideIdOf(stateRef.current) === answeredSlideId;
      const unknown = !storedSlides.current.has(slideKey);
      const alert = stillCurrent && unknown;
      setData((previous) => ({
        ...previous,
        pending: without(previous.pending, slideKey),
        accepted:
          // A stored answer that a `state` showed wins over what a repeat reports as accepted.
          alert && outcome.ok && openSlideId !== null
            ? { slideId: openSlideId, payload }
            : previous.accepted,
        // An alert about an answer that a `state` shows as stored would contradict it.
        answerError:
          alert && !outcome.ok && !shownAsStored
            ? { error: outcome.error, key, sent }
            : previous.answerError,
        refused:
          unknown && !outcome.ok && outcome.error === 'already_answered'
            ? { ...previous.refused, [slideKey]: true }
            : previous.refused,
      }));
      return outcome;
    },
    [answer],
  );

  /** Never repeated: a second `next` would skip a slide. */
  const emitControl = useCallback((command: ControlCommand): Promise<LiveOutcome> => {
    const socket = socketRef.current;
    if (!socket?.connected) return Promise.resolve(NOT_CONNECTED);
    return emitWithLimit(socket, 'control', command);
  }, []);

  const { state: received, accepted } = data;
  const state = useMemo(() => {
    if (!received || !accepted || !('me' in received)) return received;
    if (slideIdOf(received) !== accepted.slideId) return received;
    return { ...received, me: { ...received.me, response: accepted.payload } };
  }, [received, accepted]);

  const currentSlideId = slideIdOf(received) ?? '';
  const sent = data.pending[currentSlideId];

  return {
    ...data,
    state,
    /** An answer to the current slide is on its way. */
    sending: sent !== undefined,
    sentAnswer: sent?.payload ?? null,
    answerRefused: data.refused[currentSlideId] === true,
    respond,
    emitControl,
  };
}
