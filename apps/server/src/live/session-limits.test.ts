import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthGateway } from '../auth/auth.js';
import { createAuthSessionRepository } from '../auth/auth-session-repository.js';
import { ADA, GRACE, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { createWorkspaceRepository } from '../workspaces/workspace-repository.js';
import { fixtureRegistry } from '../../test/fixtures/slide-types.js';
import { createRuntimeFixture, fakeClient, payloadsOf } from './live-runtime-test-support.js';
import { createSessionRuntime } from './runtime-factory.js';
import {
  HOST_ABSENT_LIMIT_MS,
  MAX_SESSION_DURATION_MS,
  SESSION_CHECK_INTERVAL_MS,
  checkSessions,
  startSessionChecks,
  type SessionLimitDeps,
} from './session-limits.js';

const SIGN_IN = 'auth-session-1';
const START = new Date('2026-12-24T10:00:00.000Z').getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

function world() {
  const f = createRuntimeFixture();
  const { sqlite, sessionId, repository, manager, logger } = f;
  sqlite
    .prepare('INSERT OR REPLACE INTO memberships VALUES (?, ?, ?, 1, 1)')
    .run(WORKSPACE_ID, ADA, 'owner');
  sqlite
    .prepare(
      'INSERT INTO auth_sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)',
    )
    .run(SIGN_IN, ADA, 'sign-in-token', START + 2 * MAX_SESSION_DURATION_MS);
  const getSession = vi.fn<AuthGateway['getSession']>(() => Promise.resolve(null));
  const deps: SessionLimitDeps = {
    auth: { getSession },
    authSessions: createAuthSessionRepository(f.db),
    memberships: createWorkspaceRepository(f.db),
    repository,
    manager,
    logger,
    now: () => Date.now(),
  };
  const runtime = () => {
    const found = manager.runtime(sessionId, () => {
      const row = repository.findRuntime(sessionId);
      if (!row) throw new Error('no row');
      return createSessionRuntime(
        { ...deps, responses: f.responses, registry: fixtureRegistry },
        row,
      );
    });
    if (!found) throw new Error('not held');
    return found;
  };
  const connectHost = () => {
    const client = fakeClient({ role: 'host', userId: ADA, authSessionId: SIGN_IN });
    runtime().join(client);
    return client;
  };
  const row = () =>
    sqlite
      .prepare('SELECT status, join_code, ended_reason, ended_at FROM sessions WHERE id = ?')
      .get(sessionId) as
      | {
          status: string;
          join_code: string | null;
          ended_reason: string | null;
          ended_at: number | null;
        }
      | undefined;
  /** Sets the clock and runs one check. */
  const checkAt = (elapsed: number): void => {
    vi.setSystemTime(START + elapsed);
    checkSessions(deps);
  };
  const failEnding = (): (() => void) => {
    sqlite.exec(
      "CREATE TRIGGER zq_end BEFORE UPDATE OF status ON sessions BEGIN SELECT RAISE(ABORT, 'zq'); END",
    );
    return () => void sqlite.exec('DROP TRIGGER zq_end');
  };
  return { ...f, deps, getSession, runtime, connectHost, row, checkAt, failEnding };
}

describe('the time without a host (AC-1)', () => {
  it('keeps a session one second short of 30 minutes', () => {
    const w = world();

    w.checkAt(HOST_ABSENT_LIMIT_MS - 1000);

    expect(w.row()?.status).toBe('lobby');
  });

  it.each(['lobby', 'live'])('ends a %s session after 30 minutes without a host', (status) => {
    const w = world();
    if (status === 'live') w.runtime().execute({ cmd: 'start' });
    const display = fakeClient({ role: 'display' });
    w.runtime().join(display);

    w.checkAt(HOST_ABSENT_LIMIT_MS);

    expect(w.row()).toEqual({
      status: 'ended',
      join_code: null,
      ended_reason: 'host_absent',
      ended_at: START + HOST_ABSENT_LIMIT_MS,
    });
    expect(payloadsOf(display, 'ended')).toEqual([{ reason: 'host_absent' }]);
    expect(display.disconnected).toBe(true);
    expect(w.manager.get(w.sessionId)).toBeUndefined();
  });

  it('ends a session that never had a runtime and logs it', () => {
    const w = world();

    w.checkAt(HOST_ABSENT_LIMIT_MS);

    expect(w.logger.info).toHaveBeenCalledWith('live_session_ended', {
      sessionId: w.sessionId,
      reason: 'host_absent',
    });
  });

  it('keeps a session while one of two host sockets stays', () => {
    const w = world();
    const first = w.connectHost();
    w.connectHost();
    w.runtime().leave(first);

    w.checkAt(2 * HOST_ABSENT_LIMIT_MS);

    expect(w.row()?.status).toBe('lobby');
  });

  it('gives a full 30 minutes from the moment the last host leaves', () => {
    const w = world();
    vi.setSystemTime(START + HOST_ABSENT_LIMIT_MS - 60_000);
    const host = w.connectHost();
    w.runtime().leave(host);

    w.checkAt(2 * HOST_ABSENT_LIMIT_MS - 60_001);
    const before = w.row()?.status;
    w.checkAt(2 * HOST_ABSENT_LIMIT_MS - 60_000);

    expect([before, w.row()?.status]).toEqual(['lobby', 'ended']);
  });

  it('does not stop the 30 minutes for a display or a participant', () => {
    const w = world();
    const { id } = w.addParticipant('Ada');
    w.runtime().join(fakeClient({ role: 'display' }));
    w.runtime().join(fakeClient({ role: 'participant', participantId: id, nickname: 'Ada' }));

    w.checkAt(HOST_ABSENT_LIMIT_MS);

    expect(w.row()?.ended_reason).toBe('host_absent');
  });
});

describe('the maximum duration (AC-2)', () => {
  it('keeps a session that is 7:59:59 old', () => {
    const w = world();
    w.connectHost();

    w.checkAt(MAX_SESSION_DURATION_MS - 1000);

    expect(w.row()?.status).toBe('lobby');
  });

  it('ends a session at 8 hours with a connected host', () => {
    const w = world();
    const host = w.connectHost();

    w.checkAt(MAX_SESSION_DURATION_MS);

    expect(w.row()?.ended_reason).toBe('max_duration');
    expect(payloadsOf(host, 'ended')).toEqual([{ reason: 'max_duration' }]);
  });

  it('prefers max_duration when both limits passed', () => {
    const w = world();

    w.checkAt(MAX_SESSION_DURATION_MS);

    expect(w.row()?.ended_reason).toBe('max_duration');
  });

  it('ends the row of a session that is not held', () => {
    const w = world();
    w.manager.remove(w.sessionId);

    w.checkAt(MAX_SESSION_DURATION_MS);

    expect(w.row()).toMatchObject({ ended_reason: 'max_duration', join_code: null });
  });
});

describe('around an automatic ending (AC-3)', () => {
  it('changes nothing for a session the host already ended', () => {
    const w = world();
    const host = w.connectHost();
    w.repository.end(w.sessionId, new Date(START), 'host');
    w.manager.remove(w.sessionId);
    const before = w.row();

    w.checkAt(MAX_SESSION_DURATION_MS);

    expect(w.row()).toEqual(before);
    expect(payloadsOf(host, 'ended')).toEqual([]);
  });

  it('sends nothing when the ending cannot be written, and tries again', () => {
    const w = world();
    const display = fakeClient({ role: 'display' });
    w.runtime().join(display);
    const repair = w.failEnding();

    w.checkAt(HOST_ABSENT_LIMIT_MS);
    const failed = [w.row()?.status, payloadsOf(display, 'ended'), display.disconnected];
    repair();
    w.checkAt(HOST_ABSENT_LIMIT_MS + SESSION_CHECK_INTERVAL_MS);

    expect(failed).toEqual(['lobby', [], false]);
    expect(w.logger.error).toHaveBeenCalledWith('live_session_end_failed', {
      sessionId: w.sessionId,
      reason: 'SQLITE_CONSTRAINT_TRIGGER',
    });
    expect(w.row()?.status).toBe('ended');
  });

  it('tells the clients "host" when the row is gone', () => {
    const w = world();
    const display = fakeClient({ role: 'display' });
    w.runtime().join(display);
    w.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(w.sessionId);

    w.checkAt(HOST_ABSENT_LIMIT_MS);

    expect(payloadsOf(display, 'ended')).toEqual([{ reason: 'host' }]);
    expect(w.manager.get(w.sessionId)).toBeUndefined();
  });

  it.each([
    ['is no longer the host', 'UPDATE sessions SET host_user_id = ?', [GRACE]],
    ['lost session.run', "UPDATE memberships SET role = 'viewer' WHERE user_id = ?", [ADA]],
    ['signed out', 'DELETE FROM auth_sessions WHERE user_id = ?', [ADA]],
    ['has an expired sign-in', 'UPDATE auth_sessions SET expires_at = ?', [START]],
  ])('disconnects a silent host who %s, and starts the 30 minutes', (_name, sql, args) => {
    const w = world();
    const host = w.connectHost();
    w.sqlite.prepare(sql).run(...args);

    w.checkAt(SESSION_CHECK_INTERVAL_MS);

    expect(host.disconnected).toBe(true);
    expect(w.manager.hostAbsentSince(w.sessionId)).toBe(START + SESSION_CHECK_INTERVAL_MS);
  });

  it('sends a host without rights the broadcasts only until the check', () => {
    const w = world();
    const host = w.connectHost();
    w.sqlite.prepare('DELETE FROM auth_sessions').run();
    const states = () => payloadsOf(host, 'state').length;

    w.runtime().execute({ cmd: 'start' });
    const before = states();
    w.checkAt(SESSION_CHECK_INTERVAL_MS);
    w.runtime().execute({ cmd: 'next' });

    expect([before, states()]).toEqual([2, 2]);
  });

  it('keeps a host with rights and reads the sign-in session without extending it', () => {
    const w = world();
    const host = w.connectHost();
    const expiry = () => w.sqlite.prepare('SELECT expires_at FROM auth_sessions').pluck().get();
    const before = expiry();

    w.checkAt(SESSION_CHECK_INTERVAL_MS);

    expect(host.disconnected).toBe(false);
    expect(expiry()).toBe(before);
    expect(w.getSession).not.toHaveBeenCalled();
  });

  it('logs an automatic ending with a waiting answer without participant or slide ids', () => {
    const w = world();
    const { id } = w.addParticipant('Ada');
    w.runtime().execute({ cmd: 'start' });
    w.runtime().execute({ cmd: 'next' });
    w.runtime().respond(id, { slideId: w.slideIds[1] ?? '', payload: { choice: 1 } }, () => {});
    w.sqlite.exec(
      "CREATE TRIGGER zq_answers BEFORE INSERT ON responses BEGIN SELECT RAISE(ABORT, 'zq'); END",
    );

    w.checkAt(HOST_ABSENT_LIMIT_MS);

    expect(w.logger.error).toHaveBeenCalledWith('live_response_failed', {
      sessionId: w.sessionId,
      reason: 'SQLITE_CONSTRAINT_TRIGGER',
    });
  });

  it.each([
    ['host_absent', HOST_ABSENT_LIMIT_MS],
    ['max_duration', MAX_SESSION_DURATION_MS],
  ])('stores and acks a waiting answer before "ended" for %s', (reason, elapsed) => {
    const w = world();
    const { id } = w.addParticipant('Ada');
    w.runtime().execute({ cmd: 'start' });
    w.runtime().execute({ cmd: 'next' });
    const order: string[] = [];
    const phone = fakeClient({ role: 'participant', participantId: id, nickname: 'Ada' });
    w.runtime().join({
      ...phone,
      send: (event) => void order.push(event),
    });
    order.length = 0;
    // The ack is recorded with what the row says at that moment.
    w.runtime().respond(id, { slideId: w.slideIds[1] ?? '', payload: { choice: 1 } }, (ack) =>
      order.push(`ack ${String(ack.ok)} while ${w.row()?.status}`),
    );

    w.checkAt(elapsed);

    expect(order).toEqual(['ack true while live', 'ended']);
    expect(w.row()?.ended_reason).toBe(reason);
    expect(w.sqlite.prepare('SELECT COUNT(*) FROM responses').pluck().get()).toBe(1);
  });

  it('still ends a held session without a host when the sessions cannot be listed', () => {
    const w = world();
    vi.spyOn(w.repository, 'listRunning').mockImplementation(() => {
      throw new Error('zq');
    });

    w.checkAt(HOST_ABSENT_LIMIT_MS);

    expect(w.logger.error).toHaveBeenCalledWith('live_session_check_failed', { reason: 'Error' });
    expect(w.row()?.ended_reason).toBe('host_absent');
  });

  it('checks the other sessions when the rights of one cannot be read', () => {
    const w = world();
    const first = w.connectHost();
    const other = w.sessions.start(WORKSPACE_ID, ADA, w.addPresentation());
    const row = w.repository.findRuntime(other.id);
    if (!row) throw new Error('no row');
    const second = fakeClient({ role: 'host', userId: ADA, authSessionId: 'signed-out' });
    w.manager
      .runtime(other.id, () =>
        createSessionRuntime({ ...w.deps, responses: w.responses, registry: fixtureRegistry }, row),
      )
      ?.join(second);
    const find = w.deps.authSessions.find.bind(w.deps.authSessions);
    vi.spyOn(w.deps.authSessions, 'find').mockImplementation((id) => {
      if (id === SIGN_IN) throw new Error('zq');
      return find(id);
    });

    w.checkAt(SESSION_CHECK_INTERVAL_MS);

    expect([first.disconnected, second.disconnected]).toEqual([false, true]);
    expect(w.logger.error).toHaveBeenCalledWith('live_session_check_failed', {
      sessionId: w.sessionId,
      reason: 'Error',
    });
  });

  it('runs every 60 seconds until it is stopped', () => {
    const w = world();
    const list = vi.spyOn(w.repository, 'listRunning');

    const stop = startSessionChecks(w.deps);
    vi.advanceTimersByTime(SESSION_CHECK_INTERVAL_MS - 1);
    const early = list.mock.calls.length;
    vi.advanceTimersByTime(1 + SESSION_CHECK_INTERVAL_MS);
    stop();
    vi.advanceTimersByTime(SESSION_CHECK_INTERVAL_MS);

    expect([early, list.mock.calls.length]).toEqual([0, 2]);
  });
});
