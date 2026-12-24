import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthGateway } from '../auth/auth.js';
import { createAuthSessionRepository } from '../auth/auth-session-repository.js';
import { ADA, GRACE, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { hashSecretToken } from '../secret-token.js';
import { createWorkspaceRepository } from '../workspaces/workspace-repository.js';
import { authenticate, commandRights, recheck, type AccessDeps } from './access.js';
import { createRuntimeFixture } from './live-runtime-test-support.js';

const SIGN_IN = 'auth-session-1';
const DISPLAY_TOKEN = 'display-token';
const NOW = Date.now();

afterEach(() => {
  vi.restoreAllMocks();
});

function world({ signedInAs = ADA as string | null, role = 'owner' } = {}) {
  const f = createRuntimeFixture();
  const { sqlite, sessionId, repository, manager } = f;
  sqlite
    .prepare('INSERT OR REPLACE INTO memberships VALUES (?, ?, ?, 1, 1)')
    .run(WORKSPACE_ID, ADA, role);
  sqlite
    .prepare(
      'INSERT INTO auth_sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)',
    )
    .run(SIGN_IN, ADA, 'sign-in-token', NOW + 60_000);
  repository.setDisplayTokenHash(sessionId, hashSecretToken(DISPLAY_TOKEN));
  const ada = f.addParticipant('Ada');

  const getSession = vi.fn<AuthGateway['getSession']>(() =>
    Promise.resolve(
      signedInAs === null
        ? null
        : {
            user: { id: signedInAs, email: 'e', displayName: 'n', emailVerified: true },
            session: { id: SIGN_IN, userId: signedInAs, expiresAt: new Date(NOW + 60_000) },
            headers: new Headers(),
          },
    ),
  );
  const deps: AccessDeps = {
    auth: { getSession },
    authSessions: createAuthSessionRepository(f.db),
    memberships: createWorkspaceRepository(f.db),
    repository,
    manager,
    now: () => NOW,
  };
  const cookies = {
    host: 'synapse.session_token=x',
    participant: `synapse_p_${sessionId}=${ada.token}`,
    display: `synapse_d_${sessionId}=${DISPLAY_TOKEN}`,
  };
  const connect = (who: keyof typeof cookies, cookie: string | undefined = cookies[who]) =>
    authenticate(deps, { sessionId, role: who }, cookie);
  const endSession = () => repository.end(sessionId, new Date(NOW), 'host');
  const removeAda = () => repository.setParticipantStatus(ada.id, 'removed', new Date(NOW));
  return { ...f, deps, getSession, cookies, connect, endSession, removeAda, ada };
}

describe('authenticate', () => {
  it.each([
    ['host', { role: 'host', userId: ADA, authSessionId: SIGN_IN }],
    ['display', { role: 'display', tokenHash: hashSecretToken(DISPLAY_TOKEN) }],
  ] as const)('accepts a valid %s', async (role, credential) => {
    const w = world();

    const result = await w.connect(role);

    expect(result).toEqual({ ok: true, sessionId: w.sessionId, credential });
  });

  it('accepts a valid participant with their own id and nickname', async () => {
    const w = world();

    const result = await w.connect('participant');

    expect(result).toMatchObject({
      ok: true,
      credential: { role: 'participant', participantId: w.ada.id, nickname: 'Ada' },
    });
  });

  it('reads the sign-in session without extending it', async () => {
    const w = world();

    await w.connect('host');

    expect(w.getSession.mock.calls[0]?.[1]).toEqual({ disableRefresh: true });
  });

  it.each([
    ['not an object', 'x'],
    ['an extra field', { role: 'host', extra: 1 }],
    ['an unknown session', { sessionId: '00000000-0000-4000-8000-000000000009', role: 'display' }],
  ])('refuses %s as unauthorized', async (_name, auth) => {
    const w = world();
    const body =
      typeof auth === 'object' && !('sessionId' in auth)
        ? { sessionId: w.sessionId, ...auth }
        : auth;

    const result = await authenticate(w.deps, body, w.cookies.display);

    expect(result).toMatchObject({ ok: false, code: 'unauthorized' });
  });

  it.each([
    ['is not signed in', { signedInAs: null }],
    ['is not the session host', { signedInAs: GRACE }],
    ['lacks session.run', { role: 'viewer' }],
  ])('refuses a host who %s', async (_name, options) => {
    const w = world(options);

    const result = await w.connect('host');

    expect(result).toMatchObject({ ok: false, code: 'unauthorized' });
  });

  it('refuses a host who is no longer a member', async () => {
    const w = world();
    w.sqlite.prepare('DELETE FROM memberships WHERE user_id = ?').run(ADA);

    const result = await w.connect('host');

    expect(result).toMatchObject({ ok: false, code: 'unauthorized' });
  });

  it.each(['participant', 'display'] as const)(
    'refuses a %s without a matching cookie, also with the other role’s cookie',
    async (role) => {
      const w = world();
      const other = role === 'participant' ? w.cookies.display : w.cookies.participant;

      const results = [await w.connect(role, ''), await w.connect(role, other)];

      expect(results.map((result) => !result.ok && result.code)).toEqual([
        'unauthorized',
        'unauthorized',
      ]);
    },
  );

  it.each(['host', 'participant', 'display'] as const)(
    'tells a %s with a valid credential that the session ended',
    async (role) => {
      const w = world();
      w.endSession();

      const result = await w.connect(role);

      expect(result).toMatchObject({ ok: false, code: 'session_ended' });
    },
  );

  it('puts an invalid credential before the ended session', async () => {
    const w = world();
    w.endSession();

    const result = await w.connect('display', 'x=y');

    expect(result).toMatchObject({ ok: false, code: 'unauthorized' });
  });

  it('refuses a removed participant, and reports the end first', async () => {
    const w = world();
    w.removeAda();

    const active = await w.connect('participant');
    w.endSession();
    const ended = await w.connect('participant');

    expect(active).toMatchObject({ ok: false, code: 'participant_removed' });
    expect(ended).toMatchObject({ ok: false, code: 'session_ended' });
  });

  it('answers unavailable for an active session the manager does not hold', async () => {
    const w = world();
    w.manager.remove(w.sessionId);

    const result = await w.connect('participant');

    expect(result).toMatchObject({ ok: false, code: 'unavailable' });
  });
});

describe('recheck', () => {
  it.each(['host', 'participant', 'display'] as const)('passes an unchanged %s', async (role) => {
    const w = world();
    const found = await w.connect(role);
    if (!found.ok) throw new Error(found.code);

    expect(recheck(w.deps, found)).toEqual({ result: 'ok' });
  });

  it.each([
    ['host', 'the session ends', { result: 'ended', reason: 'host' }],
    ['participant', 'the participant is removed', { result: 'removed' }],
    ['display', 'the display link is replaced', { result: 'replaced' }],
  ] as const)('sees for a %s that %s', async (role, _change, expected) => {
    const w = world();
    const found = await w.connect(role);
    if (!found.ok) throw new Error(found.code);

    if (role === 'host') w.endSession();
    if (role === 'participant') w.removeAda();
    if (role === 'display') w.repository.setDisplayTokenHash(w.sessionId, 'other');

    expect(recheck(w.deps, found)).toEqual(expected);
  });

  it('reports a deleted row as ended', async () => {
    const w = world();
    const found = await w.connect('display');
    if (!found.ok) throw new Error(found.code);

    w.sqlite.prepare('DELETE FROM sessions').run();

    expect(recheck(w.deps, found)).toEqual({ result: 'ended', reason: 'host' });
  });
});

describe('commandRights', () => {
  const host = { role: 'host', userId: ADA, authSessionId: SIGN_IN } as const;

  it('allows the signed-in host', () => {
    const w = world();

    expect(commandRights(w.deps, w.sessionId, host)).toBe('ok');
  });

  it.each([
    ['lost session.run', "UPDATE memberships SET role = 'viewer'"],
    ['left the workspace', 'DELETE FROM memberships'],
    ['signed out', 'DELETE FROM auth_sessions'],
    ['has an expired sign-in', `UPDATE auth_sessions SET expires_at = ${NOW}`],
    ['is no longer the host', 'UPDATE sessions SET host_user_id = NULL'],
  ])('forbids a host who %s', (_name, sql) => {
    const w = world();
    w.sqlite.exec(sql);

    expect(commandRights(w.deps, w.sessionId, host)).toBe('forbidden');
  });

  it('forbids a sign-in session of another user', () => {
    const w = world();
    w.sqlite.prepare('UPDATE auth_sessions SET user_id = ?').run(GRACE);

    expect(commandRights(w.deps, w.sessionId, host)).toBe('forbidden');
  });

  it('reports an ended session and a deleted row', () => {
    const w = world();
    w.endSession();
    const ended = commandRights(w.deps, w.sessionId, host);

    w.sqlite.prepare('DELETE FROM sessions').run();

    expect([ended, commandRights(w.deps, w.sessionId, host)]).toEqual(['ended', 'gone']);
  });
});
