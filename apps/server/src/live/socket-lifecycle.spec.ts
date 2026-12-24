import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  TRANSPORTS,
  createSession,
  registerSocketCleanup,
  type LiveServer,
  type LiveSession,
  type TestClient,
} from './socket-spec-support.js';

registerSocketCleanup();

const ENDED = { reason: 'host' };

interface List {
  count: number;
  list: Record<string, unknown>[];
}

/** A state change that reaches every role: what arrived before it has arrived. */
async function fence(host: TestClient, ...others: TestClient[]): Promise<void> {
  const before = [host, ...others].map((client) => client.all('state').length);
  await host.command({ cmd: 'setBlank', blank: true });
  for (const [index, client] of [host, ...others].entries()) {
    while (client.all('state').length <= (before[index] ?? 0)) await client.next('state');
  }
}

async function expectEnded(clients: TestClient[]): Promise<void> {
  await Promise.all(clients.map((client) => client.next('disconnect')));
  for (const client of clients) {
    expect(client.names().slice(-2)).toEqual(['ended', 'disconnect']);
    expect(client.all('ended')).toEqual([ENDED]);
    expect(client.all('disconnect')).toEqual(['io server disconnect']);
  }
}

describe('participant list (AC-12)', () => {
  it('sends a burst of joins at most once per 250 ms, ending with the full list', async () => {
    // Given
    const { t, session } = await createSession();
    const screen = await t.displayCookie(session);
    const host = await t.hostClient(session);
    const display = await t.connected(session, 'display', screen);
    host.clear();
    display.clear();
    const arrivals: number[] = [];
    host.socket.on('participants', () => arrivals.push(performance.now()));
    const listOfTen = async (client: TestClient): Promise<List> => {
      let list = await client.next<List>('participants');
      while (list.count < 10) list = await client.next<List>('participants');
      return list;
    };

    // When
    for (let index = 0; index < 10; index += 1) await t.join(session, `Person ${index}`);
    const last = await listOfTen(host);
    const shown = await listOfTen(display);
    const gaps = arrivals.slice(1).map((at, index) => at - (arrivals[index] ?? 0));

    // Then
    // The 250 ms window, with room for timer and delivery jitter.
    expect(gaps.filter((gap) => gap < 200)).toEqual([]);
    expect(shown).toEqual({
      count: 10,
      list: last.list.map(({ nickname }) => ({ nickname })),
    });
  });

  it('orders by joined_at, then id, whatever order the rows were written in', async () => {
    // Given
    const { t, session } = await createSession();
    const insert = t.sqlite.prepare(
      "INSERT INTO participants (id, session_id, nickname, nickname_key, token_hash, status, joined_at) VALUES (?, ?, ?, ?, ?, 'active', ?)",
    );
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    for (const [n, joinedAt] of [
      [3, 2000],
      [2, 2000],
      [9, 1000],
      [1, 2000],
    ] as const) {
      insert.run(id(n), session.id, `P${n}`, `p${n}`, `hash-${n}`, joinedAt);
    }

    // When
    const host = await t.hostClient(session);

    // Then
    const [list] = host.all<List>('participants');
    expect(list?.list.map((row) => row['id'])).toEqual([id(9), id(1), id(2), id(3)]);
    expect(list?.count).toBe(4);
  });

  it('gives an empty session an empty list', async () => {
    // Given
    const { t, session } = await createSession();

    // When
    const host = await t.hostClient(session);

    // Then
    expect(host.all('participants')).toEqual([{ count: 0, list: [] }]);
  });

  it('sends no list for a repeated or refused join or a reconnecting phone', async () => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);

    // When
    const repeated = await t.joinResponse(session, 'Ada', room.person.cookie);
    const taken = await t.joinResponse(session, 'Ada');
    room.phone.socket.disconnect();
    const again = await t.connected(session, 'participant', room.person.cookie);
    await fence(room.host, room.display, again);

    // Then
    expect([repeated.status, taken.status]).toEqual([200, 409]);
    expect(room.host.all('participants')).toEqual([]);
    expect(room.display.all('participants')).toEqual([]);
    expect(again.all('participants')).toEqual([]);
  });

  it('sends hosts and displays the new list after a removal and a restore', async () => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);
    const bob = await t.join(session, 'Bob');
    const other = await t.connected(session, 'participant', bob.cookie);
    await room.host.next('participants');
    await room.display.next('participants');

    // When
    await room.host.command({ cmd: 'removeParticipant', participantId: room.person.id });
    const hostList = await room.host.next<List>('participants');
    const displayList = await room.display.next<List>('participants');
    await room.host.command({ cmd: 'restoreParticipant', participantId: room.person.id });
    const hostRestored = await room.host.next<List>('participants');
    const displayRestored = await room.display.next<List>('participants');
    await fence(room.host, room.display, other);

    // Then
    expect(hostList).toEqual({
      count: 1,
      list: [
        { id: room.person.id, nickname: 'Ada', status: 'removed' },
        { id: bob.id, nickname: 'Bob', status: 'active' },
      ],
    });
    expect(displayList).toEqual({ count: 1, list: [{ nickname: 'Bob' }] });
    expect(hostRestored).toEqual({
      count: 2,
      list: [
        { id: room.person.id, nickname: 'Ada', status: 'active' },
        { id: bob.id, nickname: 'Bob', status: 'active' },
      ],
    });
    expect(displayRestored).toEqual({
      count: 2,
      list: [{ nickname: 'Ada' }, { nickname: 'Bob' }],
    });
    expect(other.all('participants')).toEqual([]);
  });
});

describe.each(TRANSPORTS)('end over %s (AC-13)', (transport) => {
  it.each([
    ['lobby', 'with the command'],
    ['live', 'with the command'],
    ['lobby', 'over HTTP'],
    ['live', 'over HTTP'],
  ])('ends a %s session %s for everyone', async (status, way) => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session, { transport });
    if (status === 'live') await room.host.command({ cmd: 'start' });
    const seq = t.storedState(session.id)['seq'];

    // When
    if (way === 'over HTTP') expect((await t.hostCall(session, 'end')).status).toBe(200);
    else expect(await room.host.command({ cmd: 'end' })).toEqual({ ok: true });
    await expectEnded(room.clients);

    // Then
    expect(t.row(session.id)).toMatchObject({
      status: 'ended',
      join_code: null,
      ended_reason: 'host',
      ended_at: expect.any(Number),
    });
    expect(t.storedState(session.id)['seq']).toBe(seq);
    expect(t.live.manager.get(session.id)).toBeUndefined();
    if (way === 'with the command') {
      expect(room.host.names().slice(-3)).toEqual(['ack', 'ended', 'disconnect']);
    }
    const again = t.openAs(session, 'participant', room.person.cookie, { transport });
    expect(await again.refusal()).toBe('session_ended');
  });
});

describe('ending twice (AC-13)', () => {
  it('sends no socket event for an ended session ended again over HTTP', async () => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session);
    await t.hostCall(session, 'end');
    await expectEnded(room.clients);
    const received = room.clients.map((client) => client.log.length);

    // When
    const again = await t.hostCall(session, 'end');

    // Then
    expect(again.status).toBe(200);
    expect(room.clients.map((client) => client.log.length)).toEqual(received);
    expect(t.entries('live_session_ended')).toHaveLength(1);
  });
});

describe.each(TRANSPORTS)('a new display link over %s (AC-14)', (transport) => {
  it('disconnects the old displays only', async () => {
    // Given
    const { t, session } = await createSession();
    const room = await t.room(session, { transport });
    const second = await t.connected(session, 'display', room.screen, { transport });

    // When
    expect((await t.hostCall(session, 'display-link')).status).toBe(200);
    await Promise.all([room.display.next('disconnect'), second.next('disconnect')]);
    await fence(room.host, room.phone);
    const stale = t.openAs(session, 'display', room.screen, { transport });

    // Then
    expect(room.display.names()).toEqual(['disconnect']);
    expect(await stale.refusal()).toBe('unauthorized');
    expect([room.host.socket.connected, room.phone.socket.connected]).toEqual([true, true]);
  });
});

describe('a refused display link (AC-14)', () => {
  it('keeps the displays connected', async () => {
    // Given
    const { t, host: user } = await createSession();
    const workspaceId = await t.organization(user);
    const admin = await t.signUp('admin@example.com', 'Admin');
    t.addMember(workspaceId, admin, 'admin');
    const session = await t.startSession(user, { workspaceId });
    const room = await t.room(session);

    // When
    const response = await t.hostCall(session, 'display-link', admin);
    await fence(room.host, room.display);

    // Then
    expect(response.status).toBe(403);
    expect(room.display.socket.connected).toBe(true);
  });
});

const deleteWorkspace = (
  t: LiveServer,
  session: LiveSession,
  confirmName: string,
): Promise<Response> =>
  t.request('DELETE', `/api/workspaces/${session.workspaceId}`, {
    cookie: session.host.cookie,
    body: { confirmName },
  });

describe.each(TRANSPORTS)('deletions over %s (AC-15)', (transport) => {
  it('ends every session of a deleted workspace and no other', async () => {
    // Given
    const { t, host: user, session: personal } = await createSession();
    const workspaceId = await t.organization(user, 'Doomed');
    const first = await t.startSession(user, { workspaceId });
    const second = await t.startSession(user, { workspaceId });
    const inFirst = await t.room(first, { transport });
    const inSecond = await t.hostClient(second, { transport });
    const elsewhere = await t.hostClient(personal, { transport });

    // When
    const response = await deleteWorkspace(t, first, 'Doomed');
    await expectEnded([...inFirst.clients, inSecond]);

    // Then
    expect(response.status).toBeLessThan(300);
    expect(t.live.manager.all().map((entry) => entry.sessionId)).toEqual([personal.id]);
    expect(await elsewhere.command({ cmd: 'start' })).toEqual({ ok: true });
  });

  it('ends every session hosted by a deleted account, also in a remaining workspace', async () => {
    // Given
    const { t, host: owner, session: unrelated } = await createSession();
    const workspaceId = await t.organization(owner);
    const leaving = await t.signUp('leaving@example.com', 'Leaving');
    t.addMember(workspaceId, leaving, 'editor');
    const own = await t.startSession(leaving);
    const shared = await t.startSession(leaving, { workspaceId });
    const inOwn = await t.room(own, { transport });
    const inShared = await t.room(shared, { transport });
    const kept = await t.hostClient(unrelated, { transport });

    // When
    const response = await t.deleteAccount(leaving);
    await expectEnded([...inOwn.clients, ...inShared.clients]);

    // Then
    expect(response.status).toBe(200);
    expect(t.row(shared.id)).toMatchObject({
      status: 'ended',
      join_code: null,
      ended_reason: 'host',
    });
    expect(t.live.manager.all().map((entry) => entry.sessionId)).toEqual([unrelated.id]);
    expect(await kept.command({ cmd: 'start' })).toEqual({ ok: true });
  });

  it('ends a session whose row is gone, and leaves other sessions working', async () => {
    // Given
    const { t, host: user, session } = await createSession();
    const other = await t.startSession(user);
    const room = await t.room(session, { transport });
    const elsewhere = await t.hostClient(other, { transport });
    t.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);

    // When
    const ack = await room.host.command({ cmd: 'start' });
    await expectEnded(room.clients);

    // Then
    expect(ack).toEqual({ ok: false, error: 'session_ended' });
    expect(t.live.manager.get(session.id)).toBeUndefined();
    expect(await elsewhere.command({ cmd: 'start' })).toEqual({ ok: true });
  });
});

describe('a refused deletion (AC-15)', () => {
  it('keeps the sessions of a workspace whose confirmation name is wrong', async () => {
    // Given
    const { t, host: user } = await createSession();
    const workspaceId = await t.organization(user, 'Kept');
    const session = await t.startSession(user, { workspaceId });
    const room = await t.room(session);

    // When
    const response = await deleteWorkspace(t, session, `wrong-${randomUUID()}`);
    await fence(...(room.clients as [TestClient, ...TestClient[]]));

    // Then
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(room.clients.flatMap((client) => client.all('ended'))).toEqual([]);
    expect(t.live.manager.get(session.id)).toBeDefined();
  });

  it('keeps the sessions of an account that may not be deleted', async () => {
    // Given
    const { t, host: user, session } = await createSession();
    const workspaceId = await t.organization(user);
    const member = await t.signUp('member@example.com', 'Member');
    t.addMember(workspaceId, member, 'editor');
    const room = await t.room(session);

    // When
    const response = await t.deleteAccount(user);
    await fence(...(room.clients as [TestClient, ...TestClient[]]));

    // Then
    expect(response.status).toBe(409);
    expect(room.clients.flatMap((client) => client.all('ended'))).toEqual([]);
    expect(t.row(session.id)?.status).toBe('lobby');
  });
});
