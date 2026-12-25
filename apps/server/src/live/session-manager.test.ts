import { describe, expect, it, vi } from 'vitest';
import { ADA, GRACE, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { endSessionsOfDeletedUser } from './account-deletion.js';
import { createLiveFixture } from './live-test-support.js';
import { SessionManager } from './session-manager.js';
import type { SessionRepository } from './session-repository.js';
import type { SessionRuntime } from './session-runtime.js';

const session = (sessionId: string, workspaceId = 'w1', hostUserId = 'u1') => ({
  sessionId,
  workspaceId,
  hostUserId,
});

function fakeRuntime() {
  return {
    end: vi.fn(),
    dispose: vi.fn(),
    participantsChanged: vi.fn(),
    disconnectDisplays: vi.fn(),
  };
}

function withRuntime(manager: SessionManager, id: string) {
  const fake = fakeRuntime();
  manager.runtime(id, () => fake as unknown as SessionRuntime);
  return fake;
}

describe('SessionManager', () => {
  it('holds an added session', () => {
    const manager = new SessionManager();

    manager.add(session('s1'));

    expect(manager.get('s1')).toEqual(session('s1'));
  });

  it('forgets a removed session and stops its timers', () => {
    const manager = new SessionManager();
    manager.add(session('s1'));
    const runtime = withRuntime(manager, 's1');

    manager.remove('s1');

    expect(manager.get('s1')).toBeUndefined();
    expect(runtime.dispose).toHaveBeenCalledOnce();
  });

  it('builds one runtime per held session and none for another', () => {
    const manager = new SessionManager();
    manager.add(session('s1'));
    const create = vi.fn(() => fakeRuntime() as unknown as SessionRuntime);

    const first = manager.runtime('s1', create);
    const second = manager.runtime('s1', create);
    const unknown = manager.runtime('s2', create);

    expect(second).toBe(first);
    expect(unknown).toBeUndefined();
    expect(create).toHaveBeenCalledOnce();
  });

  it('passes a join and a new display link to the runtime of that session only', () => {
    const manager = new SessionManager();
    manager.add(session('s1'));
    manager.add(session('s2'));
    const one = withRuntime(manager, 's1');
    const two = withRuntime(manager, 's2');

    manager.participantsChanged('s1');
    manager.disconnectDisplays('s1');

    expect(one.participantsChanged).toHaveBeenCalledOnce();
    expect(one.disconnectDisplays).toHaveBeenCalledOnce();
    expect(two.participantsChanged).not.toHaveBeenCalled();
    expect(two.disconnectDisplays).not.toHaveBeenCalled();
  });

  it('ends the sessions of one workspace only', () => {
    const manager = new SessionManager();
    manager.add(session('s1', 'w1'));
    manager.add(session('s2', 'w2'));
    const one = withRuntime(manager, 's1');

    manager.endWorkspace('w1');

    expect(one.end).toHaveBeenCalledWith('host');
    expect(manager.all()).toEqual([session('s2', 'w2')]);
  });

  it('counts the time without a host from the add, then from when the last one left', () => {
    let now = 5;
    const manager = new SessionManager(() => now);
    manager.add(session('s1'));
    const added = manager.hostAbsentSince('s1');

    manager.hostsChanged('s1', 1);
    const present = manager.hostAbsentSince('s1');
    now = 9;
    manager.hostsChanged('s1', 0);
    now = 20;
    manager.hostsChanged('s1', 0);

    expect([added, present, manager.hostAbsentSince('s1')]).toEqual([5, undefined, 9]);
  });

  it('keeps no time for a session it does not hold', () => {
    const manager = new SessionManager();

    manager.hostsChanged('s1', 0);

    expect(manager.hostAbsentSince('s1')).toBeUndefined();
  });

  it('stops every runtime for a server stop without ending a session', () => {
    const manager = new SessionManager();
    manager.add(session('s1'));
    const stop = vi.fn();
    manager.runtime('s1', () => ({ stop }) as unknown as SessionRuntime);

    manager.stop();

    expect(stop).toHaveBeenCalledOnce();
    expect(manager.existingRuntime('s1')).toBeUndefined();
    expect(manager.get('s1')).toBeDefined();
  });

  it('stops every timer on shutdown', () => {
    const manager = new SessionManager();
    manager.add(session('s1'));
    const runtime = withRuntime(manager, 's1');

    manager.shutdown();

    expect(runtime.dispose).toHaveBeenCalledOnce();
    expect(runtime.end).not.toHaveBeenCalled();
  });
});

describe('endSessionsOfDeletedUser', () => {
  it('stores as ended a hosted session the manager does not hold, and no other', () => {
    const f = createLiveFixture();
    const mine = f.addPresentation();
    const orphan = f.sessions.start(WORKSPACE_ID, GRACE, mine);
    const other = f.sessions.start(WORKSPACE_ID, ADA, f.addPresentation());
    // As after a restart.
    f.manager.remove(orphan.id);
    f.sqlite.prepare('DELETE FROM users WHERE id = ?').run(GRACE);

    endSessionsOfDeletedUser(f.manager, f.repository, GRACE, new Date(5));

    const stored = (id: string) =>
      f.sqlite
        .prepare('SELECT status, join_code, ended_reason, ended_at FROM sessions WHERE id = ?')
        .get(id);
    expect(stored(orphan.id)).toEqual({
      status: 'ended',
      join_code: null,
      ended_reason: 'host',
      ended_at: 5,
    });
    expect(stored(other.id)).toMatchObject({ status: 'lobby', join_code: other.joinCode });
    expect(f.sessions.start(WORKSPACE_ID, ADA, mine).status).toBe('lobby');
  });

  it('leaves an already ended session without a host as it was stored', () => {
    const f = createLiveFixture();
    const old = f.sessions.start(WORKSPACE_ID, GRACE, f.addPresentation());
    f.repository.end(old.id, new Date(1), 'host');
    f.sqlite.prepare('DELETE FROM users WHERE id = ?').run(GRACE);
    const stored = () => f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(old.id);
    const before = stored();

    endSessionsOfDeletedUser(f.manager, f.repository, GRACE, new Date(5));

    expect(stored()).toEqual(before);
  });

  it('ends a restored session without a host account, which the write above ended', () => {
    const manager = new SessionManager();
    manager.add({ sessionId: 'restored', workspaceId: 'w1', hostUserId: null });
    const repository = {
      exists: () => true,
      endWithoutHost: () => {},
    } as unknown as SessionRepository;

    endSessionsOfDeletedUser(manager, repository, 'u1', new Date(5));

    expect(manager.all()).toEqual([]);
  });

  it('ends the hosted sessions and those whose row is gone in the manager, no others', () => {
    const manager = new SessionManager();
    manager.add(session('hosted', 'w1', 'u1'));
    manager.add(session('gone', 'w2', 'u2'));
    manager.add(session('kept', 'w3', 'u2'));
    const repository = {
      exists: (id: string) => id !== 'gone',
      endWithoutHost: () => {},
    } as unknown as SessionRepository;

    endSessionsOfDeletedUser(manager, repository, 'u1', new Date(5));

    expect(manager.all().map((entry) => entry.sessionId)).toEqual(['kept']);
  });
});
