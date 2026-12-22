import { memberListResponse, memberResponse, workspaceResponse } from '@synapse/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createOutboxStore } from '../mail/outbox-transport.js';
import { TEST_ORIGIN, createTestDatabase, createTestMail } from '../test-support.js';
import { requireWorkspace } from './require-workspace.js';
import { createWorkspaceRepository, type WorkspaceRepository } from './workspace-repository.js';

const AT = 1_700_000_000_000;
const WS = '20000000-0000-4000-8000-000000000001';
const PERSONAL = '20000000-0000-4000-8000-000000000002';
const ids = {
  owner: '00000000-0000-4000-8000-0000000000a1',
  admin: '00000000-0000-4000-8000-0000000000a2',
  editor: '00000000-0000-4000-8000-0000000000a3',
  viewer: '00000000-0000-4000-8000-0000000000a4',
  outsider: '00000000-0000-4000-8000-0000000000a5',
};
type Who = keyof typeof ids;

let app: App;
let lines: string[];
let who: Who | null;
let sqlite: ReturnType<typeof createTestDatabase>['sqlite'];
let repositoryOverride: ((real: WorkspaceRepository) => WorkspaceRepository) | undefined;

function build(): void {
  lines = [];
  const logger = createLogger({ level: 'debug', write: (line) => lines.push(line) });
  const config = loadConfig({
    NODE_ENV: 'test',
    PUBLIC_ORIGIN: TEST_ORIGIN,
    STATIC_DIR: 'static-test',
  });
  const database = createTestDatabase();
  sqlite = database.sqlite;
  const insertUser = sqlite.prepare(
    'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  );
  for (const [name, id] of Object.entries(ids)) {
    insertUser.run(id, `${name}@example.test`, `User ${name}`, AT, AT);
  }
  const insertWorkspace = sqlite.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?)');
  insertWorkspace.run(WS, 'Training team', 'organization', ids.owner, AT, AT);
  insertWorkspace.run(PERSONAL, 'Personal', 'personal', ids.outsider, AT, AT);
  const insertMember = sqlite.prepare('INSERT INTO memberships VALUES (?, ?, ?, ?, ?)');
  insertMember.run(WS, ids.owner, 'owner', AT, AT);
  insertMember.run(WS, ids.admin, 'admin', AT + 1, AT);
  insertMember.run(WS, ids.editor, 'editor', AT + 2, AT);
  insertMember.run(WS, ids.viewer, 'viewer', AT + 3, AT);
  insertMember.run(PERSONAL, ids.outsider, 'owner', AT, AT);
  const outbox = createOutboxStore();
  const auth: AuthGateway = {
    handler: () => Promise.resolve(new Response(null, { status: 404 })),
    getSession: () =>
      Promise.resolve(
        who
          ? {
              user: {
                id: ids[who],
                email: `${who}@example.test`,
                displayName: `User ${who}`,
                emailVerified: true,
              },
              session: { id: 's1', userId: ids[who], expiresAt: new Date(AT + 1_000_000) },
              headers: new Headers(),
            }
          : null,
      ),
  };
  const real = createWorkspaceRepository(database.db);
  app = createApp({
    config,
    logger,
    db: database.db,
    mail: createTestMail(config, logger, outbox),
    outbox,
    auth,
    createWorkspaceLimiter: false,
    workspaceRepository: repositoryOverride ? repositoryOverride(real) : real,
    registerWorkspaceRoutes: (router) => {
      router.get('/hook', requireWorkspace('members.manage'), (c) =>
        c.json({ id: c.get('workspace').id, role: c.get('role') }),
      );
    },
  });
}

beforeEach(() => {
  who = 'owner';
  repositoryOverride = undefined;
  build();
});

const call = (method: string, path: string, body?: unknown, origin: string | null = TEST_ORIGIN) =>
  app.request(`/api/workspaces/${path}`, {
    method,
    headers: {
      ...(origin ? { Origin: origin } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });

const codeOf = async (response: Response): Promise<string> =>
  ((await response.json()) as { error: { code: string } }).error.code;

const roleOf = (userId: string, workspaceId = WS): string | undefined =>
  (
    sqlite
      .prepare('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?')
      .get(workspaceId, userId) as { role: string } | undefined
  )?.role;

const nameOf = (): string =>
  (sqlite.prepare('SELECT name FROM workspaces WHERE id = ?').get(WS) as { name: string }).name;

describe('check order', () => {
  it('answers 401 for no session before looking at the workspace', async () => {
    who = null;

    const response = await call('POST', `${'x'.repeat(200)}/transfer`, { userId: ids.admin });

    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe('unauthenticated');
  });

  it('answers 403 origin_rejected for a foreign Origin before 401', async () => {
    who = null;

    const response = await call('PATCH', WS, { name: 'X' }, 'https://evil.example');

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('origin_rejected');
  });

  it('answers 404 workspace_not_found for a non-member before validating the body', async () => {
    who = 'outsider';

    const response = await call('PATCH', WS, '{}');

    expect(response.status).toBe(404);
    expect(await codeOf(response)).toBe('workspace_not_found');
    expect(nameOf()).toBe('Training team');
  });

  it.each(['abc', 'x'.repeat(200), '20000000-0000-4000-8000-0000000000ff'])(
    'answers the same 404 for the id %s',
    async (id) => {
      who = 'outsider';

      const response = await call('GET', id);

      expect(response.status).toBe(404);
      expect(await codeOf(response)).toBe('workspace_not_found');
    },
  );

  it('answers 403 before 400 for an editor with an invalid body', async () => {
    who = 'editor';

    const response = await call('PATCH', `${WS}/members/${ids.viewer}`, { role: 'owner' });

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('forbidden');
  });

  it('answers 400 before the route rules for an invalid role and a non-uuid member', async () => {
    const response = await call('PATCH', `${WS}/members/abc`, { role: 'owner' });

    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe('validation_failed');
  });

  it('answers 404 member_not_found for a non-uuid member with a valid body', async () => {
    const response = await call('PATCH', `${WS}/members/abc`, { role: 'viewer' });

    expect(response.status).toBe(404);
    expect(await codeOf(response)).toBe('member_not_found');
  });
});

describe('the registration hook', () => {
  it('mounts a route registered through the hook under the sub-router', async () => {
    who = 'admin';

    const response = await call('GET', `${WS}/hook`);

    expect(await response.json()).toEqual({ id: WS, role: 'admin' });
  });

  it.each([
    ['a non-member', 'outsider', 404, 'workspace_not_found'],
    ['an editor', 'editor', 403, 'forbidden'],
    ['no session', null, 401, 'unauthenticated'],
  ] as const)('runs the guard of a hook route for %s', async (_name, caller, status, code) => {
    who = caller;

    const response = await call('GET', `${WS}/hook`);

    expect(response.status).toBe(status);
    expect(await codeOf(response)).toBe(code);
  });

  it('keeps the twelve story routes plus the hook route on the sub-router', () => {
    const routes = app.routes.filter((route) =>
      route.path.startsWith('/api/workspaces/:workspaceId'),
    );
    const handlers = routes.filter((route) => route.method !== 'ALL');

    expect(handlers.length).toBeGreaterThanOrEqual(13);
  });
});

describe('GET /api/workspaces/:workspaceId', () => {
  it('returns the workspace with the caller role and no-store caching', async () => {
    who = 'admin';

    const response = await call('GET', WS);
    const body = workspaceResponse.parse(await response.json());

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(body.workspace).toMatchObject({
      id: WS,
      name: 'Training team',
      kind: 'organization',
      role: 'admin',
      memberCount: 4,
      owner: { id: ids.owner, displayName: 'User owner' },
    });
  });
});

describe('PATCH /api/workspaces/:workspaceId', () => {
  it('renames with a trimmed name and logs ids only', async () => {
    const response = await call('PATCH', WS, { name: '  Secret new name  ' });
    const body = workspaceResponse.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.workspace.name).toBe('Secret new name');
    expect(nameOf()).toBe('Secret new name');
    const text = lines.join('\n');
    expect(text).toContain('workspace_renamed');
    expect(text).not.toContain('Secret new name');
    expect(text).not.toContain('owner@example.test');
  });

  it.each([
    ['empty', { name: '' }, [{ path: 'name', message: 'Workspace name is required.' }]],
    ['unknown key', { name: 'Ok', extra: 1 }, [{ path: '', message: 'Unrecognized field.' }]],
    ['not json', 'nope', [{ path: '', message: 'Body must be valid JSON.' }]],
  ])('answers 400 for %s with details and keeps the name', async (_name, body, details) => {
    const response = await call('PATCH', WS, body);

    expect(response.status).toBe(400);
    const error = ((await response.json()) as { error: { code: string; details: unknown } }).error;
    expect(error.code).toBe('validation_failed');
    expect(error.details).toEqual(details);
    expect(nameOf()).toBe('Training team');
  });

  it.each(['admin', 'editor', 'viewer'] as const)('answers 403 for the %s', async (role) => {
    who = role;

    const response = await call('PATCH', WS, { name: 'Other' });

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('forbidden');
    expect(nameOf()).toBe('Training team');
  });
});

describe('DELETE /api/workspaces/:workspaceId', () => {
  it('deletes with the padded exact name and answers 204 with no body', async () => {
    const response = await call('DELETE', WS, { confirmName: '  Training team  ' });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(
      sqlite.prepare('SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ?').get(WS),
    ).toEqual({ n: 0 });
    who = 'admin';
    expect((await call('GET', WS)).status).toBe(404);
  });

  it('answers 400 confirmation_mismatch for a name that differs in case', async () => {
    const response = await call('DELETE', WS, { confirmName: 'training team' });

    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe('confirmation_mismatch');
    expect(nameOf()).toBe('Training team');
  });

  it.each([
    ['no body', undefined],
    ['an empty object', {}],
    ['an unknown key', { confirmName: 'Training team', extra: true }],
  ])('answers 400 validation_failed for %s', async (_name, body) => {
    const response = await call('DELETE', WS, body);

    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe('validation_failed');
    expect(nameOf()).toBe('Training team');
  });

  it('answers 403 for an admin', async () => {
    who = 'admin';

    const response = await call('DELETE', WS, { confirmName: 'Training team' });

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('forbidden');
    expect(nameOf()).toBe('Training team');
  });
});

describe('POST /api/workspaces/:workspaceId/leave', () => {
  it.each(['admin', 'editor', 'viewer'] as const)(
    'lets the %s leave, ignoring a body',
    async (role) => {
      who = role;

      const response = await call('POST', `${WS}/leave`, { anything: 1 });

      expect(response.status).toBe(204);
      expect(roleOf(ids[role])).toBeUndefined();
      expect((await call('GET', WS)).status).toBe(404);
    },
  );

  it('answers 409 owner_cannot_leave for the owner', async () => {
    const response = await call('POST', `${WS}/leave`);

    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe('owner_cannot_leave');
    expect(roleOf(ids.owner)).toBe('owner');
  });

  it('answers 403 forbidden for a personal workspace', async () => {
    who = 'outsider';

    const response = await call('POST', `${PERSONAL}/leave`);

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('forbidden');
    expect(roleOf(ids.outsider, PERSONAL)).toBe('owner');
  });
});

describe('POST /api/workspaces/:workspaceId/transfer', () => {
  it('transfers to a member and answers with the caller as admin', async () => {
    const response = await call('POST', `${WS}/transfer`, { userId: ids.viewer });
    const body = workspaceResponse.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.workspace).toMatchObject({ role: 'admin', owner: { id: ids.viewer } });
    expect(roleOf(ids.viewer)).toBe('owner');
    expect(roleOf(ids.owner)).toBe('admin');
  });

  it('gives the new owner the rights and takes them from the old one', async () => {
    const transfer = await call('POST', `${WS}/transfer`, { userId: ids.admin });
    expect(transfer.status).toBe(200);

    expect((await call('PATCH', WS, { name: 'Again' })).status).toBe(403);
    who = 'admin';
    expect((await call('PATCH', WS, { name: 'Again' })).status).toBe(200);
  });

  it('answers 404 member_not_found for a user outside the workspace', async () => {
    const response = await call('POST', `${WS}/transfer`, { userId: ids.outsider });

    expect(response.status).toBe(404);
    expect(await codeOf(response)).toBe('member_not_found');
  });

  it('answers 409 cannot_modify_self for the caller', async () => {
    const response = await call('POST', `${WS}/transfer`, { userId: ids.owner });

    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe('cannot_modify_self');
  });

  it.each([
    ['a non-uuid', { userId: 'abc' }],
    ['a missing userId', {}],
    ['an unknown key', { userId: ids.viewer, extra: 1 }],
  ])('answers 400 for %s', async (_name, body) => {
    const response = await call('POST', `${WS}/transfer`, body);

    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe('validation_failed');
    expect(roleOf(ids.owner)).toBe('owner');
  });

  it('answers 500 internal_error and changes nothing when the promotion fails', async () => {
    repositoryOverride = (real) => ({
      ...real,
      transaction: (work) =>
        real.transaction((tx) =>
          work({
            ...tx,
            setMemberRole: (workspaceId, userId, role, at) => {
              if (role === 'owner') throw new Error('boom');
              tx.setMemberRole(workspaceId, userId, role, at);
            },
          }),
        ),
    });
    build();

    const response = await call('POST', `${WS}/transfer`, { userId: ids.viewer });

    expect(response.status).toBe(500);
    expect(await codeOf(response)).toBe('internal_error');
    expect(roleOf(ids.owner)).toBe('owner');
    expect(roleOf(ids.viewer)).toBe('viewer');
  });

  it('answers 403 for a personal workspace owner', async () => {
    who = 'outsider';

    const response = await call('POST', `${PERSONAL}/transfer`, { userId: ids.owner });

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('forbidden');
  });
});

describe('GET /api/workspaces/:workspaceId/members', () => {
  it('lists the members, the owner first, with no-store caching', async () => {
    who = 'viewer';

    const response = await call('GET', `${WS}/members`);
    const body = memberListResponse.parse(await response.json());

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(body.members.map((member) => member.role)).toEqual([
      'owner',
      'admin',
      'editor',
      'viewer',
    ]);
    expect(body.members[0]).toMatchObject({ userId: ids.owner, email: 'owner@example.test' });
  });

  it('lists only the owner of a personal workspace', async () => {
    who = 'outsider';

    const body = memberListResponse.parse(await (await call('GET', `${PERSONAL}/members`)).json());

    expect(body.members.map((member) => member.userId)).toEqual([ids.outsider]);
  });
});

describe('PATCH /api/workspaces/:workspaceId/members/:userId', () => {
  it('lets an admin change a role and logs ids only', async () => {
    who = 'admin';

    const response = await call('PATCH', `${WS}/members/${ids.viewer}`, { role: 'editor' });
    const body = memberResponse.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.member).toMatchObject({ userId: ids.viewer, role: 'editor' });
    expect(roleOf(ids.viewer)).toBe('editor');
    const text = lines.join('\n');
    expect(text).toContain('member_role_changed');
    expect(text).not.toContain('@example.test');
    expect(text).not.toContain('User viewer');
    expect(text).not.toContain('User admin');
  });

  it.each([
    ['the owner', ids.owner, 403, 'cannot_modify_owner'],
    ['the caller', ids.admin, 409, 'cannot_modify_self'],
    ['an outsider', ids.outsider, 404, 'member_not_found'],
  ])('refuses %s as target', async (_name, target, status, code) => {
    who = 'admin';

    const response = await call('PATCH', `${WS}/members/${target}`, { role: 'viewer' });

    expect(response.status).toBe(status);
    expect(await codeOf(response)).toBe(code);
  });

  it('answers 403 cannot_modify_owner when the owner targets themselves', async () => {
    const response = await call('PATCH', `${WS}/members/${ids.owner}`, { role: 'viewer' });

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('cannot_modify_owner');
  });

  it.each([{ role: 'owner' }, { role: 'superuser' }, {}, { role: 'editor', extra: true }])(
    'answers 400 for the body %j',
    async (body) => {
      const response = await call('PATCH', `${WS}/members/${ids.viewer}`, body);

      expect(response.status).toBe(400);
      expect(await codeOf(response)).toBe('validation_failed');
      expect(roleOf(ids.viewer)).toBe('viewer');
    },
  );

  it('answers 403 for a personal workspace owner', async () => {
    who = 'outsider';

    const response = await call('PATCH', `${PERSONAL}/members/${ids.outsider}`, { role: 'viewer' });

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('forbidden');
  });

  it('applies a role change on the next request with the same session', async () => {
    who = 'admin';
    expect((await call('PATCH', `${WS}/members/${ids.viewer}`, { role: 'editor' })).status).toBe(
      200,
    );
    who = 'owner';
    const demotion = await call('PATCH', `${WS}/members/${ids.admin}`, { role: 'viewer' });
    expect(demotion.status).toBe(200);
    who = 'admin';

    expect((await call('PATCH', `${WS}/members/${ids.viewer}`, { role: 'editor' })).status).toBe(
      403,
    );
    expect(workspaceResponse.parse(await (await call('GET', WS)).json()).workspace.role).toBe(
      'viewer',
    );
  });
});

describe('DELETE /api/workspaces/:workspaceId/members/:userId', () => {
  it('lets an admin remove an editor, who then gets 404', async () => {
    who = 'admin';

    const response = await call('DELETE', `${WS}/members/${ids.editor}`);

    expect(response.status).toBe(204);
    expect(roleOf(ids.editor)).toBeUndefined();
    who = 'editor';
    expect((await call('GET', `${WS}/members`)).status).toBe(404);
    expect(lines.join('\n')).toContain('member_removed');
  });

  it.each([
    ['the owner', ids.owner, 403, 'cannot_modify_owner'],
    ['the caller', ids.admin, 409, 'cannot_modify_self'],
    ['an outsider', ids.outsider, 404, 'member_not_found'],
    ['a non-uuid', 'abc', 404, 'member_not_found'],
  ])('refuses %s as target', async (_name, target, status, code) => {
    who = 'admin';

    const response = await call('DELETE', `${WS}/members/${target}`);

    expect(response.status).toBe(status);
    expect(await codeOf(response)).toBe(code);
  });

  it('answers 403 for an editor and removes nothing', async () => {
    who = 'editor';

    expect((await call('DELETE', `${WS}/members/${ids.viewer}`)).status).toBe(403);
    expect(roleOf(ids.viewer)).toBe('viewer');
  });
});
