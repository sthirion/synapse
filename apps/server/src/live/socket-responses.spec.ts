import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResponseQueue } from './response-queue.js';
import {
  OK,
  contentSlide,
  failAnswerWrites,
  holdAnswers,
  liveRoom,
  refused,
  slide,
  storedResponses,
  totalOf,
  type StateMessage,
} from './socket-responses-spec-support.js';
import { TRANSPORTS, createSession, registerSocketCleanup } from './socket-spec-support.js';

registerSocketCleanup();
afterEach(() => void vi.restoreAllMocks());

const ANSWER = { choice: 1 };
const OTHER = { choice: 2 };

describe('answering (AC-1)', () => {
  it('stores the parsed answer before it confirms it', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    const from = Date.now();
    let storedAtAck: ReturnType<typeof storedResponses> = [];

    // When
    const ack = await new Promise((resolve) =>
      room.phone.socket.emit(
        'respond',
        { slideId: room.slideId, payload: { choice: 1, text: '  yes  ' } },
        (value: unknown) => {
          storedAtAck = storedResponses(room.t);
          resolve(value);
        },
      ),
    );

    // Then
    expect(ack).toEqual(OK);
    expect(storedAtAck).toHaveLength(1);
    expect(storedAtAck[0]).toMatchObject({
      session_id: room.session.id,
      slide_id: room.slideId,
      participant_id: room.ada.id,
      payload: { choice: 1, text: 'yes' },
      score: null,
    });
    expect(storedAtAck[0]?.submitted_at).toBeGreaterThanOrEqual(from - 1000);
    expect(storedAtAck[0]?.submitted_at).toBeLessThanOrEqual(Date.now());
  });

  it('refuses a host and a display with forbidden and keeps them connected', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);

    // When
    const acks = [
      await room.host.respond(room.slideId, ANSWER),
      await room.display.respond(room.slideId, ANSWER),
    ];

    // Then
    expect(acks).toEqual([refused('forbidden'), refused('forbidden')]);
    expect([room.host.socket.connected, room.display.socket.connected]).toEqual([true, true]);
    expect(storedResponses(room.t)).toEqual([]);
  });

  const deep = Array.from({ length: 2000 }).reduce<unknown>((inner) => [inner], 1);

  it.each<[string, (slideId: string) => unknown]>([
    ['nothing', () => undefined],
    ['a string', () => 'answer'],
    ['no payload', (slideId) => ({ slideId })],
    ['no slide id', () => ({ payload: ANSWER })],
    ['a slide id that is no UUID', () => ({ slideId: 'marker-slide', payload: ANSWER })],
    ['an unknown key', (slideId) => ({ slideId, payload: ANSWER, extra: true })],
    ['a payload of the wrong shape', (slideId) => ({ slideId, payload: { choice: 'marker' } })],
    ['an extra payload key', (slideId) => ({ slideId, payload: { choice: 1, extra: 1 } })],
    ['a deeply nested payload', (slideId) => ({ slideId, payload: deep })],
  ])('answers %s with invalid_response and no details', async (_name, message) => {
    // Given
    const room = await liveRoom([slide('answering')]);

    // When
    const ack = await room.phone.answer(message(room.slideId));

    // Then
    expect(ack).toStrictEqual(refused('invalid_response'));
    expect(room.phone.socket.connected).toBe(true);
    expect(storedResponses(room.t)).toEqual([]);
  });

  it('answers not_current_slide in the lobby', async () => {
    // Given
    const { t, session } = await createSession({ slides: [slide('answering')] });
    const room = await t.room(session);

    // When
    const ack = await room.phone.respond(randomUUID(), ANSWER);

    // Then
    expect(ack).toEqual(refused('not_current_slide'));
    expect(storedResponses(t)).toEqual([]);
  });

  it('answers not_current_slide for an unknown slide and one the host has left', async () => {
    // Given
    const room = await liveRoom([slide('answering'), slide('answering')]);

    // When
    const unknown = await room.phone.respond(randomUUID(), ANSWER);
    await room.host.command({ cmd: 'next' });
    const left = await room.phone.respond(room.slideId, ANSWER);

    // Then
    expect([unknown, left]).toEqual(Array(2).fill(refused('not_current_slide')));
    expect(storedResponses(room.t)).toEqual([]);
  });

  it('answers answers_closed on a content slide and on a closed slide', async () => {
    // Given
    const room = await liveRoom([slide('answering'), contentSlide]);

    // When
    await room.host.command({ cmd: 'closeAnswers' });
    const closed = await room.phone.respond(room.slideId, ANSWER);
    await room.host.command({ cmd: 'next' });
    const state = await room.host.next<StateMessage>('state');
    const contentState = room.host.all<StateMessage>('state').at(-1) ?? state;
    const content = await room.phone.respond(contentState.slide?.id ?? '', ANSWER);

    // Then
    expect([closed, content]).toEqual(Array(2).fill(refused('answers_closed')));
    expect(storedResponses(room.t)).toEqual([]);
  });

  it('answers session_ended when the row was ended behind the runtime', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    room.t.live.repository.end(room.session.id, new Date(), 'host');

    // When
    const ack = await room.phone.respond(room.slideId, ANSWER);

    // Then
    expect(ack).toEqual(refused('session_ended'));
    expect(storedResponses(room.t)).toEqual([]);
  });

  it('refuses the message of a removed participant and disconnects them', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    // Removed behind the runtime, like a message that was already queued.
    room.t.sqlite
      .prepare("UPDATE participants SET status = 'removed' WHERE id = ?")
      .run(room.ada.id);

    // When
    const ack = await room.phone.respond(room.slideId, ANSWER);
    await room.phone.next('disconnect');

    // Then
    expect(ack).toEqual(refused('forbidden'));
    expect(room.phone.names()).toEqual(['ack', 'disconnect']);
    expect(storedResponses(room.t)).toEqual([]);
  });

  it('answers rate_limited for the 21st message of one second', async () => {
    // Given
    const room = await liveRoom([slide('changeable')]);
    room.t.freezeClock();
    room.t.advanceClock(2000);

    // When
    const acks = await Promise.all(
      Array.from({ length: 21 }, () => room.phone.respond(room.slideId, ANSWER)),
    );

    // Then
    expect(acks.filter((ack) => ack.ok)).toHaveLength(20);
    expect(acks.filter((ack) => !ack.ok)).toEqual([refused('rate_limited')]);
    expect(storedResponses(room.t)).toHaveLength(1);
  });

  it('stores an answer sent without an ack callback and sends nothing back', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);

    // When
    room.phone.socket.emit('respond', { slideId: room.slideId, payload: ANSWER });
    await totalOf(room.host, 1);
    await room.quiet();

    // Then
    expect(storedResponses(room.t)).toHaveLength(1);
    expect(room.phone.names()).toEqual(['state']);
  });
});

describe('my answer in state (AC-2)', () => {
  it('sends no state and keeps seq when an answer is stored', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    const seq = room.t.storedState(room.session.id)['seq'];

    // When
    await room.phone.respond(room.slideId, ANSWER);
    await totalOf(room.host, 1);

    // Then
    expect(room.clients.flatMap((client) => client.all('state'))).toEqual([]);
    expect(room.t.storedState(room.session.id)['seq']).toBe(seq);
  });

  it('shows it after a reload and on return to the slide, and nowhere else', async () => {
    // Given
    const room = await liveRoom([slide('answering'), contentSlide], { names: ['Ada', 'Grace'] });
    const payload = { choice: 1, text: 'marker-ada' };
    await room.phone.respond(room.slideId, payload);

    // When
    const reloaded = await room.t.connected(room.session, 'participant', room.ada.cookie);
    await room.host.command({ cmd: 'next' });
    await room.host.command({ cmd: 'prev' });
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();
    const grace = await room.t.connected(room.session, 'participant', room.grace.cookie);

    // Then
    expect(grace.all<StateMessage>('state')[0]?.me.response).toBeNull();
    const responsesOf = (states: StateMessage[]) => states.map((state) => state.me.response);
    expect(responsesOf(reloaded.all<StateMessage>('state'))[0]).toEqual(payload);
    // Next (content), prev, reveal and the fence.
    expect(responsesOf(room.phone.all<StateMessage>('state'))).toEqual([
      null,
      payload,
      payload,
      payload,
    ]);
    expect(responsesOf(room.gracePhone.all<StateMessage>('state'))).toEqual(Array(4).fill(null));
    expect(JSON.stringify([room.gracePhone.log, room.display.log])).not.toContain('marker-ada');
  });
});

describe('changing an answer (AC-3)', () => {
  it('replaces the row, keeps submitted_at, recounts and sends no counts', async () => {
    // Given
    const room = await liveRoom([slide('changeable')]);
    room.t.freezeClock();
    await room.phone.respond(room.slideId, ANSWER);
    const [first] = storedResponses(room.t);
    await room.quiet();
    room.clear();
    room.t.advanceClock(5000);

    // When
    const ack = await room.phone.respond(room.slideId, OTHER);
    const results = await room.host.next('results');
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    expect(results).toMatchObject({ results: { votes: { 2: 1 }, total: 1 } });
    expect(storedResponses(room.t)).toEqual([
      { ...first, payload: OTHER, updated_at: (first?.updated_at ?? 0) + 5000 },
    ]);
    expect(room.host.all('counts')).toEqual([]);
  });

  it('accepts an equal payload after closing and refuses a different one', async () => {
    // Given
    const room = await liveRoom([slide('changeable')]);
    await room.phone.respond(room.slideId, ANSWER);
    await room.host.command({ cmd: 'closeAnswers' });
    const before = storedResponses(room.t);

    // When
    const equal = await room.phone.respond(room.slideId, ANSWER);
    const different = await room.phone.respond(room.slideId, OTHER);

    // Then
    expect([equal, different]).toEqual([OK, refused('answers_closed')]);
    expect(storedResponses(room.t)).toEqual(before);
  });

  it('refuses a second answer when change is not allowed, also after closing', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    await room.phone.respond(room.slideId, ANSWER);

    // When
    const open = await room.phone.respond(room.slideId, OTHER);
    await room.host.command({ cmd: 'closeAnswers' });
    const closed = await room.phone.respond(room.slideId, ANSWER);

    // Then
    expect([open, closed]).toEqual(Array(2).fill(refused('already_answered')));
    expect(storedResponses(room.t).map((row) => row.payload)).toEqual([ANSWER]);
  });

  it('stores the last of two waiting answers and confirms both', async () => {
    // Given
    const room = await liveRoom([slide('changeable')]);
    const held = holdAnswers();
    const first = room.phone.respond(room.slideId, ANSWER);
    await held.accepted(1);
    const second = room.phone.respond(room.slideId, OTHER);
    await held.accepted(2);

    // When
    await room.host.command({ cmd: 'closeAnswers' });

    // Then
    expect(await Promise.all([first, second])).toEqual([OK, OK]);
    expect(storedResponses(room.t).map((row) => row.payload)).toEqual([OTHER]);
  });

  it('answers the second tab already_answered only once the first answer is stored', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    const tab = await room.t.connected(room.session, 'participant', room.ada.cookie);
    const held = holdAnswers();
    const first = room.phone.respond(room.slideId, ANSWER);
    await held.accepted();
    const second = tab.respond(room.slideId, OTHER);
    await held.checked(2);
    tab.clear();
    // Its own ack comes back first, so nothing was sent for the waiting one.
    await tab.command({ cmd: 'next' });
    const whileWaiting = [...tab.all('ack')];

    // When
    await room.host.command({ cmd: 'closeAnswers' });

    // Then
    expect(whileWaiting).toEqual([refused('forbidden')]);
    expect(await Promise.all([first, second])).toEqual([OK, refused('already_answered')]);
    expect(storedResponses(room.t).map((row) => row.payload)).toEqual([ANSWER]);
  });
});

describe.each(TRANSPORTS)('waiting answers over %s (AC-4)', (transport) => {
  it.each(['revealResults', 'next'] as const)(
    'stores them and acks before the state of %s',
    async (cmd) => {
      // Given
      const room = await liveRoom([slide('quiz'), contentSlide], { transport });
      const held = holdAnswers();
      const ack = room.phone.respond(room.slideId, ANSWER);
      await held.accepted();

      // When
      await room.host.command({ cmd });
      await room.phone.next('state');

      // Then
      expect(await ack).toEqual(OK);
      expect(room.phone.names().slice(0, 2)).toEqual(['ack', 'state']);
      expect(storedResponses(room.t)).toHaveLength(1);
      // An accepted answer is in the feedback of the reveal.
      expect(room.phone.all('feedback')).toHaveLength(cmd === 'revealResults' ? 1 : 0);
    },
  );

  it('acks before removed', async () => {
    // Given
    const room = await liveRoom([slide('answering')], { transport });
    const held = holdAnswers();
    const ack = room.phone.respond(room.slideId, ANSWER);
    await held.accepted();

    // When
    await room.host.command({ cmd: 'removeParticipant', participantId: room.ada.id });
    await room.phone.next('disconnect');

    // Then
    expect(await ack).toEqual(OK);
    expect(room.phone.names()).toEqual(['ack', 'removed', 'disconnect']);
    expect(storedResponses(room.t)).toHaveLength(1);
  });

  it.each(['by command', 'over HTTP'])('acks before ended when the host ends %s', async (way) => {
    // Given
    const room = await liveRoom([slide('answering')], { transport });
    const held = holdAnswers();
    const ack = room.phone.respond(room.slideId, ANSWER);
    await held.accepted();

    // When
    if (way === 'over HTTP') {
      expect((await room.t.hostCall(room.session, 'end')).status).toBe(200);
    } else await room.host.command({ cmd: 'end' });
    await room.phone.next('disconnect');

    // Then
    expect(await ack).toEqual(OK);
    expect(room.phone.names()).toEqual(['ack', 'ended', 'disconnect']);
    expect(storedResponses(room.t)).toHaveLength(1);
  });
});

describe('what stores the waiting answers (AC-4)', () => {
  it('stores them before the closed state of a deadline', async () => {
    // Given
    const room = await liveRoom([slide('answering'), slide('answering', 1000)]);
    // The deadline cannot pass before the answer is accepted, however slow the machine is.
    room.t.freezeClock();
    const held = holdAnswers();
    await room.host.command({ cmd: 'next' });
    const opened = await room.host.next<StateMessage>('state');
    await room.phone.next('state');
    const ack = room.phone.respond(opened.slide?.id ?? '', ANSWER);
    await held.accepted();

    // When
    room.t.advanceClock(1000);
    const closed = await room.phone.next<StateMessage>('state');

    // Then
    expect(await ack).toEqual(OK);
    expect(closed.phase).toBe('closed');
    expect(room.phone.names()).toEqual(['state', 'ack', 'state']);
  });

  it('stores them before a restore of someone else', async () => {
    // Given
    const room = await liveRoom([slide('answering')], { names: ['Ada', 'Grace'] });
    await room.host.command({ cmd: 'removeParticipant', participantId: room.grace.id });
    const held = holdAnswers();
    const ack = room.phone.respond(room.slideId, ANSWER);
    await held.accepted();

    // When
    await room.host.command({ cmd: 'restoreParticipant', participantId: room.grace.id });
    const storedAtRestore = storedResponses(room.t);

    // Then
    expect(await ack).toEqual(OK);
    expect(storedAtRestore).toHaveLength(1);
  });

  it('stores them before the first state of a connecting tab', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    const held = holdAnswers();
    const ack = room.phone.respond(room.slideId, ANSWER);
    await held.accepted();

    // When
    const tab = await room.t.connected(room.session, 'participant', room.ada.cookie);

    // Then
    expect(await ack).toEqual(OK);
    expect(tab.all<StateMessage>('state')[0]?.me.response).toEqual(ANSWER);
  });

  it('stores the answers of several participants and acks each on the timer', async () => {
    // Given
    const names = ['Ada', 'Grace', 'Alan', 'Edsger', 'Barbara'];
    const room = await liveRoom([slide('answering')], { names });

    // When
    const acks = await Promise.all(
      room.phones.map((phone, choice) => phone.respond(room.slideId, { choice })),
    );

    // Then
    expect(acks).toEqual(Array(names.length).fill(OK));
    expect(storedResponses(room.t)).toHaveLength(names.length);
    const sizes = room.t.entries('live_responses_stored').map((entry) => Number(entry['size']));
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(names.length);
  });
});

describe('answers that cannot be stored (AC-5)', () => {
  it('loses only the bad answer of a batch, which can be sent again', async () => {
    // Given
    const room = await liveRoom([slide('answering')], { names: ['Ada', 'Grace', 'Alan'] });
    const repair = failAnswerWrites(room.t, room.ada.id);
    const held = holdAnswers();
    let adaAcked = false;
    room.phone.socket.emit('respond', { slideId: room.slideId, payload: ANSWER }, () => {
      adaAcked = true;
    });
    const others = room.phones.slice(1).map((phone) => phone.respond(room.slideId, OTHER));
    await held.accepted(3);

    // When
    await room.host.command({ cmd: 'setBlank', blank: true });
    const acks = await Promise.all(others);
    const results = await totalOf(room.host, 2);
    await room.quiet();
    const counts = room.host.all('counts').at(-1);
    const failures = room.t.entries('live_response_failed');
    repair();
    vi.restoreAllMocks();
    const again = await room.phone.respond(room.slideId, ANSWER);

    // Then
    expect(acks).toEqual([OK, OK]);
    expect(adaAcked).toBe(false);
    expect(results.results).toEqual({ votes: { 2: 2 }, total: 2 });
    expect(counts).toEqual({ participants: 3, responses: 2 });
    expect(failures).toEqual([
      expect.objectContaining({ level: 'error', participantId: room.ada.id }),
    ]);
    expect(again).toEqual(OK);
    expect(room.t.lines.join('')).not.toContain('marker-');
  });

  it('gives a message that waits for a failed answer no ack either', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    const repair = failAnswerWrites(room.t, room.ada.id);
    const held = holdAnswers();
    const payload = { slideId: room.slideId, payload: ANSWER };
    let acks = 0;
    room.phone.socket.emit('respond', payload, () => (acks += 1));
    await held.accepted();
    room.phone.socket.emit('respond', { ...payload, payload: OTHER }, () => (acks += 1));
    await held.checked(2);

    // When
    await room.host.command({ cmd: 'setBlank', blank: true });
    await room.phone.next('state');
    await room.phone.command({ cmd: 'next' });
    repair();
    const stored = storedResponses(room.t);
    vi.restoreAllMocks();
    const again = await room.phone.respond(room.slideId, OTHER);

    // Then
    expect(acks).toBe(0);
    expect(stored).toEqual([]);
    expect(again).toEqual(OK);
  });

  it('keeps the earlier answer everywhere when its replacement fails', async () => {
    // Given
    const room = await liveRoom([slide('changeable')]);
    await room.phone.respond(room.slideId, ANSWER);
    await room.quiet();
    const before = storedResponses(room.t);
    failAnswerWrites(room.t, room.ada.id, 'UPDATE');
    room.clear();
    let acked = false;

    // When
    room.phone.socket.emit('respond', { slideId: room.slideId, payload: OTHER }, () => {
      acked = true;
    });
    await room.t.logged('live_response_failed');
    const tab = await room.t.connected(room.session, 'participant', room.ada.cookie);
    const screen = await room.t.connected(room.session, 'display', room.screen);
    const shown = await screen.next('results');
    await room.quiet();

    // Then
    expect(acked).toBe(false);
    expect(storedResponses(room.t)).toEqual(before);
    expect(tab.all<StateMessage>('state')[0]?.me.response).toEqual(ANSWER);
    expect(shown).toMatchObject({ results: { votes: { 1: 1 }, total: 1 } });
    expect([...room.host.all('results'), ...room.host.all('counts')]).toEqual([]);
  });

  it('runs a command although the waiting answers could not be stored', async () => {
    // Given
    const room = await liveRoom([slide('quiz')]);
    failAnswerWrites(room.t, room.ada.id);
    const held = holdAnswers();
    let acked = false;
    room.phone.socket.emit('respond', { slideId: room.slideId, payload: ANSWER }, () => {
      acked = true;
    });
    await held.accepted();

    // When
    const ack = await room.host.command({ cmd: 'revealResults' });
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    expect(room.t.storedState(room.session.id)['phase']).toBe('results');
    expect(room.phone.all('feedback')).toEqual([]);
    expect(acked).toBe(false);
  });

  it('drops waiting answers without an error when the server closes', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    const held = holdAnswers();
    const clear = vi.spyOn(ResponseQueue.prototype, 'clear');
    room.phone.socket.emit('respond', { slideId: room.slideId, payload: ANSWER });
    await held.accepted();
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    const from = room.t.lines.length;

    // When
    await new Promise((resolve) => room.t.server.close(resolve));
    await room.phone.next('disconnect');

    // Then
    expect(clear).toHaveBeenCalledOnce();
    expect(held.timers).toHaveLength(1);
    expect(cleared).toHaveBeenCalledWith(held.timers[0]);
    expect(storedResponses(room.t)).toEqual([]);
    expect(room.t.lines.slice(from).filter((line) => line.includes('live_response'))).toEqual([]);
  });
});

describe('deletions with a waiting answer (AC-4, AC-5)', () => {
  it('cannot store it for a deleted workspace: no ack, and everyone gets ended', async () => {
    // Given
    const { t, host: user } = await createSession();
    const workspaceId = await t.organization(user, 'Doomed');
    const session = await t.startSession(user, { workspaceId, slides: [slide('answering')] });
    const room = await t.room(session);
    await room.host.command({ cmd: 'start' });
    const { slide: current } = await room.phone.next<StateMessage>('state');
    const held = holdAnswers();
    room.phone.clear();
    let acked = false;
    room.phone.socket.emit('respond', { slideId: current?.id, payload: ANSWER }, () => {
      acked = true;
    });
    await held.accepted();

    // When
    const response = await t.request('DELETE', `/api/workspaces/${workspaceId}`, {
      cookie: user.cookie,
      body: { confirmName: 'Doomed' },
    });
    await room.phone.next('disconnect');

    // Then
    expect(response.status).toBeLessThan(300);
    expect(acked).toBe(false);
    expect(room.phone.names()).toEqual(['ended', 'disconnect']);
    expect(storedResponses(t)).toEqual([]);
  });

  it('stores and acks it before ended when the host account is deleted', async () => {
    // Given
    const { t, host: owner } = await createSession();
    const workspaceId = await t.organization(owner);
    const leaving = await t.signUp('leaving@example.com', 'Leaving');
    t.addMember(workspaceId, leaving, 'editor');
    const session = await t.startSession(leaving, { workspaceId, slides: [slide('answering')] });
    const room = await t.room(session);
    await room.host.command({ cmd: 'start' });
    const { slide: current } = await room.phone.next<StateMessage>('state');
    const held = holdAnswers();
    room.phone.clear();
    const ack = room.phone.respond(current?.id ?? '', ANSWER);
    await held.accepted();

    // When
    const response = await t.deleteAccount(leaving);
    await room.phone.next('disconnect');

    // Then
    expect(response.status).toBe(200);
    expect(await ack).toEqual(OK);
    expect(room.phone.names()).toEqual(['ack', 'ended', 'disconnect']);
    expect(storedResponses(t)).toHaveLength(1);
  });
});

describe('logs of answers (AC-11)', () => {
  it('writes only codes, ids and sizes, and no private value', async () => {
    // Given
    const room = await liveRoom([slide('quiz')], { names: ['marker-nick', 'Grace'] });
    const from = room.t.lines.length;
    const payload = { choice: 1, text: 'marker-payload' };

    // When
    await room.phone.respond(room.slideId, payload);
    const refusals = [
      await room.phone.respond(room.slideId, { choice: 2, text: 'marker-second' }),
      await room.phone.respond(room.slideId, { choice: 'marker-invalid' }),
      await room.phone.answer({ slideId: 'marker-slide', payload }),
      await room.host.respond(room.slideId, payload),
    ];
    failAnswerWrites(room.t, room.grace.id);
    room.gracePhone.socket.emit('respond', { slideId: room.slideId, payload }, () => {});
    await room.t.logged('live_response_failed');
    await room.host.command({ cmd: 'revealResults' });
    await room.quiet();

    // Then
    const logs = room.t.lines.slice(from);
    expect(logs.join('')).not.toContain('marker-');
    expect(refusals.map((ack) => Object.keys(ack).sort())).toEqual(Array(4).fill(['error', 'ok']));
    const allowed = [
      'time',
      'level',
      'msg',
      'sessionId',
      'slideId',
      'participantId',
      'result',
      'size',
      'error',
    ];
    const answerLines = room.t
      .entries()
      .filter((entry) => String(entry['msg']).startsWith('live_response'));
    expect(answerLines.length).toBeGreaterThanOrEqual(6);
    expect(
      answerLines.flatMap((entry) => Object.keys(entry)).filter((key) => !allowed.includes(key)),
    ).toEqual([]);
  });
});
