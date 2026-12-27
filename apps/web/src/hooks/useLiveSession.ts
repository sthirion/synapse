import '../zod-config';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  countsEvent,
  displayParticipantsEvent,
  displayStateView,
  endedEvent,
  feedbackEvent,
  hostParticipantsEvent,
  hostStateView,
  liveAck,
  liveConnectErrorCode,
  participantStateView,
  removedEvent,
  resultsEvent,
  type ControlCommand,
  type CountsEvent,
  type DisplayParticipantsEvent,
  type DisplayStateView,
  type EndedReason,
  type HostParticipantsEvent,
  type HostStateView,
  type LiveErrorCode,
  type LiveRole,
  type ParticipantStateView,
} from '@synapse/shared';
import { io, type Socket } from 'socket.io-client';

const LIVE_NAMESPACE = '/live';
export const ACK_TIMEOUT_MS = 5000;
export const HIDDEN_REFRESH_MS = 30_000;
export const RETRY_MAX_MS = 5000;
const RETRY_BASE_MS = 500;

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

export type LiveFailure = LiveErrorCode | 'not_connected' | 'timeout' | 'invalid_ack';
export type LiveOutcome =
  { readonly ok: true } | { readonly ok: false; readonly error: LiveFailure };
/** Why the session screen is over; the hook no longer connects once it is set. */
export type LiveEnding = 'unauthorized' | 'removed' | 'ended';

export interface AnswerError {
  readonly error: LiveFailure;
  /** Changes with every answer, so a repeated failure is announced again. */
  readonly key: number;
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
  readonly results: Readonly<Record<string, unknown>>;
  readonly feedback: Readonly<Record<string, unknown>>;
  /** An acknowledged answer, shown until the next `state`. */
  readonly accepted: { readonly slideId: string; readonly payload: unknown } | null;
  readonly answerError: AnswerError | null;
  readonly sending: boolean;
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
  results: {},
  feedback: {},
  accepted: null,
  answerError: null,
  sending: false,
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

  useEffect(() => {
    let socket: Socket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let finished = false;
    let hiddenSince = document.visibilityState === 'hidden' ? Date.now() : null;
    stateRef.current = null;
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
      update((current) => ({
        state: next,
        receivedAt,
        reconnecting: false,
        outOfDate: false,
        accepted: null,
        answerError: sameSlide ? current.answerError : null,
        // The server sends the counts of a new slide after its `state`.
        counts: sameSlide ? current.counts : null,
      }));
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
      const first = socketRef.current;
      if (!first?.connected) return NOT_CONNECTED;
      const message = { slideId, payload };
      const outcome = await emitWithLimit(first, 'respond', message);
      if (outcome.ok || outcome.error !== 'timeout') return outcome;
      // Repeating an answer after a newer one was chosen would store the old one over it.
      if (key !== answers.current) return outcome;
      const second = socketRef.current;
      if (!second?.connected) return NOT_CONNECTED;
      const again = await emitWithLimit(second, 'respond', message);
      // The first attempt was stored and only its ack was lost.
      return !again.ok && again.error === 'already_answered' ? { ok: true } : again;
    },
    [],
  );

  /** Sends my answer to the current slide; used by `Audience` views. */
  const respond = useCallback(
    async (payload: unknown): Promise<LiveOutcome> => {
      const key = ++answers.current;
      const current = stateRef.current;
      const answeredSlideId = slideIdOf(current);
      const openSlideId = current?.phase === 'open' ? answeredSlideId : null;
      setData((previous) => ({ ...previous, answerError: null, sending: true }));
      let outcome: LiveOutcome;
      if (!socketRef.current?.connected) outcome = NOT_CONNECTED;
      else if (openSlideId === null) outcome = { ok: false, error: 'answers_closed' };
      else outcome = await answer(payload, openSlideId, key);
      const latest = key === answers.current;
      // The host may have moved on while the answer was on its way.
      const stillCurrent = slideIdOf(stateRef.current) === answeredSlideId;
      setData((previous) => ({
        ...previous,
        sending: latest ? false : previous.sending,
        accepted:
          latest && outcome.ok && openSlideId !== null
            ? { slideId: openSlideId, payload }
            : previous.accepted,
        answerError:
          latest && stillCurrent && !outcome.ok
            ? { error: outcome.error, key }
            : previous.answerError,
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

  return { ...data, state, respond, emitControl };
}
