import {
  displayStateView,
  hostStateView,
  participantStateView,
  type ControlCommand,
} from '@synapse/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  THREE_SLIDES,
  createRuntimeFixture,
  payloadsOf,
  type FakeClient,
  type FixtureSlide,
} from './live-runtime-test-support.js';

const START = new Date('2026-12-24T18:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});

afterEach(() => {
  vi.useRealTimers();
});

const lastState = (client: FakeClient): Record<string, unknown> =>
  payloadsOf(client, 'state').at(-1) ?? {};

function started(slides?: FixtureSlide[]) {
  const f = createRuntimeFixture(slides);
  const run = (command: ControlCommand) => f.runtime.execute(command);
  run({ cmd: 'start' });
  return { ...f, run };
}

function room(slides?: FixtureSlide[]) {
  const f = started(slides);
  const ada = f.addParticipant('Ada');
  const host = f.connectHost();
  const display = f.connectDisplay();
  const phone = f.connectParticipant(ada.id);
  const clients = [host, display, phone];
  for (const client of clients) client.events.length = 0;
  return { ...f, ada, host, display, phone, clients };
}

describe('join', () => {
  it.each([
    ['host', ['state', 'participants', 'counts']],
    ['display', ['state', 'participants']],
  ] as const)('sends a %s its first events at once', (role, events) => {
    const f = createRuntimeFixture();

    const client = f.connect(role === 'host' ? { role, userId: 'u' } : { role });

    expect(client.events.map(([event]) => event)).toEqual(events);
  });

  it('sends a participant one state only, with the unchanged seq', () => {
    const f = createRuntimeFixture();
    const ada = f.addParticipant('Ada');

    const phone = f.connectParticipant(ada.id);

    expect(phone.events.map(([event]) => event)).toEqual(['state']);
    expect(lastState(phone)['seq']).toBe(0);
    expect(f.storedState().seq).toBe(0);
  });
});

describe('role views', () => {
  it.each([
    ['lobby', 0],
    ['live', 1],
  ])('pass their strict schemas in the %s', (status, starts) => {
    const f = createRuntimeFixture();
    const ada = f.addParticipant('Ada');
    const host = f.connectHost();
    const display = f.connectDisplay();
    const phone = f.connectParticipant(ada.id);

    if (starts) f.runtime.execute({ cmd: 'start' });

    expect(hostStateView.parse(lastState(host)).status).toBe(status);
    expect(displayStateView.parse(lastState(display)).status).toBe(status);
    expect(participantStateView.parse(lastState(phone)).me).toEqual({
      id: ada.id,
      nickname: 'Ada',
      response: null,
    });
  });

  it('gives each role its own config and the live image url', () => {
    const f = createRuntimeFixture();
    const image = { id: f.addImage(), width: 40, height: 30, alt: '', decorative: true };
    f.sqlite
      .prepare(
        "UPDATE sessions SET content_snapshot = json_set(content_snapshot, '$.slides[0].image', json(?))",
      )
      .run(JSON.stringify(image));
    const runtime = f.createRuntime();
    runtime.execute({ cmd: 'start' });
    const ada = f.addParticipant('Ada');
    const views = [
      { role: 'host', userId: 'u' } as const,
      { role: 'display' } as const,
      { role: 'participant', participantId: ada.id, nickname: 'Ada' } as const,
    ].map((identity) => {
      const events: Record<string, unknown>[] = [];
      runtime.join({
        identity,
        send: (event, payload) => {
          if (event === 'state') events.push({ ...payload });
        },
        disconnect: () => {},
      });
      return events[0]?.['slide'] as Record<string, unknown>;
    });

    expect(views.map((slide) => slide['config'])).toEqual([
      { title: 'One', body: 'Body one' },
      { title: 'One', body: 'Body one' },
      { title: 'One' },
    ]);
    expect(views[0]?.['notes']).toBe('Notes one');
    expect(views.map((slide) => (slide['image'] as { url: string }).url)).toEqual(
      Array(3).fill(`/api/live/sessions/${f.sessionId}/images/${image.id}`),
    );
  });

  it('never sends secrets, notes, the next slide or the join code where they must not go', () => {
    const f = room([
      { type: 'content', config: { title: 'x', body: '' } },
      { ...(THREE_SLIDES[1] as FixtureSlide), notes: 'marker-notes' },
      { type: 'content', config: { title: 'marker-next', body: '' }, notes: 'marker-notes' },
    ]);

    f.run({ cmd: 'next' });
    f.run({ cmd: 'closeAnswers' });
    f.run({ cmd: 'revealResults' });

    const sent = JSON.stringify([payloadsOf(f.display, 'state'), payloadsOf(f.phone, 'state')]);
    expect(sent).not.toMatch(/marker-|nextSlide|notes/);
    // The phase the live definition was given for each copy.
    for (const client of [f.display, f.phone]) {
      expect(
        payloadsOf(client, 'state').map(
          (view) => (view['slide'] as { config: { phase: string } }).config.phase,
        ),
      ).toEqual(['open', 'closed', 'results']);
    }
    expect(payloadsOf(f.phone, 'state').map((view) => view['phase'])).toEqual([
      'open',
      'closed',
      'results',
    ]);
    expect(JSON.stringify(payloadsOf(f.phone, 'state'))).not.toContain(
      f.session.joinCode as string,
    );
  });

  it.each([
    ['  Quiz  ', 'Quiz'],
    ['   ', null],
    [undefined, null],
    [42, null],
  ])('shows the next title %o as %o', (title, expected) => {
    const f = createRuntimeFixture([
      { type: 'content', config: { title: 'a', body: '' } },
      { type: 'content', config: { title, body: 'b' } },
    ]);
    f.runtime.execute({ cmd: 'start' });

    const host = f.connectHost();

    expect((lastState(host)['nextSlide'] as { title: unknown }).title).toBe(expected);
  });

  it('shows slide 0 as next in the lobby and nothing on the last slide', () => {
    const f = createRuntimeFixture();
    const host = f.connectHost();
    const lobbyNext = lastState(host)['nextSlide'];
    f.runtime.execute({ cmd: 'start' });

    f.runtime.execute({ cmd: 'goTo', index: 2 });

    expect(lobbyNext).toMatchObject({ id: f.slideIds[0] });
    expect(lastState(host)['nextSlide']).toBeNull();
  });
});

describe('order of a change', () => {
  it('raises seq once, stores it and sends every client the same seq and serverNow', () => {
    const f = room();
    const before = f.storedState().seq;

    const outcome = f.run({ cmd: 'next' });

    expect(outcome.ack).toEqual({ ok: true });
    expect(f.storedState().seq).toBe(before + 1);
    expect(f.clients.map((client) => lastState(client)['seq'])).toEqual(Array(3).fill(before + 1));
    expect(f.clients.map((client) => lastState(client)['serverNow'])).toEqual(
      Array(3).fill(Date.now()),
    );
  });

  it('stores the status and the state on start', () => {
    const f = createRuntimeFixture();

    f.runtime.execute({ cmd: 'start' });

    expect(f.repository.findAccess(f.sessionId)?.status).toBe('live');
    expect(f.storedState()).toMatchObject({ seq: 1, slideIndex: 0 });
  });

  it('writes and sends nothing for a command without effect', () => {
    const f = room();
    const stored = f.storedState();

    const outcome = f.run({ cmd: 'prev' });

    expect(outcome.ack).toEqual({ ok: true });
    expect(f.storedState()).toEqual(stored);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
  });

  it('changes nothing when the write fails, and works again afterwards', () => {
    const f = room();
    const stored = f.storedState();
    const repair = f.failStateWrites();

    expect(() => f.run({ cmd: 'next' })).toThrow();

    expect(f.storedState()).toEqual(stored);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
    repair();
    f.run({ cmd: 'next' });
    expect(lastState(f.host)).toMatchObject({ seq: stored.seq + 1, slideIndex: 1 });
  });

  it('stays on the slide when a view cannot be built, and goTo passes it', () => {
    const f = room([
      { type: 'content', config: { title: 'a', body: '' } },
      { type: 'broken' },
      { type: 'content', config: { title: 'c', body: '' } },
    ]);
    const stored = f.storedState();

    expect(() => f.run({ cmd: 'next' })).toThrow();

    expect(f.storedState()).toEqual(stored);
    expect(f.clients.flatMap((client) => client.events)).toEqual([]);
    f.run({ cmd: 'goTo', index: 2 });
    expect(lastState(f.phone)).toMatchObject({ slideIndex: 2, seq: stored.seq + 1 });
  });

  it('cannot start when slide 0 cannot be built, but can still end', () => {
    const f = createRuntimeFixture([{ type: 'broken' }]);
    const ada = f.addParticipant('Ada');
    f.connectParticipant(ada.id);

    expect(() => f.runtime.execute({ cmd: 'start' })).toThrow();
    expect(() => f.runtime.execute({ cmd: 'start' })).toThrow();

    expect(f.repository.findAccess(f.sessionId)?.status).toBe('lobby');
    expect(f.runtime.execute({ cmd: 'end' }).ack).toEqual({ ok: true });
    expect(f.repository.findAccess(f.sessionId)?.status).toBe('ended');
  });

  it.each<ControlCommand>([
    { cmd: 'setJoinLocked', locked: true },
    { cmd: 'setBanner', visible: false },
    { cmd: 'setBlank', blank: true },
  ])('sends $cmd to every role and ignores a repeat', (command) => {
    const f = room();

    f.run(command);
    f.run(command);

    expect(f.clients.map((client) => payloadsOf(client, 'state').length)).toEqual([1, 1, 1]);
  });

  it.each<ControlCommand>([{ cmd: 'closeAnswers' }, { cmd: 'revealResults' }])(
    'answers $cmd in the lobby with invalid_command',
    (command) => {
      const f = createRuntimeFixture();

      expect(f.runtime.execute(command).ack).toEqual({ ok: false, error: 'invalid_command' });
    },
  );

  it.each<ControlCommand>([
    { cmd: 'next' },
    { cmd: 'removeParticipant', participantId: '00000000-0000-4000-8000-000000000001' },
  ])('ends the session when its row is gone on $cmd', (command) => {
    const f = room();
    f.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(f.sessionId);

    const outcome = f.run(command);
    outcome.finish?.();

    expect(outcome.ack).toEqual({ ok: false, error: 'session_ended' });
    expect(f.clients.map((client) => payloadsOf(client, 'ended'))).toEqual(
      Array(3).fill([{ reason: 'host' }]),
    );
    expect(f.onEnded).toHaveBeenCalledOnce();
  });
});

describe('deadlines', () => {
  const onAnswering = () => {
    const f = room();
    f.run({ cmd: 'next' });
    for (const client of f.clients) client.events.length = 0;
    return f;
  };

  it('sends the deadline while open and closes at it as one change', () => {
    const f = room();
    f.run({ cmd: 'next' });
    const open = lastState(f.phone);

    vi.advanceTimersByTime(29_999);
    const early = payloadsOf(f.phone, 'state').length;
    vi.advanceTimersByTime(1);

    expect(open['deadline']).toBe(START.getTime() + 30_000);
    expect(early).toBe(1);
    expect(lastState(f.phone)).toMatchObject({
      phase: 'closed',
      deadline: null,
      seq: (open['seq'] as number) + 1,
    });
  });

  it('sets the deadline exactly the limit after serverNow, also on a moving clock', () => {
    const f = room();
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1));

    f.run({ cmd: 'next' });

    const view = lastState(f.phone) as { deadline: number; serverNow: number };
    vi.restoreAllMocks();
    expect(view.deadline - view.serverNow).toBe(30_000);
  });

  it('closes an open deadline that a new runtime loads', () => {
    const f = onAnswering();
    f.runtime.dispose();
    f.createRuntime();

    vi.advanceTimersByTime(30_000);

    expect(f.storedState().phase).toBe('closed');
  });

  it.each([
    [10_000, 'open', START.getTime() + 30_000],
    [40_000, 'closed', null],
  ])('returning after %i ms gives %s in one change', (away, phase, deadline) => {
    const f = onAnswering();
    f.run({ cmd: 'next' });
    vi.advanceTimersByTime(away);
    f.host.events.length = 0;

    f.run({ cmd: 'prev' });

    expect(payloadsOf(f.host, 'state')).toHaveLength(1);
    expect(lastState(f.host)).toMatchObject({ phase, deadline });
  });

  it.each<ControlCommand>([
    { cmd: 'closeAnswers' },
    { cmd: 'revealResults' },
    { cmd: 'next' },
    { cmd: 'end' },
  ])('ignores the old deadline after $cmd', (command) => {
    const f = onAnswering();
    f.run(command).finish?.();
    const stored = f.storedState();
    f.host.events.length = 0;

    vi.advanceTimersByTime(60_000);

    expect(f.storedState()).toEqual(stored);
    expect(payloadsOf(f.host, 'state')).toEqual([]);
  });

  it('logs a failed close and retries every second until it succeeds', () => {
    const f = onAnswering();
    const repair = f.failStateWrites();

    vi.advanceTimersByTime(31_000);
    const failures = vi.mocked(f.logger.error).mock.calls.length;
    const whileFailing = lastState(f.host);
    repair();
    vi.advanceTimersByTime(1000);

    expect(failures).toBe(2);
    expect(whileFailing).toEqual({});
    expect(lastState(f.host)['phase']).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each<ControlCommand>([{ cmd: 'revealResults' }, { cmd: 'next' }])(
    'stops a pending retry after $cmd',
    (command) => {
      const f = onAnswering();
      const repair = f.failStateWrites();
      vi.advanceTimersByTime(30_000);
      repair();

      f.run(command);
      vi.advanceTimersByTime(5000);

      expect(f.logger.error).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('stops a pending retry when the session ends', () => {
    const f = onAnswering();
    f.failStateWrites();
    vi.advanceTimersByTime(30_000);

    f.run({ cmd: 'end' }).finish?.();
    vi.advanceTimersByTime(5000);

    expect(f.logger.error).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends the session when the row is gone at the deadline', () => {
    const f = onAnswering();
    f.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(f.sessionId);

    vi.advanceTimersByTime(30_000);

    expect(payloadsOf(f.host, 'ended')).toEqual([{ reason: 'host' }]);
  });

  it('leaves no timer after dispose', () => {
    const f = onAnswering();

    f.runtime.dispose();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('participants', () => {
  it('gives hosts every participant and displays the active nicknames, in join order', () => {
    const f = createRuntimeFixture();
    const bob = f.addParticipant('Bob');
    vi.advanceTimersByTime(1);
    const ada = f.addParticipant('Ada');
    f.runtime.execute({ cmd: 'removeParticipant', participantId: ada.id });

    const host = f.connectHost();
    const display = f.connectDisplay();

    expect(payloadsOf(host, 'participants')[0]).toEqual({
      count: 1,
      list: [
        { id: bob.id, nickname: 'Bob', status: 'active' },
        { id: ada.id, nickname: 'Ada', status: 'removed' },
      ],
    });
    expect(payloadsOf(display, 'participants')[0]).toEqual({
      count: 1,
      list: [{ nickname: 'Bob' }],
    });
  });

  it('gives an empty session an empty list', () => {
    const f = createRuntimeFixture();

    const host = f.connectHost();

    expect(payloadsOf(host, 'participants')).toEqual([{ count: 0, list: [] }]);
  });

  it('sends a burst of joins at most once per 250 ms, ending with the full list', () => {
    const f = room();

    for (let index = 0; index < 5; index += 1) {
      f.addParticipant(`P${index}`);
      f.runtime.participantsChanged();
      vi.advanceTimersByTime(10);
    }
    const early = payloadsOf(f.host, 'participants').length;
    vi.advanceTimersByTime(199);
    const beforeWindowEnd = payloadsOf(f.host, 'participants').length;
    vi.advanceTimersByTime(1);

    expect([early, beforeWindowEnd]).toEqual([1, 1]);
    expect(payloadsOf(f.host, 'participants')).toHaveLength(2);
    expect(payloadsOf(f.display, 'participants').at(-1)).toMatchObject({ count: 6 });
    expect(payloadsOf(f.phone, 'participants')).toEqual([]);
  });

  it('removes: events to every socket of the person, the list, no state', () => {
    const f = room();
    const secondTab = f.connectParticipant(f.ada.id);
    secondTab.events.length = 0;
    const other = f.connectParticipant(f.addParticipant('Bob').id, 'Bob');
    other.events.length = 0;
    const seq = f.storedState().seq;

    const outcome = f.run({ cmd: 'removeParticipant', participantId: f.ada.id });

    expect(outcome.ack).toEqual({ ok: true });
    for (const tab of [f.phone, secondTab]) {
      expect(tab.events).toEqual([['removed', {}]]);
      expect(tab.disconnected).toBe(true);
    }
    expect(other.events).toEqual([]);
    expect(payloadsOf(f.host, 'participants')).toHaveLength(1);
    expect(payloadsOf(f.host, 'state')).toEqual([]);
    expect(f.storedState().seq).toBe(seq);
    expect(
      f.sqlite.prepare('SELECT status, removed_at FROM participants WHERE id = ?').get(f.ada.id),
    ).toEqual({ status: 'removed', removed_at: Date.now() });
  });

  it('restores a removed participant, clears removed_at and sends the list', () => {
    const f = room();
    f.run({ cmd: 'removeParticipant', participantId: f.ada.id });
    vi.advanceTimersByTime(1000);
    f.host.events.length = 0;
    f.display.events.length = 0;

    const outcome = f.run({ cmd: 'restoreParticipant', participantId: f.ada.id });
    vi.advanceTimersByTime(250);

    expect(outcome.ack).toEqual({ ok: true });
    expect(payloadsOf(f.host, 'participants')).toEqual([
      { count: 1, list: [{ id: f.ada.id, nickname: 'Ada', status: 'active' }] },
    ]);
    expect(payloadsOf(f.display, 'participants')).toEqual([
      { count: 1, list: [{ nickname: 'Ada' }] },
    ]);
    expect(
      f.sqlite.prepare('SELECT status, removed_at FROM participants WHERE id = ?').get(f.ada.id),
    ).toEqual({ status: 'active', removed_at: null });
  });

  it.each(['removeParticipant', 'restoreParticipant'] as const)(
    'a repeated %s has no effect',
    (cmd) => {
      const f = room();
      if (cmd === 'removeParticipant') f.run({ cmd, participantId: f.ada.id });
      vi.advanceTimersByTime(1000);
      f.host.events.length = 0;

      const outcome = f.run({ cmd, participantId: f.ada.id });
      vi.advanceTimersByTime(1000);

      expect(outcome.ack).toEqual({ ok: true });
      expect(f.host.events).toEqual([]);
    },
  );

  it.each(['removeParticipant', 'restoreParticipant'] as const)(
    '%s of an unknown id is invalid',
    (cmd) => {
      const f = room();

      const outcome = f.run({ cmd, participantId: '00000000-0000-4000-8000-000000000001' });

      expect(outcome.ack).toEqual({ ok: false, error: 'invalid_command' });
    },
  );
});

describe('ending', () => {
  it.each(['lobby', 'live'])('end in the %s stores, acks, then tells everyone', (status) => {
    const f = createRuntimeFixture();
    if (status === 'live') f.runtime.execute({ cmd: 'start' });
    const host = f.connectHost();
    host.events.length = 0;

    const outcome = f.runtime.execute({ cmd: 'end' });
    const beforeFinish = host.events.length;
    outcome.finish?.();

    expect(outcome.ack).toEqual({ ok: true });
    expect(beforeFinish).toBe(0);
    expect(host.events).toEqual([['ended', { reason: 'host' }]]);
    expect(host.disconnected).toBe(true);
    expect(
      f.sqlite
        .prepare('SELECT status, join_code, ended_reason, ended_at FROM sessions WHERE id = ?')
        .get(f.sessionId),
    ).toEqual({ status: 'ended', join_code: null, ended_reason: 'host', ended_at: Date.now() });
    expect(f.manager.get(f.sessionId)).toBeUndefined();
  });

  it('answers session_ended to a command after the end', () => {
    const f = room();
    f.runtime.end('host');

    const outcome = f.run({ cmd: 'next' });

    expect(outcome.ack).toEqual({ ok: false, error: 'session_ended' });
  });

  it('disconnects only the displays for a new display link', () => {
    const f = room();

    f.runtime.disconnectDisplays();

    expect(f.clients.map((client) => client.disconnected)).toEqual([false, true, false]);
    expect(f.display.events).toEqual([]);
  });

  it('sends nothing more to a client that left', () => {
    const f = room();
    f.runtime.leave(f.phone);

    f.run({ cmd: 'next' });

    expect(f.phone.events).toEqual([]);
  });
});
