import { describe, expect, it, vi } from 'vitest';
import { SIGN_OUT_PATH } from '../test-support.js';
import { createWorld, registerRestartCleanup, type World } from './restart-spec-support.js';
import { SessionManager } from './session-manager.js';
import { SessionRuntime } from './session-runtime.js';
import { OK, slide } from './socket-responses-spec-support.js';
import type { HostUser, LiveSession, TestClient } from './socket-spec-support.js';

registerRestartCleanup();
vi.setConfig({ testTimeout: 60_000 });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The real server with its real check interval. The clock is frozen, so only
 * `advanceTimersByTime` moves it, and every boundary is exact on any runner.
 */
async function running({ organization = false } = {}) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const w = createWorld();
  await w.start();
  const user = await w.signUp();
  let workspaceId = user.workspaceId;
  let hosting: HostUser = user;
  if (organization) {
    workspaceId = await w.organization(user);
    hosting = await w.signUp('second@example.com', 'Second');
    w.addMember(workspaceId, hosting.id, 'editor');
  }
  const session = await w.startSession(hosting, [slide('answering')], { workspaceId });
  return { w, user: hosting, owner: user, session, workspaceId };
}

/**
 * Closes a host socket and resolves once the server counts the hosts that stay. An event, because
 * `vi.waitFor` moves the fake clock while it polls.
 */
async function leave(host: TestClient): Promise<number> {
  const real = SessionManager.prototype.hostsChanged;
  let counted: (count: number) => void = () => {};
  const stayed = new Promise<number>((resolve) => {
    counted = resolve;
  });
  const changed = vi.spyOn(SessionManager.prototype, 'hostsChanged').mockImplementation(function (
    this: SessionManager,
    sessionId,
    count,
  ) {
    real.call(this, sessionId, count);
    counted(count);
  });
  host.socket.close();
  const count = await stayed;
  changed.mockRestore();
  return count;
}

const endedReason = (w: World, session: LiveSession): string | null | undefined =>
  w.row(session.id)?.ended_reason;

describe('no host for 30 minutes (AC-1, AC-3)', () => {
  it.each(['lobby', 'live'])(
    'ends a session in status %s after 30 minutes and closes it for everyone',
    async (status) => {
      // Given
      const { w, user, session, workspaceId } = await running();
      const person = await w.join(session, 'Ada');
      const link = await w.displayLink(session);
      const host = await w.connected(session, 'host', user.cookie);
      if (status === 'live') expect(await host.command({ cmd: 'start' })).toEqual(OK);
      const audience = [
        await w.connected(session, 'display', link.cookie),
        await w.connected(session, 'participant', person.cookie),
      ];
      expect(await leave(host)).toBe(0);

      // When
      vi.advanceTimersByTime(29 * MINUTE);
      const before = w.row(session.id)?.status;
      vi.advanceTimersByTime(MINUTE);

      // Then
      expect(before).toBe(status);
      expect(endedReason(w, session)).toBe('host_absent');
      for (const client of audience) {
        expect(await client.next('ended')).toEqual({ reason: 'host_absent' });
        await client.next('disconnect');
      }
      const lookup = await w.request('GET', `/api/live/codes/${session.code}`);
      const join = await w.request('POST', '/api/live/join', {
        body: { code: session.code, nickname: 'Grace' },
      });
      for (const response of [lookup, join]) {
        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ error: { code: 'session_not_found' } });
      }
      const late = w.open(session, 'participant', person.cookie);
      expect(await late.refusal()).toBe('session_ended');
      const read = await w.request('GET', `/api/workspaces/${workspaceId}/sessions/${session.id}`, {
        cookie: user.cookie,
      });
      expect(await read.json()).toMatchObject({ session: { status: 'ended' } });
      await w.launchSession(user, workspaceId, session.presentationId);
    },
  );

  it('ends a session whose host never connected', async () => {
    // Given
    const { w, session } = await running();

    // When
    vi.advanceTimersByTime(29 * MINUTE);
    const before = w.row(session.id)?.status;
    vi.advanceTimersByTime(MINUTE);

    // Then
    expect(before).toBe('lobby');
    expect(endedReason(w, session)).toBe('host_absent');
  });

  it('keeps a session while a second host socket stays', async () => {
    // Given
    const { w, user, session } = await running();
    const first = await w.connected(session, 'host', user.cookie);
    await w.connected(session, 'host', user.cookie);
    expect(await leave(first)).toBe(1);

    // When
    vi.advanceTimersByTime(31 * MINUTE);

    // Then
    expect(w.row(session.id)?.status).toBe('lobby');
  });

  it('gives a returning host a full 30 minutes again', async () => {
    // Given
    const { w, user, session } = await running();
    await leave(await w.connected(session, 'host', user.cookie));
    vi.advanceTimersByTime(29 * MINUTE);
    await leave(await w.connected(session, 'host', user.cookie));

    // When
    vi.advanceTimersByTime(29 * MINUTE);
    const before = w.row(session.id)?.status;
    vi.advanceTimersByTime(MINUTE);

    // Then
    expect(before).toBe('lobby');
    expect(endedReason(w, session)).toBe('host_absent');
  });

  it('is not stopped by the audience, a refused host or an HTTP request of the host', async () => {
    // Given
    const { w, user, session, workspaceId } = await running();
    const person = await w.join(session, 'Ada');
    const link = await w.displayLink(session);
    vi.advanceTimersByTime(29 * MINUTE);

    // When
    await w.connected(session, 'participant', person.cookie);
    await w.connected(session, 'display', link.cookie);
    expect(await w.open(session, 'host', person.cookie).refusal()).toBe('unauthorized');
    const read = await w.request('GET', `/api/workspaces/${workspaceId}/sessions/${session.id}`, {
      cookie: user.cookie,
    });
    expect(read.status).toBe(200);
    vi.advanceTimersByTime(MINUTE);

    // Then
    expect(endedReason(w, session)).toBe('host_absent');
  });
});

describe('eight hours (AC-2)', () => {
  const startedAgo = (w: World, session: LiveSession, ms: number): void =>
    void w
      .sqlite()
      .prepare('UPDATE sessions SET started_at = ? WHERE id = ?')
      .run(Date.now() - ms, session.id);

  it('keeps 7:59:59 and ends at the next check, also with a host connected', async () => {
    // Given: 7:58:59 now, so 7:59:59 at the first check
    const { w, user, session } = await running();
    const host = await w.connected(session, 'host', user.cookie);
    startedAgo(w, session, 8 * HOUR - MINUTE - 1000);

    // When
    vi.advanceTimersByTime(MINUTE);
    const before = w.row(session.id)?.status;
    vi.advanceTimersByTime(MINUTE);

    // Then
    expect(before).toBe('lobby');
    expect(endedReason(w, session)).toBe('max_duration');
    expect(await host.next('ended')).toEqual({ reason: 'max_duration' });
    await host.next('disconnect');
  });

  it('gives max_duration when both limits passed at one check', async () => {
    // Given
    const { w, session } = await running();
    vi.advanceTimersByTime(29 * MINUTE);
    startedAgo(w, session, 9 * HOUR);

    // When
    vi.advanceTimersByTime(MINUTE);

    // Then
    expect(endedReason(w, session)).toBe('max_duration');
  });

  it('changes nothing once the host has ended the session', async () => {
    // Given
    const { w, user, session } = await running();
    const person = await w.join(session, 'Ada');
    const phone = await w.connected(session, 'participant', person.cookie);
    const host = await w.connected(session, 'host', user.cookie);
    expect(await host.command({ cmd: 'end' })).toEqual(OK);
    await phone.next('disconnect');
    const row = w.row(session.id);
    const logged = w.lines.length;

    // When
    vi.advanceTimersByTime(9 * HOUR);

    // Then
    expect(w.row(session.id)).toEqual(row);
    expect(phone.all('ended')).toEqual([{ reason: 'host' }]);
    expect(w.lines.slice(logged)).toEqual([]);
  });
});

describe('a silent host socket (AC-3)', () => {
  const losses: [string, (s: Awaited<ReturnType<typeof running>>) => unknown][] = [
    [
      'is no longer the session’s host',
      ({ w, owner, session }) =>
        w
          .sqlite()
          .prepare('UPDATE sessions SET host_user_id = ? WHERE id = ?')
          .run(owner.id, session.id),
    ],
    [
      'lost session.run',
      ({ w, user, workspaceId }) =>
        w
          .sqlite()
          .prepare("UPDATE memberships SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?")
          .run(workspaceId, user.id),
    ],
    [
      'signed out',
      async ({ w, user }) => {
        const response = await w.request('POST', SIGN_OUT_PATH, {
          cookie: user.cookie,
          body: {},
        });
        expect(response.status).toBe(200);
      },
    ],
    [
      'has an expired sign-in session',
      ({ w, user }) =>
        w
          .sqlite()
          .prepare('UPDATE auth_sessions SET expires_at = ? WHERE user_id = ?')
          .run(Date.now() - 1, user.id),
    ],
  ];

  it.each(losses)(
    'is disconnected at the next check when its user %s, and the 30 minutes start',
    async (_name, lose) => {
      // Given
      const s = await running({ organization: true });
      const { w, user, session } = s;
      const host = await w.connected(session, 'host', user.cookie);
      await lose(s);

      // When
      vi.advanceTimersByTime(MINUTE);
      await host.next('disconnect');
      vi.advanceTimersByTime(29 * MINUTE);
      const before = w.row(session.id)?.status;
      vi.advanceTimersByTime(MINUTE);

      // Then
      expect(before).toBe('lobby');
      expect(endedReason(w, session)).toBe('host_absent');
    },
  );

  it('stays with its rights, and the checks do not extend the sign-in session', async () => {
    // Given: close enough to expiry that a refreshing read would extend it
    const { w, user, session } = await running();
    await w.connected(session, 'host', user.cookie);
    w.sqlite()
      .prepare('UPDATE auth_sessions SET expires_at = ?')
      .run(Date.now() + HOUR);
    const signIns = () => w.sqlite().prepare('SELECT * FROM auth_sessions').all();
    const before = signIns();
    // The client is not used afterwards: after a clock jump it takes its own ping for expired.
    const left = vi.spyOn(SessionRuntime.prototype, 'leave');

    // When
    vi.advanceTimersByTime(31 * MINUTE);

    // Then
    expect(signIns()).toEqual(before);
    expect(left).not.toHaveBeenCalled();
    expect(w.row(session.id)?.status).toBe('lobby');
  });

  it('sends nothing for an ending that cannot be written, and tries again', async () => {
    // Given
    const { w, session } = await running();
    const person = await w.join(session, 'Ada');
    const phone = await w.connected(session, 'participant', person.cookie);
    const repair = w.failWrites('status');

    // When
    vi.advanceTimersByTime(30 * MINUTE);

    // Then
    expect(w.row(session.id)?.status).toBe('lobby');
    expect(w.entries('live_session_end_failed')).toEqual([
      expect.objectContaining({ level: 'error', sessionId: session.id }),
    ]);
    expect(phone.names()).toEqual(['state']);
    expect(w.lines.join('')).not.toContain('marker-database-text');

    // When the write works again
    repair();
    vi.advanceTimersByTime(MINUTE);

    // Then
    expect(await phone.next('ended')).toEqual({ reason: 'host_absent' });
    expect(endedReason(w, session)).toBe('host_absent');
  });
});
