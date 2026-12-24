import { createHash, randomUUID } from 'node:crypto';
import { displayLinkResponse, sessionListResponse, sessionResponse } from '@synapse/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  FOREIGN_ORIGIN,
  UNKNOWN_ID,
  createLibraryWorld,
  errorOf,
  newLibrary,
  type CallOptions,
  type Library,
  type Who,
  type World,
} from '../presentations/presentation-http-test-support.js';
import {
  createHost,
  displayToken,
  exchange,
  hostCall,
  joined,
  liveRows,
  lookup,
  lookupBody,
  sessionRow,
  setParticipantStatus,
  startCall,
  startSession,
  type Started,
} from './live-spec-support.js';
import { SessionManager } from './session-manager.js';

let world: World;
const manager = new SessionManager();

beforeAll(async () => {
  world = await createLibraryWorld({ sessionManager: manager });
}, 120_000);

const LIST = '/sessions?status=active';
const listOf = async (lib: Library, who: Who = 'viewer') => {
  const response = await hostCall(lib, who, 'GET', LIST);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  return sessionListResponse.parse(await response.json()).sessions;
};
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const end = (lib: Library, who: Who | null, id: string, options?: CallOptions) =>
  hostCall(lib, who, 'POST', `/sessions/${id}/end`, options);
const link = (lib: Library, who: Who | null, id: string, options?: CallOptions) =>
  hostCall(lib, who, 'POST', `/sessions/${id}/display-link`, options);
const read = (lib: Library, who: Who | null, id: string) =>
  hostCall(lib, who, 'GET', `/sessions/${id}`);

async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status);
  expect((await errorOf(response)).code).toBe(code);
}

describe('GET .../sessions?status=active (AC-4)', () => {
  it.each(['owner', 'admin', 'editor', 'viewer'] as const)(
    'by the %s lists only this workspace’s active sessions, newest first, with active participants',
    async (who) => {
      // Given
      const lib = await newLibrary(world);
      const older = await startSession(lib, 'editor', 'Older');
      const ended = await startSession(lib, 'editor', 'Ended');
      const newer = await startSession(lib, 'admin', 'Newer');
      await end(lib, 'editor', ended.id);
      await startSession(await newLibrary(world), 'owner', 'Elsewhere');
      await joined(world.h, older.code, 'One');
      await joined(world.h, older.code, 'Two');
      setParticipantStatus(lib, (await joined(world.h, older.code, 'Three')).id, 'removed');

      // When
      const sessions = await listOf(lib, who);

      // Then
      expect(sessions.map((session) => session.id)).toEqual([newer.id, older.id]);
      expect(sessions[1]).toMatchObject({
        title: 'Older',
        status: 'lobby',
        joinCode: older.code,
        hostUserId: world.people.editor.id,
        hostName: world.people.editor.name,
        participantCount: 2,
      });
      expect(sessions[0]?.participantCount).toBe(0);
    },
  );

  it('orders sessions with the same startedAt by id', async () => {
    // Given
    const lib = await newLibrary(world);
    const started = [await startSession(lib), await startSession(lib), await startSession(lib)];
    lib.w.h.sqlite.prepare('UPDATE sessions SET started_at = 1 WHERE workspace_id = ?').run(lib.id);

    // When
    const sessions = await listOf(lib);

    // Then
    expect(sessions.map((session) => session.id)).toEqual(started.map((s) => s.id).sort());
  });

  it('answers an empty list without an active session', async () => {
    // Given
    const lib = await newLibrary(world);

    // When
    const response = await hostCall(lib, 'viewer', 'GET', LIST);

    // Then
    expect(await response.json()).toEqual({ sessions: [] });
  });

  it('answers null host fields once the host’s account is deleted', async () => {
    // Given
    const lib = await newLibrary(world);
    const { id } = await startSession(lib);
    const gone = randomUUID();
    const { sqlite } = lib.w.h;
    sqlite
      .prepare(
        "INSERT INTO users (id, email, display_name, email_verified, created_at, updated_at) VALUES (?, ?, 'Gone', 1, 1, 1)",
      )
      .run(gone, `${gone}@example.com`);
    sqlite.prepare('UPDATE sessions SET host_user_id = ? WHERE id = ?').run(gone, id);
    sqlite.prepare('DELETE FROM users WHERE id = ?').run(gone);

    // When
    const sessions = await listOf(lib);

    // Then
    expect(sessions).toEqual([expect.objectContaining({ id, hostUserId: null, hostName: null })]);
  });

  it.each(['', '?status=ended', '?status=active&page=2'])(
    'with the query "%s" answers 400 validation_failed',
    async (query) => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await hostCall(lib, 'viewer', 'GET', `/sessions${query}`);

      // Then
      await expectError(response, 400, 'validation_failed');
    },
  );
});

describe('authentication and roles on every host route (AC-3 to AC-7)', () => {
  const routes: [string, string, (s: Started) => string][] = [
    ['POST', 'start', (s) => `/presentations/${s.presentationId}/sessions`],
    ['GET', 'list', () => LIST],
    ['GET', 'read', (s) => `/sessions/${s.id}`],
    ['POST', 'end', (s) => `/sessions/${s.id}/end`],
    ['POST', 'display link', (s) => `/sessions/${s.id}/display-link`],
  ];
  const hostRoutes = routes.filter(([, name]) => name !== 'list');
  const posts = routes.filter(([method]) => method === 'POST');

  async function refused(
    method: string,
    path: (s: Started) => string,
    who: Who | null,
    status: number,
    code: string,
    options: CallOptions = {},
    change?: (lib: Library) => void,
  ): Promise<void> {
    const lib = await newLibrary(world);
    const started = await startSession(lib, 'editor');
    change?.(lib);
    const before = liveRows(lib);
    const response = await hostCall(lib, who, method, path(started), options);
    await expectError(response, status, code);
    expect(liveRows(lib)).toBe(before);
  }

  it.each(routes)('%s %s without sign-in answers 401', async (method, _name, path) => {
    await refused(method, path, null, 401, 'unauthenticated');
  });

  it.each(routes)('%s %s by a non-member answers 404', async (method, _name, path) => {
    await refused(method, path, 'outsider', 404, 'workspace_not_found');
  });

  it.each(hostRoutes)('%s %s by a viewer answers 403', async (method, _name, path) => {
    await refused(method, path, 'viewer', 403, 'forbidden');
  });

  it.each(posts)('%s %s with a foreign Origin answers 403', async (method, _name, path) => {
    await refused(method, path, 'editor', 403, 'origin_rejected', { origin: FOREIGN_ORIGIN });
  });

  it.each(posts)('%s %s without an Origin answers 403', async (method, _name, path) => {
    await refused(method, path, 'editor', 403, 'origin_rejected', { origin: null });
  });

  it.each(hostRoutes)(
    '%s %s by a host who is now a viewer answers 403',
    async (method, _n, path) => {
      await refused(method, path, 'editor', 403, 'forbidden', {}, (lib) => {
        lib.w.h.sqlite
          .prepare("UPDATE memberships SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?")
          .run(lib.id, world.people.editor.id);
      });
    },
  );

  it.each(hostRoutes)('%s %s by a removed host answers 404', async (method, _name, path) => {
    await refused(method, path, 'editor', 404, 'workspace_not_found', {}, (lib) => {
      lib.w.h.sqlite
        .prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?')
        .run(lib.id, world.people.editor.id);
    });
  });
});

describe('GET .../sessions/:sessionId (AC-5)', () => {
  it('by the host answers 200 with the session and no-store', async () => {
    // Given
    const lib = await newLibrary(world);
    const { id, code } = await startSession(lib, 'editor', 'Readable');

    // When
    const response = await read(lib, 'editor', id);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(sessionResponse.parse(await response.json()).session).toMatchObject({
      id,
      title: 'Readable',
      status: 'lobby',
      joinCode: code,
    });
  });

  it.each(['unknown', 'malformed', 'other workspace'] as const)(
    'for an id that is %s answers 404 session_not_found on read, end and display link',
    async (kind) => {
      // Given
      const lib = await newLibrary(world);
      const elsewhere = await newLibrary(world);
      const foreign = await startSession(elsewhere, 'editor');
      const id = { unknown: UNKNOWN_ID, malformed: 'nope', 'other workspace': foreign.id }[kind];
      const before = liveRows(lib);

      // When
      const responses = [
        await read(lib, 'editor', id),
        await end(lib, 'editor', id),
        await link(lib, 'editor', id),
      ];

      // Then
      for (const response of responses) await expectError(response, 404, 'session_not_found');
      expect(liveRows(lib)).toBe(before);
    },
  );

  it.each(['owner', 'admin'] as const)(
    'by the %s who is not the host answers 403 on read, end and display link',
    async (who) => {
      // Given
      const lib = await newLibrary(world);
      const { id } = await startSession(lib, 'editor');
      const before = liveRows(lib);

      // When
      const responses = [
        await read(lib, who, id),
        await end(lib, who, id),
        await link(lib, who, id),
      ];

      // Then
      for (const response of responses) await expectError(response, 403, 'forbidden');
      expect(liveRows(lib)).toBe(before);
    },
  );
});

describe('POST .../sessions/:sessionId/end (AC-6)', () => {
  it('by the host ends the session, frees the code and drops it from the manager', async () => {
    // Given
    let at = Date.parse('2026-12-24T17:00:00.000Z');
    const sessions = new SessionManager();
    const lib = await createHost({ now: () => at, sessionManager: sessions });
    const { id } = await startSession(lib);
    at += 60_000;

    // When
    const response = await end(lib, 'owner', id);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(sessionResponse.parse(await response.json()).session).toMatchObject({
      status: 'ended',
      joinCode: null,
    });
    expect(sessionRow(lib, id)).toMatchObject({
      status: 'ended',
      join_code: null,
      ended_at: at,
      ended_reason: 'host',
    });
    expect(sessions.get(id)).toBeUndefined();

    // When ended again, later
    const firstEnd = sessionRow(lib, id);
    at += 60_000;
    const again = await end(lib, 'owner', id);
    const afterwards = await read(lib, 'owner', id);

    // Then
    expect(again.status).toBe(200);
    expect(sessionRow(lib, id)).toEqual(firstEnd);
    expect(await afterwards.json()).toMatchObject({
      session: { status: 'ended', joinCode: null },
    });
  });

  it('ends a session the manager does not hold', async () => {
    // Given
    const lib = await newLibrary(world);
    const { id } = await startSession(lib);
    manager.remove(id);

    // When
    const response = await end(lib, 'owner', id);

    // Then
    expect(response.status).toBe(200);
    expect(sessionRow(lib, id)).toMatchObject({
      status: 'ended',
      join_code: null,
      ended_reason: 'host',
    });
  });

  it.each([
    {
      label: 'an invalid body and an unknown session',
      who: 'editor' as const,
      id: UNKNOWN_ID,
      body: { a: 1 },
      status: 400,
      code: 'validation_failed',
    },
    {
      label: 'an invalid body by a caller who is not the host',
      who: 'admin' as const,
      body: { a: 1 },
      status: 400,
      code: 'validation_failed',
    },
    {
      label: 'an invalid body by a viewer',
      who: 'viewer' as const,
      body: { a: 1 },
      status: 403,
      code: 'forbidden',
    },
    {
      label: 'an unknown session by a caller who hosts nothing',
      who: 'admin' as const,
      id: UNKNOWN_ID,
      body: {},
      status: 404,
      code: 'session_not_found',
    },
  ])('with $label answers $status and changes nothing', async ({ who, id, body, status, code }) => {
    // Given
    const lib = await newLibrary(world);
    const started = await startSession(lib, 'editor');
    const before = liveRows(lib);

    // When
    const ended = await end(lib, who, id ?? started.id, { body });
    const linked = await link(lib, who, id ?? started.id, { body });

    // Then
    await expectError(ended, status, code);
    await expectError(linked, status, code);
    expect(liveRows(lib)).toBe(before);
  });
});

describe('POST .../sessions/:sessionId/display-link (AC-7)', () => {
  it('by the host answers a /display/ url and stores only the hash of its token', async () => {
    // Given
    const lib = await newLibrary(world);
    const { id } = await startSession(lib);

    // When
    const response = await link(lib, 'owner', id);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const { url } = displayLinkResponse.parse(await response.json());
    const token = url.slice('/display/'.length);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(sessionRow(lib, id)?.display_token_hash).toBe(sha256(token));
    expect(JSON.stringify(sessionRow(lib, id))).not.toContain(token);
  });

  it('replaces the token of that session only', async () => {
    // Given
    const lib = await newLibrary(world);
    const a = await startSession(lib);
    const b = await startSession(lib);
    const oldA = await displayToken(lib, a.id);
    const tokenB = await displayToken(lib, b.id);

    // When
    const newA = await displayToken(lib, a.id);

    // Then
    await expectError(await exchange(world.h, oldA), 404, 'session_not_found');
    expect(await (await exchange(world.h, newA)).json()).toEqual({ sessionId: a.id });
    expect(await (await exchange(world.h, tokenB)).json()).toEqual({ sessionId: b.id });
  });

  it('for an ended session answers 403 to others and 409 session_ended to the host', async () => {
    // Given
    const lib = await newLibrary(world);
    const { id } = await startSession(lib, 'editor');
    await displayToken(lib, id, 'editor');
    await end(lib, 'editor', id);
    const before = liveRows(lib);

    // When
    const other = await link(lib, 'admin', id);
    const host = await link(lib, 'editor', id);
    const invalid = await link(lib, 'editor', id, { body: { a: 1 } });

    // Then
    await expectError(other, 403, 'forbidden');
    await expectError(host, 409, 'session_ended');
    await expectError(invalid, 400, 'validation_failed');
    expect(liveRows(lib)).toBe(before);
  });
});

/** No route makes a session `live` before #36, so the status is written directly. */
describe('a live session is still active (AC-3, AC-4, AC-6, AC-7, AC-8, AC-12)', () => {
  async function startLive(): Promise<Started & { lib: Library }> {
    const lib = await newLibrary(world);
    const started = await startSession(lib);
    lib.w.h.sqlite.prepare("UPDATE sessions SET status = 'live' WHERE id = ?").run(started.id);
    return { ...started, lib };
  }

  it('refuses a second start with 409 session_already_active and its id', async () => {
    // Given
    const { lib, id, presentationId } = await startLive();

    // When
    const response = await startCall(lib, 'owner', presentationId);

    // Then
    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('session_already_active');
    expect(error.details?.[0]?.meta).toEqual({ sessionId: id });
  });

  it('is listed with status live', async () => {
    // Given
    const { lib, id } = await startLive();

    // When
    const sessions = await listOf(lib);

    // Then
    expect(sessions).toEqual([expect.objectContaining({ id, status: 'live' })]);
  });

  it('is read by its host with status live and its code', async () => {
    // Given
    const { lib, id, code } = await startLive();

    // When
    const response = await read(lib, 'owner', id);

    // Then
    expect(await response.json()).toMatchObject({ session: { status: 'live', joinCode: code } });
  });

  it('is joinable by its code', async () => {
    // Given
    const { id, code } = await startLive();

    // When
    const body = await lookupBody(await lookup(world.h, code));

    // Then
    expect(body).toMatchObject({ sessionId: id, joinable: true });
  });

  it('gets a display link that can be exchanged', async () => {
    // Given
    const { lib, id } = await startLive();

    // When
    const response = await exchange(world.h, await displayToken(lib, id));

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessionId: id });
  });

  it('is ended by its host', async () => {
    // Given
    const { lib, id } = await startLive();

    // When
    const response = await end(lib, 'owner', id);

    // Then
    expect(response.status).toBe(200);
    expect(sessionRow(lib, id)).toMatchObject({ status: 'ended', join_code: null });
  });
});
