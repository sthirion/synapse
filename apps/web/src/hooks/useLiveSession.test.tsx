import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIo, latestSocket, openSockets, sockets } from '../test/fakeSocket';
import {
  PARTICIPANT_ID,
  SESSION_ID,
  SLIDE_ONE,
  SLIDE_TWO,
  lobbyState,
  slideState,
} from '../test/liveFixtures';
import { RETRY_MAX_MS, retryDelay, useLiveSession, type LiveOutcome } from './useLiveSession';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

beforeEach(() => {
  sockets.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

const participant = () => renderHook(() => useLiveSession('participant', SESSION_ID));

const open = () => slideState({ phase: 'open' });

async function wait(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

describe('useLiveSession connection', () => {
  it('opens one socket to /live with the session and role, without library reconnection', () => {
    participant();

    expect(sockets).toHaveLength(1);
    expect(latestSocket().url).toBe('/live');
    expect(latestSocket().options).toEqual({
      auth: { sessionId: SESSION_ID, role: 'participant' },
      forceNew: true,
      reconnection: false,
    });
  });

  it('closes the socket and removes every listener on unmount', async () => {
    const { unmount } = participant();
    const socket = latestSocket();
    socket.accept(lobbyState());

    unmount();
    setVisibility('visible');
    act(() => void window.dispatchEvent(new Event('online')));
    await wait(60_000);

    expect(socket.closed).toBe(true);
    expect(socket.listenerCount).toBe(0);
    expect(sockets).toHaveLength(1);
  });

  it('keeps exactly one socket open under StrictMode', () => {
    renderHook(() => useLiveSession('participant', SESSION_ID), { wrapper: StrictMode });

    expect(openSockets()).toHaveLength(1);
  });
});

describe('useLiveSession state', () => {
  it.each([
    [12, 13],
    [13, 13],
    [14, 14],
  ])('after seq 13, a state with seq %i leaves seq %i', (seq, applied) => {
    const { result } = participant();
    latestSocket().accept(slideState({ seq: 13 }));

    latestSocket().send('state', slideState({ seq, config: { title: 'Next' } }));

    expect(result.current.state?.seq).toBe(applied);
    expect(result.current.state?.slide?.config).toEqual({
      title: seq < 13 ? 'Welcome' : 'Next',
    });
  });

  it('keeps the last state and is out of date after an invalid one, until a valid one', () => {
    const { result } = participant();
    latestSocket().accept(slideState({ seq: 2 }));

    latestSocket().send('state', { seq: 3 });

    expect(result.current.outOfDate).toBe(true);
    expect(result.current.state?.seq).toBe(2);
    latestSocket().send('state', slideState({ seq: 4 }));
    expect(result.current.outOfDate).toBe(false);
  });

  it('parses a state with the view of its role', () => {
    const { result } = renderHook(() => useLiveSession('display', SESSION_ID));

    latestSocket().accept(lobbyState());

    expect(result.current.state).toBeNull();
    expect(result.current.outOfDate).toBe(true);
  });

  const withoutMe = Object.entries(lobbyState()).filter(([key]) => key !== 'me');
  const displayLobby = { ...Object.fromEntries(withoutMe), joinCode: '482913' };

  it.each([
    ['host', { ...displayLobby, nextSlide: null, allowedStandings: [] }],
    ['display', displayLobby],
  ] as const)('exposes a valid %s view', (role, view) => {
    const { result } = renderHook(() => useLiveSession(role, SESSION_ID));

    latestSocket().accept(view);

    expect(result.current.state).toEqual(view);
    expect(result.current.outOfDate).toBe(false);
  });

  it('keeps results and feedback per slide and ignores invalid ones', () => {
    const { result } = participant();
    const socket = latestSocket();
    socket.accept(lobbyState());

    socket.send('results', { slideId: SLIDE_ONE, results: 1 });
    socket.send('results', { slideId: SLIDE_TWO, results: 2 });
    socket.send('results', { slideId: 'nope', results: 3 });
    socket.send('feedback', { slideId: SLIDE_ONE, feedback: 'good' });
    socket.send('feedback', { feedback: 'bad' });

    expect(result.current.results).toEqual({ [SLIDE_ONE]: 1, [SLIDE_TWO]: 2 });
    expect(result.current.feedback).toEqual({ [SLIDE_ONE]: 'good' });
  });

  it('exposes participants and counts to a host and ignores removed', () => {
    const { result } = renderHook(() => useLiveSession('host', SESSION_ID));
    const socket = latestSocket();
    const participants = {
      count: 1,
      list: [{ id: PARTICIPANT_ID, nickname: 'Ada', status: 'active' }],
    };

    socket.send('participants', participants);
    socket.send('participants', { count: 2 });
    socket.send('counts', { participants: 1, responses: 0 });
    socket.send('counts', {});
    socket.send('removed', {});

    expect(result.current.participants).toEqual(participants);
    expect(result.current.counts).toEqual({ participants: 1, responses: 0 });
    expect(result.current.ending).toBeNull();
  });

  it('keeps the reason of the ended event', () => {
    const { result } = renderHook(() => useLiveSession('host', SESSION_ID));

    latestSocket().send('ended', { reason: 'host_absent' });

    expect(result.current.endedReason).toBe('host_absent');
  });

  it('has no reason when the handshake says that the session has ended', () => {
    const { result } = renderHook(() => useLiveSession('host', SESSION_ID));

    latestSocket().refuse('session_ended');

    expect([result.current.ending, result.current.endedReason]).toEqual(['ended', null]);
  });

  it('exposes the display participant list to a display', () => {
    const { result } = renderHook(() => useLiveSession('display', SESSION_ID));

    latestSocket().send('participants', { count: 1, list: [{ nickname: 'Ada' }] });

    expect(result.current.participants).toEqual({ count: 1, list: [{ nickname: 'Ada' }] });
  });

  it.each([
    ['ended', { reason: 'host' }, 'ended'],
    ['ended', { reason: 'host_absent' }, 'ended'],
    ['ended', { reason: 'max_duration' }, 'ended'],
    ['removed', {}, 'removed'],
  ])('stops for good on %s %j', async (event, payload, ending) => {
    const { result } = participant();
    const socket = latestSocket();
    socket.accept(lobbyState());

    socket.send(event, payload);
    socket.drop('io server disconnect');
    setVisibility('visible');
    act(() => void window.dispatchEvent(new Event('online')));
    await wait(60_000);

    expect(result.current.ending).toBe(ending);
    expect(result.current.reconnecting).toBe(false);
    expect(sockets).toHaveLength(1);
  });

  it('ignores ended and removed payloads that fail their schema', () => {
    const { result } = participant();

    latestSocket().send('ended', { reason: 'other' });
    latestSocket().send('removed', { why: 'x' });

    expect(result.current.ending).toBeNull();
  });
});

describe('useLiveSession reconnect', () => {
  it('grows the randomized wait to at most 5 seconds', () => {
    expect(retryDelay(0, 0)).toBe(250);
    expect(retryDelay(0, 1)).toBe(500);
    expect(retryDelay(1, 1)).toBe(1000);
    expect(retryDelay(30, 1)).toBe(RETRY_MAX_MS);
    expect(retryDelay(30, 0)).toBe(RETRY_MAX_MS / 2);
  });

  it.each(['transport close', 'io server disconnect', 'ping timeout'])(
    'opens a new connection after "%s" and keeps the screen',
    async (reason) => {
      const { result } = participant();
      latestSocket().accept(slideState());

      latestSocket().drop(reason);

      expect(result.current.reconnecting).toBe(true);
      expect(result.current.state).not.toBeNull();
      await wait(RETRY_MAX_MS);
      expect(sockets).toHaveLength(2);
      latestSocket().accept(slideState({ response: 'mine' }));
      expect(result.current.reconnecting).toBe(false);
      expect(result.current.state?.me.response).toBe('mine');
    },
  );

  it.each(['unavailable', 'websocket error'])(
    'treats connect_error "%s" as a drop and keeps trying on new connections',
    async (message) => {
      const { result } = participant();

      for (let attempt = 0; attempt < 8; attempt += 1) {
        latestSocket().refuse(message);
        await wait(RETRY_MAX_MS);
      }

      expect(sockets).toHaveLength(9);
      expect(openSockets()).toHaveLength(1);
      expect(result.current.reconnecting).toBe(true);
      expect(result.current.ending).toBeNull();
    },
  );

  it('waits longer after every failed attempt', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    participant();
    latestSocket().refuse('unavailable');
    await wait(500);
    latestSocket().refuse('unavailable');

    await wait(999);

    expect(sockets).toHaveLength(2);
    await wait(1);
    expect(sockets).toHaveLength(3);
    vi.restoreAllMocks();
  });

  it('starts the wait again at 500 ms after a state', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    participant();
    latestSocket().refuse('unavailable');
    await wait(500);
    latestSocket().refuse('unavailable');
    await wait(1000);
    latestSocket().accept(lobbyState());

    latestSocket().drop();
    await wait(500);

    expect(sockets).toHaveLength(4);
    vi.restoreAllMocks();
  });

  it('clears reconnecting on a lower seq after a reconnect and keeps the state', async () => {
    const { result } = participant();
    latestSocket().accept(slideState({ seq: 13 }));
    latestSocket().drop();
    await wait(RETRY_MAX_MS);

    latestSocket().accept(slideState({ seq: 12 }));

    expect(result.current.reconnecting).toBe(false);
    expect(result.current.state?.seq).toBe(13);
  });

  it.each([
    ['unauthorized', 'unauthorized'],
    ['session_ended', 'ended'],
    ['participant_removed', 'removed'],
  ])('stops trying on connect_error %s', async (code, ending) => {
    const { result } = participant();

    latestSocket().refuse(code);
    await wait(60_000);

    expect(result.current.ending).toBe(ending);
    expect(sockets).toHaveLength(1);
  });

  it.each(['visible', 'online'])('tries at once when %s while disconnected', (trigger) => {
    participant();
    latestSocket().accept(lobbyState());
    latestSocket().drop();

    if (trigger === 'online') act(() => void window.dispatchEvent(new Event('online')));
    else setVisibility('visible');

    expect(sockets).toHaveLength(2);
    expect(openSockets()).toHaveLength(1);
  });

  it.each(['visible', 'online'])('keeps a connected socket when %s', (trigger) => {
    participant();
    latestSocket().accept(lobbyState());

    if (trigger === 'online') act(() => void window.dispatchEvent(new Event('online')));
    else setVisibility('visible');

    expect(sockets).toHaveLength(1);
  });

  it.each([
    [29_999, 1],
    [30_000, 2],
  ])('after %i ms hidden there are %i connections', async (hidden, count) => {
    const { result } = participant();
    latestSocket().accept(lobbyState());

    setVisibility('hidden');
    await wait(hidden);
    setVisibility('visible');

    expect(sockets).toHaveLength(count);
    expect(openSockets()).toHaveLength(1);
    expect(result.current.reconnecting).toBe(count === 2);
  });

  it('does not reopen after a long pause once the session is over', async () => {
    participant();
    latestSocket().refuse('session_ended');

    setVisibility('hidden');
    await wait(31_000);
    setVisibility('visible');

    expect(sockets).toHaveLength(1);
  });
});

describe('useLiveSession answers', () => {
  function answering(state = open()) {
    const view = participant();
    latestSocket().accept(state);
    let outcome: Promise<LiveOutcome> | undefined;
    const respond = (payload: unknown) => {
      act(() => void (outcome = view.result.current.respond(payload)));
    };
    return { ...view, respond, outcome: () => outcome };
  }

  it('emits respond for the current slide and exposes the accepted answer', async () => {
    const { result, respond } = answering();

    respond('A');

    const [sent] = latestSocket().emitted;
    expect(sent).toMatchObject({ event: 'respond', message: { slideId: SLIDE_ONE, payload: 'A' } });
    expect(result.current.sending).toBe(true);
    await sent!.reply({ ok: true });
    expect(result.current.sending).toBe(false);
    expect(result.current.state?.me.response).toBe('A');
    latestSocket().send('state', slideState({ seq: 3, phase: 'open', response: 'B' }));
    expect(result.current.state?.me.response).toBe('B');
  });

  it('repeats once after 5 seconds and accepts already_answered then', async () => {
    const { result, respond } = answering();

    respond('A');
    await wait(4999);
    expect(latestSocket().emitted).toHaveLength(1);
    await wait(1);

    expect(latestSocket().emitted).toHaveLength(2);
    await latestSocket().emitted[1]!.reply({ ok: false, error: 'already_answered' });
    expect(result.current.answerError).toBeNull();
    expect(result.current.state?.me.response).toBe('A');
  });

  it('does not show an answer on a slide the host moved to before the ack', async () => {
    const { result, respond } = answering();
    respond('A');

    latestSocket().send(
      'state',
      slideState({ seq: 3, slideId: SLIDE_TWO, index: 1, phase: 'open' }),
    );
    await latestSocket().emitted[0]!.reply({ ok: true });

    expect(result.current.state?.me.response).toBeNull();
  });

  it('does not repeat an answer once a newer one was chosen', async () => {
    const { result, respond } = answering();
    respond('A');
    await wait(1000);
    respond('B');
    await latestSocket().emitted[1]!.reply({ ok: true });

    await wait(10_000);

    expect(latestSocket().emitted).toHaveLength(2);
    expect(result.current.state?.me.response).toBe('B');
    expect(result.current.answerError).toBeNull();
  });

  it('keeps the newer answer when the older ack arrives after it', async () => {
    const { result, respond } = answering();
    respond('A');
    respond('B');
    await latestSocket().emitted[1]!.reply({ ok: true });

    await latestSocket().emitted[0]!.reply({ ok: true });

    expect(result.current.state?.me.response).toBe('B');
  });

  it('gives up after two timeouts and keeps the previous answer', async () => {
    const { result, respond } = answering(slideState({ phase: 'open', response: 'old' }));

    respond('new');
    await wait(10_000);

    expect(latestSocket().emitted).toHaveLength(2);
    expect(result.current.answerError?.error).toBe('timeout');
    expect(result.current.state?.me.response).toBe('old');
    expect(result.current.sending).toBe(false);
  });

  it.each([
    'answers_closed',
    'not_current_slide',
    'already_answered',
    'invalid_response',
    'rate_limited',
    'forbidden',
    'session_ended',
  ])('reports a first refusal %s', async (error) => {
    const { result, respond } = answering();

    respond('A');
    await latestSocket().emitted[0]!.reply({ ok: false, error });

    expect(result.current.answerError?.error).toBe(error);
    expect(result.current.state?.me.response).toBeNull();
  });

  it('reports an unreadable ack', async () => {
    const { result, respond } = answering();

    respond('A');
    await latestSocket().emitted[0]!.reply({ nonsense: true });

    expect(result.current.answerError?.error).toBe('invalid_ack');
  });

  it('keeps the alert over a phase change and drops it on a new answer', async () => {
    const { result, respond } = answering();
    respond('A');
    await latestSocket().emitted[0]!.reply({ ok: false, error: 'rate_limited' });

    latestSocket().send('state', slideState({ seq: 3, phase: 'closed' }));

    expect(result.current.answerError?.error).toBe('rate_limited');
    latestSocket().send('state', slideState({ seq: 4, phase: 'open' }));
    respond('B');
    expect(result.current.answerError).toBeNull();
  });

  it('drops the alert when the slide changes', async () => {
    const { result, respond } = answering();
    respond('A');
    await latestSocket().emitted[0]!.reply({ ok: false, error: 'rate_limited' });

    latestSocket().send('state', slideState({ seq: 3, slideId: SLIDE_TWO, index: 1 }));

    expect(result.current.answerError).toBeNull();
  });

  const slideTwo = () => slideState({ seq: 3, slideId: SLIDE_TWO, index: 1, phase: 'open' });

  it.each([
    ['is refused', { ok: false, error: 'not_current_slide' }, 'not_current_slide'],
    ['has an unreadable ack', { nonsense: true }, 'invalid_ack'],
  ])('shows no alert on the next slide when the earlier answer %s', async (_name, ack, error) => {
    const { result, respond, outcome } = answering();
    respond('A');
    latestSocket().send('state', slideTwo());

    await latestSocket().emitted[0]!.reply(ack);

    await expect(outcome()).resolves.toEqual({ ok: false, error });
    expect(result.current.answerError).toBeNull();
  });

  it('shows no alert on the next slide when both attempts time out', async () => {
    const { result, respond, outcome } = answering();
    respond('A');
    latestSocket().send('state', slideTwo());

    await wait(10_000);

    await expect(outcome()).resolves.toEqual({ ok: false, error: 'timeout' });
    expect(result.current.answerError).toBeNull();
  });

  it('shows no alert on the next slide when the connection drops before the second attempt', async () => {
    const { result, respond, outcome } = answering();
    respond('A');
    latestSocket().send('state', slideTwo());

    latestSocket().drop();

    await act(async () => {
      await expect(outcome()).resolves.toEqual({ ok: false, error: 'not_connected' });
    });
    expect(result.current.answerError).toBeNull();
  });

  it('shows the alert when the phase of the answered slide changed before the failure', async () => {
    const { result, respond } = answering();
    respond('A');
    latestSocket().send('state', slideState({ seq: 3, phase: 'closed' }));

    await latestSocket().emitted[0]!.reply({ ok: false, error: 'answers_closed' });

    expect(result.current.answerError?.error).toBe('answers_closed');
  });

  it('shows the alert when the host returned to the answered slide before the failure', async () => {
    const { result, respond } = answering();
    respond('A');
    latestSocket().send('state', slideTwo());
    latestSocket().send('state', slideState({ seq: 4, phase: 'open' }));

    await latestSocket().emitted[0]!.reply({ ok: false, error: 'rate_limited' });

    expect(result.current.answerError?.error).toBe('rate_limited');
  });

  it('keeps the accepted answer of the new slide when the earlier answer fails later', async () => {
    const { result, respond } = answering();
    respond('A');
    latestSocket().send('state', slideTwo());
    respond('B');
    await latestSocket().emitted[1]!.reply({ ok: true });

    await latestSocket().emitted[0]!.reply({ ok: false, error: 'not_current_slide' });

    expect(result.current.state?.me.response).toBe('B');
    expect(result.current.answerError).toBeNull();
  });

  it('keeps the alert of the new slide when the earlier answer fails later', async () => {
    const { result, respond } = answering();
    respond('A');
    latestSocket().send('state', slideTwo());
    respond('B');
    await latestSocket().emitted[1]!.reply({ ok: false, error: 'rate_limited' });

    await wait(5000);

    expect(result.current.answerError?.error).toBe('rate_limited');
  });

  it.each(['closed', 'results', 'idle'] as const)(
    'sends nothing in phase %s and reports answers_closed',
    (phase) => {
      const { result, respond } = answering(slideState({ phase }));

      respond('A');

      expect(latestSocket().emitted).toEqual([]);
      return act(async () => {
        await Promise.resolve();
        expect(result.current.answerError?.error).toBe('answers_closed');
      });
    },
  );

  it('sends nothing while disconnected, even when the phase is closed', async () => {
    const { result, respond } = answering(slideState({ phase: 'closed' }));
    const socket = latestSocket();
    socket.drop();

    respond('A');
    await wait(RETRY_MAX_MS);

    expect(socket.emitted).toEqual([]);
    expect(latestSocket().emitted).toEqual([]);
    expect(result.current.answerError?.error).toBe('not_connected');
  });

  it('does not queue the second attempt when the connection drops first', async () => {
    const { result, respond, outcome } = answering();
    respond('A');

    latestSocket().drop();

    await act(async () => {
      await expect(outcome()).resolves.toEqual({ ok: false, error: 'not_connected' });
    });
    expect(result.current.answerError?.error).toBe('not_connected');
    expect(sockets[0]!.emitted).toHaveLength(1);
  });
});

describe('useLiveSession answers per slide (AC-3, AC-4)', () => {
  function answering(type: string, response: string | null = null) {
    const view = participant();
    latestSocket().accept(slideState({ type, phase: 'open', response }));
    const respond = (payload: unknown) => act(() => void view.result.current.respond(payload));
    return { ...view, respond };
  }

  const stored = (type: string, response: string) =>
    latestSocket().send('state', slideState({ seq: 3, type, phase: 'open', response }));

  it('still alerts for a failed change on a type that allows changes', async () => {
    const { result, respond } = answering('content', 'old');

    respond('new');
    stored('content', 'old');
    await wait(10_000);

    expect(result.current.answerError?.error).toBe('timeout');
  });

  it('keeps sending a changed answer while the state holds the older one', () => {
    const { result, respond } = answering('content', 'old');

    respond('new');
    stored('content', 'old');

    expect(result.current.sending).toBe(true);
    expect(result.current.sentAnswer).toBe('new');
  });

  it('ends sending a changed answer once the state holds it', () => {
    const { result, respond } = answering('content', 'old');

    respond('new');
    stored('content', 'new');

    expect(result.current.sending).toBe(false);
  });

  it('ends sending for any stored answer on a type that keeps the first one', () => {
    const { result, respond } = answering('quiz');

    respond('A');
    stored('quiz', 'B');

    expect(result.current.sending).toBe(false);
  });

  it('forgets the earlier slide of an accepted answer', async () => {
    const { result, respond } = answering('quiz');
    respond('A');
    latestSocket().send(
      'state',
      slideState({ seq: 3, slideId: SLIDE_TWO, index: 1, phase: 'open' }),
    );

    await latestSocket().emitted[0]!.reply({ ok: true });
    latestSocket().send('state', slideState({ seq: 4, type: 'quiz', phase: 'open' }));

    expect(result.current.sending).toBe(false);
    expect(result.current.state?.me.response).toBeNull();
  });
});

describe('useLiveSession commands', () => {
  function host() {
    const view = renderHook(() => useLiveSession('host', SESSION_ID));
    latestSocket().accept();
    return view;
  }

  it('emits a command once and reports a timeout after 5 seconds', async () => {
    const { result } = host();
    let outcome: Promise<LiveOutcome> | undefined;

    act(() => void (outcome = result.current.emitControl({ cmd: 'next' })));
    await wait(30_000);

    await expect(outcome).resolves.toEqual({ ok: false, error: 'timeout' });
    expect(latestSocket().emitted).toHaveLength(1);
    expect(latestSocket().emitted[0]).toMatchObject({
      event: 'control',
      message: { cmd: 'next' },
    });
  });

  it('returns the ack of a command', async () => {
    const { result } = host();
    let outcome: Promise<LiveOutcome> | undefined;

    act(() => void (outcome = result.current.emitControl({ cmd: 'start' })));
    await latestSocket().emitted[0]!.reply({ ok: true });

    await expect(outcome).resolves.toEqual({ ok: true });
  });

  it('sends no command while disconnected', async () => {
    const { result } = host();
    latestSocket().drop();

    await expect(result.current.emitControl({ cmd: 'next' })).resolves.toEqual({
      ok: false,
      error: 'not_connected',
    });
    expect(latestSocket().emitted).toEqual([]);
  });
});
