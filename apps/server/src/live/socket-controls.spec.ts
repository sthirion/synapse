import { randomUUID } from 'node:crypto';
import type { ControlCommand } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { SIGN_OUT_PATH } from '../test-support.js';
import {
  TRANSPORTS,
  answeringSlide,
  createSession,
  pastTimer,
  registerSocketCleanup,
  type HostUser,
  type LiveServer,
  type TestClient,
} from './socket-spec-support.js';

registerSocketCleanup();

const OK = { ok: true };
const refused = (error: string) => ({ ok: false, error });

const stateOf = (client: TestClient) => client.next<Record<string, unknown>>('state');

/** A session in an organization, hosted by an editor who is not its owner. */
async function editorHosted() {
  const { t, host: owner } = await createSession();
  const workspaceId = await t.organization(owner);
  const editor = await t.signUp('editor@example.com', 'Editor');
  t.addMember(workspaceId, editor, 'editor');
  const session = await t.startSession(editor, { workspaceId });
  return { t, owner, editor, workspaceId, session };
}

type Loss = (t: LiveServer, owner: HostUser, editor: HostUser, workspaceId: string) => unknown;

const LOSSES: [string, Loss][] = [
  [
    'lost session.run',
    async (t, owner, editor, workspaceId) =>
      expect(
        (
          await t.request('PATCH', `/api/workspaces/${workspaceId}/members/${editor.id}`, {
            cookie: owner.cookie,
            body: { role: 'viewer' },
          })
        ).status,
      ).toBe(200),
  ],
  [
    'left the workspace',
    async (t, _owner, editor, workspaceId) =>
      expect(
        (
          await t.request('POST', `/api/workspaces/${workspaceId}/leave`, {
            cookie: editor.cookie,
            body: {},
          })
        ).status,
      ).toBeLessThan(300),
  ],
  [
    'signed out',
    async (t, _owner, editor) =>
      expect(
        (await t.request('POST', SIGN_OUT_PATH, { cookie: editor.cookie, body: {} })).status,
      ).toBe(200),
  ],
  [
    'has an expired sign-in session',
    (t, _owner, editor) =>
      t.sqlite.prepare('UPDATE auth_sessions SET expires_at = 1 WHERE user_id = ?').run(editor.id),
  ],
];

describe.each(TRANSPORTS)('who may control, over %s (AC-6)', (transport) => {
  it.each(LOSSES)('answers a host who %s with forbidden, then disconnects', async (_n, lose) => {
    // Given
    const { t, owner, editor, workspaceId, session } = await editorHosted();
    const host = await t.hostClient(session, { transport });
    await lose(t, owner, editor, workspaceId);
    const before = t.row(session.id);
    host.clear();

    // When
    const ack = await host.command({ cmd: 'start' });
    await host.next('disconnect');

    // Then
    expect(ack).toEqual(refused('forbidden'));
    expect(host.names()).toEqual(['ack', 'disconnect']);
    expect(t.row(session.id)).toEqual(before);
  });
});

describe('who may control (AC-6)', () => {
  it.each(['participant', 'display'] as const)(
    'refuses a %s with forbidden and keeps them connected',
    async (role) => {
      // Given
      const { t, session } = await createSession();
      const room = await t.room(session);
      const client = role === 'display' ? room.display : room.phone;
      const before = t.row(session.id);

      // When
      const valid = await client.command({ cmd: 'start' });
      const invalid = await client.send('not-a-command');

      // Then
      expect([valid, invalid]).toEqual([refused('forbidden'), refused('forbidden')]);
      expect(client.socket.connected).toBe(true);
      expect(t.row(session.id)).toEqual(before);
    },
  );

  it.each([
    ['a string', 'next'],
    ['null', null],
    ['an unknown command', { cmd: 'explode' }],
    ['an extra field', { cmd: 'next', extra: true }],
    ['a negative index', { cmd: 'goTo', index: -1 }],
  ])('answers %s from the host with invalid_command', async (_name, payload) => {
    // Given
    const { t, session } = await createSession();
    const host = await t.hostClient(session);

    // When
    const ack = await host.send(payload);

    // Then
    expect(ack).toEqual(refused('invalid_command'));
    expect(host.socket.connected).toBe(true);
  });

  it('runs a command without an ack callback', async () => {
    // Given
    const { t, session } = await createSession();
    const host = await t.hostClient(session);
    host.clear();

    // When
    host.socket.emit('control', { cmd: 'start' });

    // Then
    expect(await host.next('state')).toMatchObject({ seq: 1, slideIndex: 0 });
  });

  it('answers session_ended when the manager no longer holds the session', async () => {
    // Given
    const { t, session } = await createSession();
    const host = await t.hostClient(session);
    t.live.manager.remove(session.id);

    // When
    const ack = await host.command({ cmd: 'start' });

    // Then
    expect(ack).toEqual(refused('session_ended'));
    expect(t.row(session.id)?.status).toBe('lobby');
  });

  it('answers session_ended when the row was ended behind the runtime', async () => {
    // Given
    const { t, session } = await createSession();
    const host = await t.hostClient(session);
    t.live.repository.end(session.id, new Date(), 'host');

    // When
    const ack = await host.command({ cmd: 'start' });

    // Then
    expect(ack).toEqual(refused('session_ended'));
  });
});

describe('start, navigate and order of a change (AC-7, AC-8)', () => {
  it('sends every role the same seq and serverNow, after the write and before the ack', async () => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);

    // When
    const ack = await room.host.command({ cmd: 'start' });
    const views = await Promise.all(room.clients.map(stateOf));

    // Then
    expect(ack).toEqual(OK);
    // The host also gets the counts of the new slide, after its state.
    expect(room.host.names()).toEqual(['state', 'counts', 'ack']);
    expect(views.map((view) => view['seq'])).toEqual([1, 1, 1]);
    expect(new Set(views.map((view) => view['serverNow'])).size).toBe(1);
    expect(t.row(session.id)?.status).toBe('live');
    expect(t.storedState(session.id)).toMatchObject({ seq: 1, slideIndex: 0 });
  });

  it('moves with next, prev and goTo and keeps slideStates for visited slides only', async () => {
    // Given
    const { t, session } = await createSession();
    const host = await t.hostClient(session);
    host.clear();

    // When
    const commands: ControlCommand[] = [
      { cmd: 'start' },
      { cmd: 'next' },
      { cmd: 'prev' },
      { cmd: 'goTo', index: 2 },
    ];
    for (const command of commands) expect(await host.command(command)).toEqual(OK);

    // Then
    const views = host.all('state');
    expect(views.map((view) => [view['seq'], view['slideIndex']])).toEqual([
      [1, 0],
      [2, 1],
      [3, 0],
      [4, 2],
    ]);
    const stored = t.storedState(session.id)['slideStates'] as Record<string, unknown>;
    const visited = views.slice(0, 2).map((view) => (view['slide'] as { id: string }).id);
    expect(Object.keys(stored).sort()).toEqual(visited.sort());
  });

  it.each<[string, ControlCommand[], ControlCommand]>([
    ['next in the lobby', [], { cmd: 'next' }],
    ['prev in the lobby', [], { cmd: 'prev' }],
    ['goTo in the lobby', [], { cmd: 'goTo', index: 0 }],
    ['closeAnswers in the lobby', [], { cmd: 'closeAnswers' }],
    ['revealResults in the lobby', [], { cmd: 'revealResults' }],
    ['goTo past the last slide', [{ cmd: 'start' }], { cmd: 'goTo', index: 3 }],
    ['closeAnswers on an idle slide', [{ cmd: 'start' }], { cmd: 'closeAnswers' }],
    ['revealResults on an idle slide', [{ cmd: 'start' }], { cmd: 'revealResults' }],
  ])('refuses %s with invalid_command', async (_name, before, command) => {
    // Given
    const { t, session } = await createSession();
    const host = await t.hostClient(session);
    for (const step of before) await host.command(step);
    const stored = t.row(session.id);
    host.clear();

    // When
    const ack = await host.command(command);

    // Then
    expect(ack).toEqual(refused('invalid_command'));
    expect(host.names()).toEqual(['ack']);
    expect(t.row(session.id)).toEqual(stored);
  });

  it.each<[string, ControlCommand[], ControlCommand]>([
    ['start when live', [], { cmd: 'start' }],
    ['prev on slide 0', [], { cmd: 'prev' }],
    ['goTo the current slide', [], { cmd: 'goTo', index: 0 }],
    ['next on the last slide', [{ cmd: 'goTo', index: 2 }], { cmd: 'next' }],
    ['the current banner value', [], { cmd: 'setBanner', visible: true }],
    ['the current blank value', [], { cmd: 'setBlank', blank: false }],
    ['the current lock value', [], { cmd: 'setJoinLocked', locked: false }],
  ])('answers %s with ok and sends nothing', async (_name, before, command) => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);
    for (const step of [{ cmd: 'start' } as const, ...before]) await room.host.command(step);
    const stored = t.row(session.id);
    const seq = t.storedState(session.id)['seq'] as number;
    for (const client of room.clients) {
      while ((await stateOf(client))['seq'] !== seq);
      client.clear();
    }

    // When
    const ack = await room.host.command(command);
    const unchanged = t.row(session.id);
    // The fence: the next change is the first thing anyone receives.
    await room.host.command({ cmd: 'setBlank', blank: true });
    const next = await Promise.all(room.clients.map(stateOf));

    // Then
    expect(ack).toEqual(OK);
    expect(unchanged).toEqual(stored);
    expect(next.map((view) => view['seq'])).toEqual(Array(3).fill(seq + 1));
    expect(room.clients.map((client) => client.all('state').length)).toEqual([1, 1, 1]);
  });

  it.each(['the write fails', 'the next view cannot be built'])(
    'leaves no trace and sends no ack when %s',
    async (failure) => {
      // Given
      const { t, session } = await createSession({
        slides: [
          { type: 'content', config: { title: 'a', body: '' } },
          failure === 'the write fails'
            ? { type: 'content', config: { title: 'b', body: '' } }
            : { type: 'broken' },
          { type: 'content', config: { title: 'c', body: '' } },
        ],
      });
      const room = await t.room(session);
      await room.host.command({ cmd: 'start' });
      await Promise.all(room.clients.map(stateOf));
      for (const client of room.clients) client.clear();
      const stored = t.row(session.id);
      const repair = failure === 'the write fails' ? t.failStateWrites(session.id) : () => {};
      let acked = false;

      // When
      room.host.socket.emit('control', { cmd: 'next' }, () => (acked = true));
      await t.logged('live_message_failed');
      const unchanged = t.row(session.id);
      repair();
      const ack = await room.host.command({ cmd: 'goTo', index: 2 });
      const views = await Promise.all(room.clients.map(stateOf));

      // Then
      expect(acked).toBe(false);
      expect(unchanged).toEqual(stored);
      expect(ack).toEqual(OK);
      expect(views.map((view) => [view['seq'], view['slideIndex']])).toEqual(Array(3).fill([2, 2]));
      expect(room.clients.map((client) => client.all('state').length)).toEqual([1, 1, 1]);
    },
  );
});

describe('phases and time limits (AC-9, AC-10)', () => {
  const quiz = (limitMs?: number) => [
    answeringSlide(limitMs),
    { type: 'content' as const, config: { title: 'b', body: '' } },
  ];

  it('goes open, closed, results and keeps results after leaving and returning', async () => {
    // Given
    const { t, session } = await createSession({ slides: quiz(60_000) });
    const host = await t.hostClient(session);
    host.clear();

    // When
    for (const cmd of [
      'start',
      'closeAnswers',
      'closeAnswers',
      'revealResults',
      'revealResults',
      'closeAnswers',
      'next',
      'prev',
    ] as const) {
      expect(await host.command({ cmd })).toEqual(OK);
    }

    // Then
    const views = host.all('state');
    expect(views.map((view) => view['phase'])).toEqual([
      'open',
      'closed',
      'results',
      'idle',
      'results',
    ]);
    expect(views.map((view) => view['deadline'] === null)).toEqual([false, true, true, true, true]);
  });

  it('closes the slide at its deadline as one change, without a command', async () => {
    // Given
    const { t, session } = await createSession({ slides: quiz(400) });
    const room = await t.room(session);

    // When
    await room.host.command({ cmd: 'start' });
    const open = await Promise.all(room.clients.map(stateOf));
    const closed = await Promise.all(room.clients.map(stateOf));

    // Then
    expect((open[0]?.['deadline'] as number) - (open[0]?.['serverNow'] as number)).toBe(400);
    expect(closed.map((view) => [view['seq'], view['phase'], view['deadline']])).toEqual(
      Array(3).fill([2, 'closed', null]),
    );
    expect(t.storedState(session.id)).toMatchObject({ seq: 2, phase: 'closed' });
  });

  it.each([
    ['before', 'open'],
    ['after', 'closed'],
  ])('returning %s the deadline gives %s in one change', async (moment, phase) => {
    // Given
    const { t, session } = await createSession({ slides: quiz(60_000) });
    t.freezeClock();
    const host = await t.hostClient(session);
    host.clear();
    await host.command({ cmd: 'start' });
    await host.command({ cmd: 'next' });
    t.advanceClock(moment === 'before' ? 10_000 : 61_000);
    const first = host.all('state')[0];
    host.clear();

    // When
    await host.command({ cmd: 'prev' });

    // Then
    expect(host.all('state')).toHaveLength(1);
    expect(host.all('state')[0]).toMatchObject({
      seq: 3,
      phase,
      deadline: moment === 'before' ? first?.['deadline'] : null,
    });
  });

  it('retries a failed close every second until the write works', async () => {
    // Given
    // Long enough for the failure to be installed before the slide can close.
    const { t, session } = await createSession({ slides: quiz(1000) });
    const host = await t.hostClient(session);
    host.clear();
    await host.command({ cmd: 'start' });
    host.clear();
    const repair = t.failStateWrites(session.id);

    // When
    await t.logged('live_deadline_failed', 2);
    const whileFailing = t.storedState(session.id)['phase'];
    const sentWhileFailing = host.all('state').length;
    repair();
    const closed = await host.next('state');

    // Then
    expect(whileFailing).toBe('open');
    expect(sentWhileFailing).toBe(0);
    expect(closed).toMatchObject({ seq: 2, phase: 'closed' });
  }, 15_000);

  it.each<ControlCommand>([{ cmd: 'revealResults' }, { cmd: 'next' }, { cmd: 'end' }])(
    'ignores the old deadline after $cmd',
    async (command) => {
      // Given
      const { t, session } = await createSession({ slides: quiz(300) });
      const host = await t.hostClient(session);
      await host.command({ cmd: 'start' });
      await host.command(command);
      const stored = t.row(session.id);
      host.clear();

      // When
      await pastTimer(500);

      // Then
      expect(t.row(session.id)).toEqual(stored);
      expect(host.all('state')).toEqual([]);
      expect(t.entries('live_deadline_failed')).toEqual([]);
    },
  );
});

describe('join lock, banner and blank (AC-11)', () => {
  it.each<[ControlCommand, string, boolean]>([
    [{ cmd: 'setJoinLocked', locked: true }, 'joinLocked', true],
    [{ cmd: 'setBanner', visible: false }, 'bannerVisible', false],
    [{ cmd: 'setBlank', blank: true }, 'blank', true],
  ])('sends $cmd to every role, in the lobby and after moving on', async (command, key, value) => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);

    // When
    await room.host.command(command);
    const lobby = await Promise.all(room.clients.map(stateOf));
    await room.host.command({ cmd: 'start' });
    await room.host.command({ cmd: 'next' });
    await Promise.all(room.clients.map(stateOf));
    const moved = await Promise.all(room.clients.map(stateOf));

    // Then
    expect([...lobby, ...moved].map((view) => view[key])).toEqual(Array(6).fill(value));
  });

  it('refuses new joins while locked and accepts them after unlocking', async () => {
    // Given
    const { t, session } = await createSession();
    const host = await t.hostClient(session);
    await host.command({ cmd: 'setJoinLocked', locked: true });

    // When
    const lookup = await t.request('GET', `/api/live/codes/${session.code}`);
    const locked = await t.joinResponse(session, 'Ada');
    await host.command({ cmd: 'setJoinLocked', locked: false });
    const open = await t.joinResponse(session, 'Ada');

    // Then
    expect(await lookup.json()).toMatchObject({ joinable: false, reason: 'locked' });
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({ error: { code: 'joining_locked' } });
    expect(open.status).toBe(201);
  });
});

describe.each(TRANSPORTS)('remove and restore over %s (AC-11)', (transport) => {
  it('tells every tab, then lets them back into a full, locked session', async () => {
    // Given
    const { t, session } = await createSession({ maxParticipants: 2 });
    const room = await t.room(session, { transport });
    const second = await t.connected(session, 'participant', room.person.cookie, { transport });
    const bob = await t.join(session, 'Bob');
    const other = await t.connected(session, 'participant', bob.cookie, { transport });
    const full = await t.joinResponse(session, 'Cy');
    for (const client of [second, other, room.phone]) client.clear();
    const seq = t.storedState(session.id)['seq'];
    const participantRow = () =>
      t.sqlite
        .prepare('SELECT status, removed_at FROM participants WHERE id = ?')
        .get(room.person.id);
    const participantId = room.person.id;

    // When
    const removed = await room.host.command({ cmd: 'removeParticipant', participantId });
    await Promise.all([second.next('disconnect'), room.phone.next('disconnect')]);
    const whileRemoved = participantRow();
    const again = await room.host.command({ cmd: 'removeParticipant', participantId });
    const seqAfterRemoval = t.storedState(session.id)['seq'];
    const untouched = [...other.log];
    // Someone else takes the free place, then the host locks joining.
    await t.join(session, 'Cy');
    await room.host.command({ cmd: 'setJoinLocked', locked: true });
    await stateOf(other);
    const restored = await room.host.command({ cmd: 'restoreParticipant', participantId });
    const twice = await room.host.command({ cmd: 'restoreParticipant', participantId });
    const back = await t.connected(session, 'participant', room.person.cookie, { transport });

    // Then
    expect(await full.json()).toMatchObject({ error: { code: 'session_full' } });
    expect([removed, again, restored, twice]).toEqual(Array(4).fill(OK));
    expect(seqAfterRemoval).toBe(seq);
    expect(untouched).toEqual([]);
    for (const tab of [room.phone, second]) {
      expect(tab.names()).toEqual(['removed', 'disconnect']);
      expect(tab.all('removed')).toEqual([{}]);
    }
    expect(whileRemoved).toMatchObject({ status: 'removed', removed_at: expect.any(Number) });
    expect(participantRow()).toEqual({ status: 'active', removed_at: null });
    expect(back.all('state')[0]).toMatchObject({ joinLocked: true });
    expect(other.socket.connected).toBe(true);
    expect(other.names()).toEqual(['state']);
  });

  it.each(['removeParticipant', 'restoreParticipant'] as const)(
    'refuses %s for an unknown id and for a participant of another session',
    async (cmd) => {
      // Given
      const { t, host: user, session } = await createSession();
      const elsewhere = await t.startSession(user);
      const stranger = await t.join(elsewhere, 'Eve');
      if (cmd === 'restoreParticipant') {
        t.sqlite
          .prepare("UPDATE participants SET status = 'removed' WHERE id = ?")
          .run(stranger.id);
      }
      const rows = () => t.sqlite.prepare('SELECT * FROM participants').all();
      const before = rows();
      const host = await t.hostClient(session, { transport });

      // When
      const foreign = await host.command({ cmd, participantId: stranger.id });
      const unknown = await host.command({ cmd, participantId: randomUUID() });

      // Then
      expect([foreign, unknown]).toEqual(Array(2).fill(refused('invalid_command')));
      expect(rows()).toEqual(before);
    },
  );
});
