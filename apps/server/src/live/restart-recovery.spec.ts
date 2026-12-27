import { Server as NetServer } from 'node:net';
import { createSlideRegistry, type SlideAggregator, type SlideRegistry } from '@synapse/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  answeringType,
  countingAggregator,
  fixtureDefinitions,
  type FixtureResponse,
} from '../../test/fixtures/slide-types.js';
import {
  createWorld,
  registerRestartCleanup,
  withoutClock,
  type World,
} from './restart-spec-support.js';
import { OK, slide, until } from './socket-responses-spec-support.js';
import {
  TRANSPORTS,
  type LiveSession,
  type TestClient,
  type Transport,
} from './socket-spec-support.js';
import { SessionRuntime } from './session-runtime.js';

registerRestartCleanup();
vi.setConfig({ testTimeout: 60_000 });

interface State {
  status: string;
  phase: string;
  seq: number;
  deadline: number | null;
  slide: { id: string; config?: { title?: string } } | null;
  me: { response: unknown };
}

/** The fixture types with one of them replaced. */
function registryWith(replacement: ReturnType<typeof answeringType>): SlideRegistry {
  return createSlideRegistry(
    fixtureDefinitions.map((definition) =>
      definition.type === replacement.type ? replacement : definition,
    ),
  );
}

/** A started session on its first slide, with a host connected and these participants joined. */
async function liveSession(
  w: World,
  slides = [slide('answering'), slide('answering')],
  names = ['Ada'],
) {
  await w.start();
  const user = await w.signUp();
  const session = await w.startSession(user, slides);
  const people = [];
  for (const name of names) people.push(await w.join(session, name));
  const host = await w.connected(session, 'host', user.cookie);
  expect(await host.command({ cmd: 'start' })).toEqual(OK);
  return { user, session, people, host, slideId: currentSlideId(host) };
}

const currentSlideId = (host: TestClient): string =>
  host.all<State>('state').at(-1)?.slide?.id ?? '';

async function answer(
  w: World,
  session: LiveSession,
  cookie: string,
  slideId: string,
  choice: number,
): Promise<void> {
  const phone = await w.connected(session, 'participant', cookie);
  expect(await phone.respond(slideId, { choice })).toEqual(OK);
  phone.socket.close();
}

/** What each role is sent when it connects now. */
async function viewsOf(
  w: World,
  session: LiveSession,
  cookies: { host: string; display: string; ada: string; grace: string },
  transport: Transport,
) {
  const host = await w.connected(session, 'host', cookies.host, transport);
  const display = await w.connected(session, 'display', cookies.display, transport);
  const ada = await w.connected(session, 'participant', cookies.ada, transport);
  const grace = await w.connected(session, 'participant', cookies.grace, transport);
  const counts = await host.next('counts');
  const hostResults = await host.next('results');
  const displayResults = await display.next('results');
  const [adaFeedback, adaResults] = [await ada.next('feedback'), await ada.next('results')];
  const graceFeedback = await grace.next('feedback');
  const state = (client: TestClient) => withoutClock(client.all('state')[0] ?? {});
  const views = {
    states: [state(host), state(display), state(ada), state(grace)],
    participants: [host.all('participants')[0], display.all('participants')[0]],
    counts,
    results: [hostResults, displayResults, adaResults],
    feedback: [adaFeedback, graceFeedback],
  };
  for (const client of [host, display, ada, grace]) client.socket.close();
  return views;
}

describe('a restart on the same database (AC-4)', () => {
  it.each(TRANSPORTS)(
    'gives every role over %s the stored state, flags, counts, results and feedback',
    async (transport) => {
      // Given: non-default joinLocked, bannerVisible, blank and a slide showing its results
      const w = createWorld();
      const live = await liveSession(w, [slide('graded', 600_000)], ['Ada', 'Grace', 'Alan']);
      const { session, host, slideId, user } = live;
      const [ada, grace, alan] = live.people as [
        (typeof live.people)[number],
        (typeof live.people)[number],
        (typeof live.people)[number],
      ];
      const link = await w.displayLink(session);
      await answer(w, session, ada.cookie, slideId, 1);
      await answer(w, session, grace.cookie, slideId, 2);
      await answer(w, session, alan.cookie, slideId, 2);
      for (const command of [
        { cmd: 'removeParticipant', participantId: alan.id },
        { cmd: 'revealResults' },
        { cmd: 'setJoinLocked', locked: true },
        { cmd: 'setBanner', visible: false },
        { cmd: 'setBlank', blank: true },
      ] as const) {
        expect(await host.command(command)).toEqual(OK);
      }
      host.socket.close();
      const cookies = {
        host: user.cookie,
        display: link.cookie,
        ada: ada.cookie,
        grace: grace.cookie,
      };
      const before = await viewsOf(w, session, cookies, transport);
      const stored = w.storedState(session.id);

      // When
      await w.stop();
      await w.start();
      const after = await viewsOf(w, session, cookies, transport);

      // Then
      expect(after).toEqual(before);
      expect(w.storedState(session.id)).toEqual(stored);
      expect(stored).toMatchObject({
        phase: 'results',
        joinLocked: true,
        bannerVisible: false,
        blank: true,
      });
      expect(after.states[2]).toMatchObject({ me: { response: { choice: 1 } } });
      expect(after.results[0]).toEqual({
        slideId,
        results: { votes: { 1: 1, 2: 1 }, total: 2 },
      });

      // And the removed participant stays out until restored, with their answer
      const refused = w.open(session, 'participant', alan.cookie, transport);
      expect(await refused.refusal()).toBe('participant_removed');
      const again = await w.connected(session, 'host', user.cookie, transport);
      expect(await again.command({ cmd: 'restoreParticipant', participantId: alan.id })).toEqual(
        OK,
      );
      await until<{ results: { total: number } }>(
        again,
        'results',
        (message) => message.results.total === 3,
      );
      // And the code, the display link and the commands work as before
      expect(await again.command({ cmd: 'setJoinLocked', locked: false })).toEqual(OK);
      await w.join(session, 'Edsger');
      const exchange = await w.request('POST', '/api/live/display', {
        body: { token: link.token },
      });
      expect(exchange.status).toBe(200);
      expect(await again.command({ cmd: 'revealResults' })).toEqual(OK);
      expect(w.entries('live_restore_failed')).toEqual([]);
    },
  );

  it('returns to a slide visited before the restart in its stored phase and deadline', async () => {
    // Given
    const w = createWorld();
    const { session, host, user } = await liveSession(w, [
      slide('answering', 600_000),
      slide('answering'),
    ]);
    const { deadline } = w.storedState(session.id);
    expect(await host.command({ cmd: 'revealResults' })).toEqual(OK);
    expect(await host.command({ cmd: 'next' })).toEqual(OK);

    // When
    await w.stop();
    await w.start();
    const back = await w.connected(session, 'host', user.cookie);
    expect(await back.command({ cmd: 'prev' })).toEqual(OK);

    // Then
    const state = back.all<State>('state').at(-1);
    expect(state).toMatchObject({ phase: 'results' });
    expect(deadline).not.toBeNull();
    expect(state?.deadline).toBeNull();
    expect(w.storedState(session.id)['slideIndex']).toBe(0);
  });

  it('restores before the port opens, so the first client is not told unavailable', async () => {
    // Given
    const w = createWorld();
    const { session, user } = await liveSession(w);
    await w.stop();
    const order: string[] = [];
    const listen = NetServer.prototype.listen;
    const restore = SessionRuntime.prototype.restore;
    vi.spyOn(NetServer.prototype, 'listen').mockImplementation(function (
      this: NetServer,
      ...args: unknown[]
    ) {
      // The free-port probe listens too; only the HTTP server counts.
      if ('closeAllConnections' in this) order.push('listen');
      return (listen as (...all: unknown[]) => NetServer).apply(this, args);
    });
    vi.spyOn(SessionRuntime.prototype, 'restore').mockImplementation(function (
      this: SessionRuntime,
    ) {
      order.push('restore');
      restore.call(this);
    });

    // When
    await w.start();
    const client = w.open(session, 'host', user.cookie);
    await client.next('state');

    // Then
    expect(order).toEqual(['restore', 'listen']);
    expect(client.names()).not.toContain('connect_error');
    const messages = w.entries().map((entry) => entry['msg']);
    expect(messages.lastIndexOf('live_sessions_restored')).toBeLessThan(
      messages.lastIndexOf('server_started'),
    );
  });

  it('leaves an ended session as it is', async () => {
    // Given
    const w = createWorld();
    const { session, host, user } = await liveSession(w);
    expect(await host.command({ cmd: 'end' })).toEqual(OK);
    const ended = w.row(session.id);

    // When
    await w.stop();
    await w.start();

    // Then
    const client = w.open(session, 'host', user.cookie);
    expect(await client.refusal()).toBe('session_ended');
    expect(w.row(session.id)).toEqual(ended);
    expect(w.entries('live_sessions_restored')).toEqual([]);
  });

  it('adds stored answers in the order of submitted_at, then id', async () => {
    // Given: an aggregator that keeps the order it is fed in
    const ordered = (): SlideAggregator<FixtureResponse, unknown> => {
      const choices: number[] = [];
      return {
        add: (_participant, { choice }) => void choices.push(choice),
        remove: () => {},
        results: () => ({ choices: [...choices] }),
      };
    };
    const registry = registryWith(answeringType('answering', { createAggregator: ordered }));
    const w = createWorld();
    const live = await liveSession(w, undefined, ['Ada', 'Grace', 'Alan']);
    const { session, slideId, user } = live;
    for (const [index, person] of live.people.entries()) {
      await answer(w, session, person.cookie, slideId, index + 1);
    }
    await w.stop();
    const set = w.sqlite().prepare('UPDATE responses SET id = ?, submitted_at = ? WHERE id = ?');
    const ids = w
      .sqlite()
      .prepare("SELECT id FROM responses ORDER BY json_extract(payload, '$.choice')");
    const [first, second, third] = ids.pluck().all() as [string, string, string];
    // Choice 3 is the oldest; 2 and 1 share a time and their ids put 2 first.
    set.run('c', 1000, third);
    set.run('b', 2000, first);
    set.run('a', 2000, second);

    // When
    await w.start({ slideRegistry: registry });
    const host = await w.connected(session, 'host', user.cookie);

    // Then
    expect(await host.next('results')).toEqual({ slideId, results: { choices: [3, 2, 1] } });
  });
});

describe('time that passed while the server was down (AC-5)', () => {
  it('has stored the closed phase, one seq higher, when the port opens', async () => {
    // Given
    const w = createWorld();
    const live = await liveSession(w, [slide('answering', 600_000)]);
    const { session, slideId } = live;
    const [ada] = live.people as [(typeof live.people)[number]];
    await w.stop();
    const stored = w.storedState(session.id);
    w.setState(session.id, { ...stored, deadline: Date.now() - 1 });
    let atListen: Record<string, unknown> | undefined;
    const listen = NetServer.prototype.listen;
    vi.spyOn(NetServer.prototype, 'listen').mockImplementation(function (
      this: NetServer,
      ...args: unknown[]
    ) {
      if ('closeAllConnections' in this) atListen = w.storedState(session.id);
      return (listen as (...all: unknown[]) => NetServer).apply(this, args);
    });

    // When
    await w.start();
    const phone = await w.connected(session, 'participant', ada.cookie);
    const ack = await phone.respond(slideId, { choice: 1 });

    // Then
    expect(atListen).toMatchObject({
      phase: 'closed',
      deadline: null,
      seq: Number(stored['seq']) + 1,
    });
    expect(ack).toEqual({ ok: false, error: 'answers_closed' });
  });

  it('keeps a deadline that has not passed and closes the answers at exactly that time', async () => {
    // Given: a frozen clock, so the deadline cannot pass on a slow runner
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = createWorld();
    const { session, user } = await liveSession(w, [slide('answering', 3_600_000)]);
    const stored = w.storedState(session.id);
    const deadline = Number(stored['deadline']);
    await w.stop();
    vi.setSystemTime(deadline - 1_234_567);
    const timers = vi.spyOn(globalThis, 'setTimeout');

    // When
    await w.start();
    const armed = timers.mock.calls.filter(([, ms]) => ms === 1_234_567);
    const host = await w.connected(session, 'host', user.cookie);

    // Then
    expect(armed).toHaveLength(1);
    expect(host.all<State>('state')[0]).toMatchObject({ phase: 'open', deadline });
    expect(w.storedState(session.id)).toEqual(stored);

    // When the deadline is reached
    vi.setSystemTime(deadline);
    (armed[0]?.[0] as () => void)();

    // Then
    await until<State>(host, 'state', (state) => state.phase === 'closed');
    expect(w.storedState(session.id)).toMatchObject({ phase: 'closed', deadline: null });
  });

  it('ends a session that is 8 hours old instead of restoring it', async () => {
    // Given
    const w = createWorld();
    const { session, user } = await liveSession(w);
    await w.stop();
    w.sqlite()
      .prepare('UPDATE sessions SET started_at = ? WHERE id = ?')
      .run(Date.now() - 8 * 3_600_000, session.id);
    const from = Date.now();

    // When
    await w.start();
    const client = w.open(session, 'host', user.cookie);

    // Then
    expect(await client.refusal()).toBe('session_ended');
    const row = w.row(session.id);
    expect(row).toMatchObject({ status: 'ended', ended_reason: 'max_duration', join_code: null });
    expect(row?.ended_at).toBeGreaterThanOrEqual(from);
    expect(row?.ended_at).toBeLessThanOrEqual(Date.now());
    expect(w.entries('live_sessions_restored').at(-1)).toMatchObject({ restored: 0, ended: 1 });
  });

  it('starts although that ending cannot be written, and ends it at the next check', async () => {
    // Given
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const w = createWorld();
    const { session, user } = await liveSession(w);
    await w.stop();
    w.sqlite()
      .prepare('UPDATE sessions SET started_at = ? WHERE id = ?')
      .run(Date.now() - 9 * 3_600_000, session.id);
    const repair = w.failWrites('status');

    // When
    await w.start();
    const client = w.open(session, 'host', user.cookie);

    // Then
    expect(await client.refusal()).toBe('unavailable');
    expect(w.entries('live_restore_failed')).toEqual([
      expect.objectContaining({ level: 'error', sessionId: session.id }),
    ]);
    expect(w.row(session.id)?.status).toBe('live');

    // When the write works again
    repair();
    vi.advanceTimersByTime(60_000);

    // Then
    expect(w.row(session.id)).toMatchObject({ status: 'ended', ended_reason: 'max_duration' });
  });

  it('gives the host 30 minutes from the restore after a 45-minute stop', async () => {
    // Given
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const w = createWorld();
    const { session } = await liveSession(w);
    await w.stop();
    vi.setSystemTime(Date.now() + 45 * 60_000);

    // When
    await w.start();
    vi.advanceTimersByTime(29 * 60_000);

    // Then
    expect(w.row(session.id)?.status).toBe('live');
    vi.advanceTimersByTime(60_000);
    expect(w.row(session.id)).toMatchObject({ status: 'ended', ended_reason: 'host_absent' });
  });

  it('starts although the closed phase cannot be written, and writes it a second later', async () => {
    // Given
    const w = createWorld();
    const live = await liveSession(w, [slide('answering', 600_000)]);
    const { session, slideId } = live;
    const [ada] = live.people as [(typeof live.people)[number]];
    await w.stop();
    w.setState(session.id, { ...w.storedState(session.id), deadline: Date.now() - 1 });
    const repair = w.failWrites('state');

    // When
    await w.start();
    const phone = await w.connected(session, 'participant', ada.cookie);
    const ack = await phone.respond(slideId, { choice: 1 });

    // Then
    expect(ack).toEqual({ ok: false, error: 'answers_closed' });
    expect(w.storedState(session.id)['phase']).toBe('open');
    repair();
    await until<State>(phone, 'state', (state) => state.phase === 'closed');
    expect(w.storedState(session.id)['phase']).toBe('closed');
  });
});

describe('sessions that cannot be restored (AC-6)', () => {
  const column = (name: 'state' | 'content_snapshot', expression: string) => ({
    sql: `UPDATE sessions SET ${name} = ${expression} WHERE id = ?`,
  });

  it.each([
    ['a state that is not JSON', column('state', "'marker-not-json'")],
    ['a state that fails its schema', column('state', "json_set(state, '$.seq', 'marker-seq')")],
    ['a content snapshot that is not JSON', column('content_snapshot', "'marker-not-json'")],
    [
      'a content snapshot that fails its schema',
      column('content_snapshot', "json_set(content_snapshot, '$.slides', 'marker-slides')"),
    ],
    [
      'an unknown slide type',
      column('content_snapshot', "json_set(content_snapshot, '$.slides[0].type', 'marker-type')"),
    ],
    [
      'a config version newer than the server’s',
      column('content_snapshot', "json_set(content_snapshot, '$.slides[0].configVersion', 2)"),
    ],
  ])('skips a session with %s and restores the other one', async (_name, { sql }) => {
    // Given
    const w = createWorld();
    const { session: good, user } = await liveSession(w);
    const broken = await w.startSession(user, [slide('answering')]);
    const person = await w.join(broken, 'Grace');
    await w.stop();
    w.sqlite().prepare(sql).run(broken.id);

    // When
    await w.start();

    // Then
    await w.connected(good, 'host', user.cookie);
    const client = w.open(broken, 'participant', person.cookie);
    expect(await client.refusal()).toBe('unavailable');
    expect(w.entries('live_restore_failed')).toEqual([
      expect.objectContaining({ level: 'error', sessionId: broken.id }),
    ]);
    expect(w.entries('live_sessions_restored').at(-1)).toMatchObject({ restored: 1, failed: 1 });
    expect(w.lines.join('')).not.toContain('marker-');
    expect((await w.hostCall(broken, 'end')).status).toBe(200);
    expect(w.row(broken.id)?.status).toBe('ended');
  });

  it('upgrades an older slide config in memory only', async () => {
    // Given
    const upgraded = registryWith({
      ...answeringType('answering'),
      configVersion: 2,
      migrateConfig: (_from: number, config: unknown) => ({
        ...(config as object),
        title: 'Upgraded title',
      }),
    } as ReturnType<typeof answeringType>);
    const w = createWorld();
    const { session, user } = await liveSession(w);
    const snapshot = w.row(session.id)?.content_snapshot;
    await w.stop();

    // When
    await w.start({ slideRegistry: upgraded });
    const host = await w.connected(session, 'host', user.cookie);

    // Then
    expect(host.all<State>('state')[0]?.slide?.config?.title).toBe('Upgraded title');
    expect(w.row(session.id)?.content_snapshot).toBe(snapshot);
  });

  it('leaves out only the answer that makes the aggregator throw', async () => {
    // Given
    const picky = (): SlideAggregator<FixtureResponse, unknown> => {
      const counting = countingAggregator();
      return {
        add: (participantId, response) => {
          if (response.choice === 13) throw new Error('marker-aggregator');
          counting.add(participantId, response);
        },
        remove: (participantId) => counting.remove(participantId),
        results: () => counting.results(),
      };
    };
    const registry = registryWith(answeringType('answering', { createAggregator: picky }));
    const w = createWorld();
    const live = await liveSession(w, undefined, ['Ada', 'Grace', 'Alan']);
    const { session, slideId, user } = live;
    for (const [index, choice] of [1, 13, 2].entries()) {
      await answer(w, session, live.people[index]?.cookie ?? '', slideId, choice);
    }
    await w.stop();

    // When
    await w.start({ slideRegistry: registry });
    const host = await w.connected(session, 'host', user.cookie);

    // Then
    expect(await host.next('results')).toEqual({
      slideId,
      results: { votes: { 1: 1, 2: 1 }, total: 2 },
    });
    expect(w.entries('live_aggregator_failed')).toEqual([
      expect.objectContaining({ level: 'error', sessionId: session.id }),
    ]);
    expect(w.lines.join('')).not.toContain('marker-aggregator');
  });
});

describe('deletions after a restore (AC-10)', () => {
  it.each(['workspace', 'host account'] as const)(
    'ends a restored session when its %s is deleted, and no timer writes to it later',
    async (deleted) => {
      // Given
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
      const w = createWorld();
      await w.start();
      const owner = await w.signUp();
      const workspaceId = await w.organization(owner, 'Doomed');
      const leaving = await w.signUp('leaving@example.com', 'Leaving');
      w.addMember(workspaceId, leaving.id, 'editor');
      const session = await w.startSession(leaving, [slide('answering', 600_000)], { workspaceId });
      const person = await w.join(session, 'Ada');
      await w.stop();
      await w.start();
      const host = await w.connected(session, 'host', leaving.cookie);
      expect(await host.command({ cmd: 'start' })).toEqual(OK);
      const phone = await w.connected(session, 'participant', person.cookie);

      // When
      const response =
        deleted === 'workspace'
          ? await w.request('DELETE', `/api/workspaces/${workspaceId}`, {
              cookie: owner.cookie,
              body: { confirmName: 'Doomed' },
            })
          : await w.deleteAccount(leaving);

      // Then
      expect(response.status).toBeLessThan(300);
      for (const client of [host, phone]) {
        expect(await client.next('ended')).toEqual({ reason: 'host' });
        await client.next('disconnect');
      }
      const row = w.row(session.id);
      const logged = w.lines.length;
      vi.advanceTimersByTime(9 * 3_600_000);
      expect(w.row(session.id)).toEqual(row);
      expect(w.lines.slice(logged)).toEqual([]);
    },
  );

  it('ends a restored session without a host account after 30 minutes', async () => {
    // Given
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const w = createWorld();
    const { session } = await liveSession(w);
    await w.stop();
    w.sqlite().prepare('UPDATE sessions SET host_user_id = NULL WHERE id = ?').run(session.id);

    // When
    await w.start();
    vi.advanceTimersByTime(30 * 60_000);

    // Then
    expect(w.row(session.id)).toMatchObject({ status: 'ended', ended_reason: 'host_absent' });
  });

  it('logs only events, ids, reasons, counts and durations', async () => {
    // Given: a marker in every private value, one session to restore and one that is invalid
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const w = createWorld();
    await w.start();
    const user = await w.signUp();
    const quiz = {
      type: 'graded' as const,
      config: { title: 'marker-slide', correct: 1, secret: 'marker-secret' },
      notes: 'marker-notes',
    };
    const session = await w.startSession(user, [quiz], { title: 'marker-title' });
    const broken = await w.startSession(user, [quiz], { title: 'marker-title-two' });
    const person = await w.join(session, 'marker-nick');
    const link = await w.displayLink(session);
    const host = await w.connected(session, 'host', user.cookie);
    expect(await host.command({ cmd: 'start' })).toEqual(OK);
    const phone = await w.connected(session, 'participant', person.cookie);
    await phone.respond(currentSlideId(host), { choice: 1, text: 'marker-answer' });
    w.sqlite().prepare("UPDATE sessions SET state = 'marker-state' WHERE id = ?").run(broken.id);
    const from = w.lines.length;

    // When: stop, restore, automatic ending, stop
    await w.stop();
    await w.start();
    vi.advanceTimersByTime(30 * 60_000);
    await w.stop();

    // Then
    const text = w.lines.slice(from).join('');
    const secrets = [
      'marker-',
      session.code,
      broken.code,
      link.token,
      person.cookie.split('=')[1] ?? person.cookie,
      user.cookie.split('=')[1] ?? user.cookie,
      user.name,
      user.email,
      '198.51.',
    ];
    expect(secrets.filter((secret) => text.includes(secret))).toEqual([]);
    const story = w
      .entries()
      .slice(from)
      .filter((entry) =>
        /^live_(session_ended|sessions_restored|restore_failed)/.test(String(entry['msg'])),
      );
    expect(new Set(story.map((entry) => entry['msg'])).size).toBe(3);
    const allowed = [
      'time',
      'level',
      'msg',
      'sessionId',
      'reason',
      'restored',
      'ended',
      'failed',
      'durationMs',
    ];
    expect(
      story.flatMap((entry) => Object.keys(entry)).filter((key) => !allowed.includes(key)),
    ).toEqual([]);
  });
});
