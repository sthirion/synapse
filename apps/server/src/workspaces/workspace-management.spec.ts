import {
  memberListResponse,
  memberResponse,
  workspaceListResponse,
  workspaceResponse,
  type WorkspaceResponse,
} from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { createApp, type App } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import {
  TEST_ORIGIN,
  TEST_PASSWORD,
  createAuthHarness,
  createTestMail,
  headersWithoutVolatile,
  logEntries,
  sessionCookiePair,
  trackHarnesses,
  withCookie,
  type AuthHarness,
} from '../test-support.js';
import { requireWorkspace } from './require-workspace.js';
import { createWorkspaceRepository, type WorkspaceRepository } from './workspace-repository.js';

const track = trackHarnesses([TEST_PASSWORD]);

const NOW = 1_700_000_000_000;
const WORKSPACE_ROUTE_PREFIX = '/api/workspaces/:workspaceId';
const MISSING_STRING_MESSAGE = 'Invalid input: expected string, received undefined';
const UNKNOWN_ID = '20000000-0000-4000-8000-0000000000ff';

type Role = 'owner' | 'admin' | 'editor' | 'viewer';
type Who = Role | 'outsider';
const ROLES: Role[] = ['owner', 'admin', 'editor', 'viewer'];

interface Person {
  email: string;
  name: string;
  cookie: string;
  id: string;
}

interface World {
  h: AuthHarness;
  auth: AuthGateway;
  people: Record<Who, Person>;
  /** The same app and database plus a test route guarded like the story's routes (AC-2). */
  walkApp: App;
}

const HOOK_TEMPLATE = `${WORKSPACE_ROUTE_PREFIX}/hook`;

/** An app over the harness database with an extra hook route and, optionally, another repository. */
function buildApp(h: AuthHarness, auth: AuthGateway, repository?: WorkspaceRepository): App {
  return createApp({
    config: h.config,
    logger: h.logger,
    db: h.db,
    mail: createTestMail(h.config, h.logger, h.outbox),
    outbox: h.outbox,
    auth,
    emailSendLimiter: false,
    signInThrottle: false,
    createWorkspaceLimiter: false,
    ...(repository ? { workspaceRepository: repository } : {}),
    registerWorkspaceRoutes: (router) => {
      router.get('/hook', requireWorkspace('members.manage'), (c) =>
        c.json({ id: c.get('workspace').id }),
      );
    },
  });
}

interface Fixture {
  w: World;
  id: string;
  name: string;
}

const PEOPLE: Record<Who, { email: string; name: string }> = {
  owner: { email: 'olive.owner@example.com', name: 'Olive Owner' },
  // Names do not sort by role, and one starts lowercase, so the order proves a case-insensitive sort.
  admin: { email: 'zoe.admin@example.com', name: 'Zoe Admin' },
  editor: { email: 'adam.editor@example.com', name: 'adam Editor' },
  viewer: { email: 'bella.viewer@example.com', name: 'Bella Viewer' },
  outsider: { email: 'oscar.outsider@example.com', name: 'Oscar Outsider' },
};

// Users and sessions are created once (sign-up hashing is slow); every test makes its own workspace.
let worldPromise: Promise<World> | undefined;

async function buildWorld(): Promise<World> {
  let captured: AuthGateway | undefined;
  const h = createAuthHarness({
    routes: (_app, auth) => {
      captured = auth;
    },
  });
  const people = {} as Record<Who, Person>;
  for (const [who, { email, name }] of Object.entries(PEOPLE) as [Who, (typeof PEOPLE)[Who]][]) {
    const cookie = sessionCookiePair(await h.createVerifiedUser(email, TEST_PASSWORD, name)) ?? '';
    const id = h.queryAll<{ id: string }>('SELECT id FROM users WHERE email = ?', email)[0]?.id;
    if (!cookie || !id || !captured) throw new Error('world setup failed');
    people[who] = { email, name, cookie, id };
  }
  if (!captured) throw new Error('auth gateway not captured');
  return { h, auth: captured, people, walkApp: buildApp(h, captured) };
}

function world(): Promise<World> {
  worldPromise ??= buildWorld();
  return worldPromise.then((w) => {
    track(w.h);
    return w;
  });
}

let counter = 0;

/** An organization workspace owned by `owner` with one admin, one editor and one viewer. */
async function fixture(): Promise<Fixture> {
  const w = await world();
  counter += 1;
  const name = `Quarterly Planning ${counter}`;
  const created = await w.h.post('/api/workspaces', { name }, withCookie(w.people.owner.cookie));
  expect(created.status).toBe(201);
  const id = workspaceResponse.parse(await created.json()).workspace.id;
  const insert = w.h.sqlite.prepare(
    'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  );
  insert.run(id, w.people.admin.id, 'admin', NOW + 1, NOW);
  insert.run(id, w.people.editor.id, 'editor', NOW + 2, NOW);
  insert.run(id, w.people.viewer.id, 'viewer', NOW + 3, NOW);
  return { w, id, name };
}

const personalIdOf = (w: World, who: Who): string =>
  w.h.queryAll<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_user_id = ? AND kind = 'personal'",
    w.people[who].id,
  )[0]?.id ?? '';

async function call(
  w: World,
  who: Who | null,
  method: string,
  path: string,
  body?: unknown,
  via?: App,
  /** `null` sends no Origin header. */
  origin: string | null = TEST_ORIGIN,
): Promise<Response> {
  const headers: Record<string, string> = origin === null ? {} : { Origin: origin };
  if (who) headers['Cookie'] = w.people[who].cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const init: RequestInit = {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  };
  return via ? via.request(path, init) : w.h.send(path, init);
}

interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: { path: string; message: string }[];
  };
}

const errorOf = async (response: Response): Promise<ErrorBody['error']> =>
  ((await response.clone().json()) as ErrorBody).error;

const wsPath = (f: Fixture, suffix = ''): string => `/api/workspaces/${f.id}${suffix}`;

const roleOf = (f: Fixture, who: Who): string | undefined =>
  f.w.h.queryAll<{ role: string }>(
    'SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?',
    f.id,
    f.w.people[who].id,
  )[0]?.role;

const workspaceRow = (f: Fixture) =>
  f.w.h.queryAll<{ name: string; owner_user_id: string; updated_at: number }>(
    'SELECT name, owner_user_id, updated_at FROM workspaces WHERE id = ?',
    f.id,
  )[0];

const countOf = (f: Fixture, table: string): number =>
  f.w.h.queryAll<{ n: number }>(
    `SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ?`,
    f.id,
  )[0]?.n ?? Number.NaN;

/** The ids in `GET /api/workspaces` for one person. */
async function listedIds(f: Fixture, who: Who): Promise<string[]> {
  const response = await call(f.w, who, 'GET', '/api/workspaces');
  expect(response.status).toBe(200);
  return workspaceListResponse.parse(await response.json()).workspaces.map((ws) => ws.id);
}

/** Everything the story's routes can change in one workspace, to prove a refusal changed nothing. */
const snapshot = (f: Fixture): string =>
  JSON.stringify({
    workspace: f.w.h.queryAll('SELECT * FROM workspaces WHERE id = ?', f.id),
    memberships: f.w.h.queryAll(
      'SELECT * FROM memberships WHERE workspace_id = ? ORDER BY user_id',
      f.id,
    ),
  });

const insertInvitation = (f: Fixture): void => {
  f.w.h.sqlite
    .prepare(
      "INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by_user_id, expires_at, created_at) VALUES (?, ?, ?, 'viewer', ?, ?, ?, ?)",
    )
    .run(`inv-${f.id}`, f.id, 'pending@example.com', `hash-${f.id}`, f.w.people.owner.id, NOW, NOW);
};

interface RouteSpec {
  method: string;
  template: string;
  body: (f: Fixture) => unknown;
  allowed: Role[];
  success: number;
  /** Refusals that are not `403 forbidden`. */
  override?: Partial<Record<Role, [number, string]>>;
  /** The success call needs a real pending invitation id in `:invitationId`. */
  needsInvitation?: boolean;
}

const BOTH = ['owner', 'admin'] as Role[];
const ROUTES: RouteSpec[] = [
  {
    method: 'GET',
    template: WORKSPACE_ROUTE_PREFIX,
    body: () => undefined,
    allowed: ROLES,
    success: 200,
  },
  {
    method: 'PATCH',
    template: WORKSPACE_ROUTE_PREFIX,
    body: () => ({ name: 'Renamed workspace' }),
    allowed: ['owner'],
    success: 200,
  },
  {
    method: 'DELETE',
    template: WORKSPACE_ROUTE_PREFIX,
    body: (f) => ({ confirmName: f.name }),
    allowed: ['owner'],
    success: 204,
  },
  {
    method: 'POST',
    template: `${WORKSPACE_ROUTE_PREFIX}/leave`,
    body: () => undefined,
    allowed: ['admin', 'editor', 'viewer'],
    success: 204,
    override: { owner: [409, 'owner_cannot_leave'] },
  },
  {
    method: 'POST',
    template: `${WORKSPACE_ROUTE_PREFIX}/transfer`,
    body: (f) => ({ userId: f.w.people.viewer.id }),
    allowed: ['owner'],
    success: 200,
  },
  {
    method: 'GET',
    template: `${WORKSPACE_ROUTE_PREFIX}/members`,
    body: () => undefined,
    allowed: ROLES,
    success: 200,
  },
  {
    method: 'PATCH',
    template: `${WORKSPACE_ROUTE_PREFIX}/members/:userId`,
    body: () => ({ role: 'editor' }),
    allowed: BOTH,
    success: 200,
  },
  {
    method: 'DELETE',
    template: `${WORKSPACE_ROUTE_PREFIX}/members/:userId`,
    body: () => undefined,
    allowed: BOTH,
    success: 204,
  },
  {
    method: 'GET',
    template: `${WORKSPACE_ROUTE_PREFIX}/invitations`,
    body: () => undefined,
    allowed: BOTH,
    success: 200,
  },
  {
    method: 'POST',
    template: `${WORKSPACE_ROUTE_PREFIX}/invitations`,
    body: () => ({ email: 'invited@example.com', role: 'editor' }),
    allowed: BOTH,
    success: 201,
  },
  {
    method: 'POST',
    template: `${WORKSPACE_ROUTE_PREFIX}/invitations/:invitationId/resend`,
    body: () => undefined,
    allowed: BOTH,
    success: 200,
    needsInvitation: true,
  },
  {
    method: 'DELETE',
    template: `${WORKSPACE_ROUTE_PREFIX}/invitations/:invitationId`,
    body: () => undefined,
    allowed: BOTH,
    success: 204,
    needsInvitation: true,
  },
];

const fill = (template: string, id: string, userId: string): string =>
  template.replace(':workspaceId', id).replace(/:\w+/g, userId);

/** Invites an address as the owner and puts the invitation's id into the route's path. */
async function pathWithInvitation(route: { template: string }, f: Fixture): Promise<string> {
  const created = await call(f.w, 'owner', 'POST', wsPath(f, '/invitations'), {
    email: 'pending-route@example.com',
    role: 'viewer',
  });
  const { invitation } = (await created.json()) as { invitation: { id: string } };
  return route.template.replace(':workspaceId', f.id).replace(':invitationId', invitation.id);
}

const pathOf = (route: { template: string }, f: Fixture): string =>
  fill(route.template, f.id, f.w.people.viewer.id);

const routeName = (route: { method: string; template: string }): string =>
  `${route.method} ${route.template.replace(WORKSPACE_ROUTE_PREFIX, '/api/workspaces/:id')}`;

/** The real method + path handlers of the sub-router: middleware `ALL` entries are filtered out. */
function discoverRoutes(app: App): { method: string; template: string }[] {
  const seen = new Map<string, { method: string; template: string }>();
  for (const route of app.routes) {
    if (route.method === 'ALL' || !route.path.startsWith(WORKSPACE_ROUTE_PREFIX)) continue;
    const template = route.path.length > 1 ? route.path.replace(/\/$/, '') : route.path;
    seen.set(`${route.method} ${template}`, { method: route.method, template });
  }
  return [...seen.values()];
}

/** Discovery runs on an app that also carries the AC-2 hook route, so the walks cover it too. */
function discoverWithHook(): { method: string; template: string }[] {
  const captured: { auth?: AuthGateway } = {};
  const probe = createAuthHarness({
    routes: (_app, auth) => {
      captured.auth = auth;
    },
  });
  if (!captured.auth) throw new Error('auth gateway not captured');
  return discoverRoutes(buildApp(probe, captured.auth));
}

const discovered = discoverWithHook();

const bodyForRoute = (route: { method: string; template: string }, f: Fixture): unknown => {
  const known = ROUTES.find((r) => r.method === route.method && r.template === route.template);
  if (known) return known.body(f);
  return route.method === 'GET' ? undefined : {};
};

describe('AC-3 workspace id 404 route walk', () => {
  it('AC-3 the walk finds the twelve workspace routes and the AC-2 hook route', () => {
    // Given
    const keys = discovered.map(routeName);

    // When
    const missing = [...ROUTES, { method: 'GET', template: HOOK_TEMPLATE }]
      .map(routeName)
      .filter((key) => !keys.includes(key));

    // Then
    expect(missing).toEqual([]);
    expect(discovered.length).toBeGreaterThanOrEqual(13);
  });

  it.each(discovered.map((route) => [routeName(route), route] as const))(
    'AC-3 %s answers one identical 404 workspace_not_found for non-member, unknown, malformed and uppercase ids',
    async (_name, route) => {
      // Given
      const f = await fixture();
      const before = snapshot(f);
      const upper = f.id.toUpperCase();
      expect(upper).not.toBe(f.id);
      const attempts: [Who, string][] = [
        ['outsider', f.id],
        ['outsider', UNKNOWN_ID],
        ['outsider', 'abc'],
        ['outsider', 'x'.repeat(200)],
        ['outsider', upper],
        ['outsider', personalIdOf(f.w, 'admin')],
        ['owner', UNKNOWN_ID],
        ['owner', 'abc'],
        ['owner', upper],
      ];

      // When
      const responses: Response[] = [];
      for (const [who, id] of attempts) {
        const path = fill(route.template, id, f.w.people.viewer.id);
        responses.push(
          await call(f.w, who, route.method, path, bodyForRoute(route, f), f.w.walkApp),
        );
      }

      // Then
      const first = responses[0] as Response;
      const firstBody = await first.clone().text();
      for (const response of responses) {
        expect(response.status).toBe(404);
        expect((await errorOf(response)).code).toBe('workspace_not_found');
        expect(headersWithoutVolatile(response)).toEqual(headersWithoutVolatile(first));
        expect(await response.clone().text()).toBe(firstBody);
      }
      expect(snapshot(f)).toBe(before);
    },
  );

  it.each(discovered.map((route) => [routeName(route), route] as const))(
    'AC-3 %s answers 401 unauthenticated without a session, before looking at the workspace',
    async (_name, route) => {
      // Given
      const f = await fixture();

      // When
      const real = await call(
        f.w,
        null,
        route.method,
        pathOf(route, f),
        bodyForRoute(route, f),
        f.w.walkApp,
      );
      const unknown = await call(
        f.w,
        null,
        route.method,
        fill(route.template, UNKNOWN_ID, UNKNOWN_ID),
        bodyForRoute(route, f),
        f.w.walkApp,
      );

      // Then
      expect(real.status).toBe(401);
      expect((await errorOf(real)).code).toBe('unauthenticated');
      expect(unknown.status).toBe(401);
      expect((await errorOf(unknown)).code).toBe('unauthenticated');
    },
  );

  it.each(
    discovered
      .filter((route) => route.method !== 'GET')
      .map((route) => [routeName(route), route] as const),
  )(
    'AC-3 %s answers 403 origin_rejected for a foreign Origin and for no Origin, and changes nothing',
    async (_name, route) => {
      // Given
      const f = await fixture();
      const before = snapshot(f);

      // When
      const foreign = await call(
        f.w,
        'owner',
        route.method,
        pathOf(route, f),
        bodyForRoute(route, f),
        f.w.walkApp,
        'https://evil.example',
      );
      const missing = await call(
        f.w,
        'owner',
        route.method,
        pathOf(route, f),
        bodyForRoute(route, f),
        f.w.walkApp,
        null,
      );

      // Then
      for (const response of [foreign, missing]) {
        expect(response.status).toBe(403);
        expect((await errorOf(response)).code).toBe('origin_rejected');
      }
      expect(snapshot(f)).toBe(before);
    },
  );
});

describe('AC-4 role matrix per route', () => {
  it.each(ROUTES.map((route) => [routeName(route), route] as const))(
    'AC-4 %s refuses the other roles (403 forbidden, or its documented code) and changes nothing',
    async (_name, route) => {
      // Given
      const f = await fixture();
      const before = snapshot(f);

      // When / Then
      for (const role of ROLES.filter((r) => !route.allowed.includes(r))) {
        const response = await call(f.w, role, route.method, pathOf(route, f), route.body(f));
        const [status, code] = route.override?.[role] ?? [403, 'forbidden'];
        expect(response.status, role).toBe(status);
        expect((await errorOf(response)).code, role).toBe(code);
        expect(snapshot(f), role).toBe(before);
      }
    },
  );

  it.each(
    ROUTES.flatMap((route) =>
      route.allowed.map((role) => [`${routeName(route)} as ${role}`, route, role] as const),
    ),
  )('AC-4 %s succeeds', async (_name, route, role) => {
    // Given
    const f = await fixture();

    const path = route.needsInvitation ? await pathWithInvitation(route, f) : pathOf(route, f);

    // When
    const response = await call(f.w, role, route.method, path, route.body(f));

    // Then
    expect(response.status).toBe(route.success);
  });

  it('AC-4 a person who is not a member gets 404, never 403, on a real workspace', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, 'outsider', 'PATCH', wsPath(f), { name: 'Nope' });

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('workspace_not_found');
  });
});

describe('AC-5 personal workspace refusals', () => {
  it.each([
    ['PATCH', '', { name: 'Renamed' }],
    ['DELETE', '', { confirmName: 'Personal' }],
    ['POST', '/leave', undefined],
    ['POST', '/transfer', { userId: 'self' }],
    ['POST', '/transfer', { userId: 'other' }],
    ['PATCH', '/members/self', { role: 'viewer' }],
    ['PATCH', '/members/other', { role: 'viewer' }],
    ['DELETE', '/members/self', undefined],
    ['DELETE', '/members/other', undefined],
  ] as const)(
    'AC-5 %s personal workspace %s answers 403 forbidden for its owner and changes nothing',
    async (method, suffix, body) => {
      // Given
      const w = await world();
      const id = personalIdOf(w, 'outsider');
      expect(id).not.toBe('');
      const me = w.people.outsider.id;
      const state = () =>
        JSON.stringify([
          w.h.queryAll('SELECT * FROM workspaces WHERE id = ?', id),
          w.h.queryAll('SELECT * FROM memberships WHERE workspace_id = ?', id),
        ]);
      const before = state();
      const send =
        body && 'userId' in body ? { userId: body.userId === 'self' ? me : UNKNOWN_ID } : body;

      // When
      const response = await call(
        w,
        'outsider',
        method,
        `/api/workspaces/${id}${suffix.replace('self', me).replace('other', UNKNOWN_ID)}`,
        send,
      );

      // Then
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('forbidden');
      expect(state()).toBe(before);
    },
  );

  it('AC-5 the personal workspace can still be read and its members listed', async () => {
    // Given
    const w = await world();
    const id = personalIdOf(w, 'outsider');
    expect(id).not.toBe('');

    // When
    const read = await call(w, 'outsider', 'GET', `/api/workspaces/${id}`);
    const members = await call(w, 'outsider', 'GET', `/api/workspaces/${id}/members`);

    // Then
    expect(read.status).toBe(200);
    expect(workspaceResponse.parse(await read.json()).workspace).toMatchObject({
      id,
      kind: 'personal',
      role: 'owner',
      memberCount: 1,
    });
    expect(members.status).toBe(200);
    expect(
      memberListResponse.parse(await members.json()).members.map((member) => member.userId),
    ).toEqual([w.people.outsider.id]);
  });
});

describe('AC-6 read a workspace', () => {
  it.each(ROLES)('AC-6 the %s reads the workspace with their own role', async (role) => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, role, 'GET', wsPath(f));

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body: WorkspaceResponse = workspaceResponse.parse(await response.json());
    expect(body.workspace).toMatchObject({
      id: f.id,
      name: f.name,
      kind: 'organization',
      role,
      memberCount: 4,
      owner: { id: f.w.people.owner.id, displayName: PEOPLE.owner.name },
    });
    const createdAt = f.w.h.queryAll<{ created_at: number }>(
      'SELECT created_at FROM workspaces WHERE id = ?',
      f.id,
    )[0]?.created_at;
    expect(body.workspace.createdAt).toBe(new Date(createdAt ?? Number.NaN).toISOString());
    const listResponse = await call(f.w, role, 'GET', '/api/workspaces');
    const listed = workspaceListResponse
      .parse(await listResponse.json())
      .workspaces.find((ws) => ws.id === f.id);
    expect(listed).toEqual(body.workspace);
  });
});

describe('AC-7 rename a workspace', () => {
  it('AC-7 the owner renames with a trimmed name and the row changes', async () => {
    // Given
    const f = await fixture();
    const before = workspaceRow(f);

    // When
    const response = await call(f.w, 'owner', 'PATCH', wsPath(f), { name: '  Fresh name  ' });

    // Then
    expect(response.status).toBe(200);
    expect(workspaceResponse.parse(await response.json()).workspace.name).toBe('Fresh name');
    const after = workspaceRow(f);
    expect(after?.name).toBe('Fresh name');
    expect(after?.updated_at).toBeGreaterThan(before?.updated_at ?? Number.POSITIVE_INFINITY);
  });

  it('AC-7 renaming to the current name answers 200 and keeps the name', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, 'owner', 'PATCH', wsPath(f), { name: f.name });

    // Then
    expect(response.status).toBe(200);
    expect(workspaceResponse.parse(await response.json()).workspace.name).toBe(f.name);
    expect(workspaceRow(f)?.name).toBe(f.name);
  });

  it.each([
    ['empty', { name: '' }, [{ path: 'name', message: 'Workspace name is required.' }]],
    ['missing', {}, [{ path: 'name', message: MISSING_STRING_MESSAGE }]],
    ['blank', { name: '   ' }, [{ path: 'name', message: 'Workspace name is required.' }]],
    [
      'too long',
      { name: 'x'.repeat(81) },
      [{ path: 'name', message: 'Workspace name must be at most 80 characters.' }],
    ],
    [
      'with a control character',
      { name: 'bad\u0007name' },
      [{ path: 'name', message: 'Workspace name must not contain control characters.' }],
    ],
    [
      'with an unknown key',
      { name: 'Ok', extra: 1 },
      [{ path: '', message: 'Unrecognized field.' }],
    ],
    ['not JSON', 'nope', [{ path: '', message: 'Body must be valid JSON.' }]],
  ])(
    'AC-7 a %s name answers 400 validation_failed with details and keeps the name',
    async (_n, body, details) => {
      // Given
      const f = await fixture();

      // When
      const response = await call(f.w, 'owner', 'PATCH', wsPath(f), body);

      // Then
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('validation_failed');
      expect(error.details).toEqual(details);
      expect(workspaceRow(f)?.name).toBe(f.name);
    },
  );
});

describe('AC-8 delete a workspace', () => {
  it('AC-8 the owner deletes with the exact name: 204, rows gone, other workspaces untouched', async () => {
    // Given
    const f = await fixture();
    const other = await fixture();
    insertInvitation(f);

    // When
    const response = await call(f.w, 'owner', 'DELETE', wsPath(f), { confirmName: f.name });

    // Then
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(workspaceRow(f)).toBeUndefined();
    expect(countOf(f, 'memberships')).toBe(0);
    expect(countOf(f, 'invitations')).toBe(0);
    expect(countOf(other, 'memberships')).toBe(4);
    expect(workspaceRow(other)?.name).toBe(other.name);
    expect((await call(f.w, 'admin', 'GET', wsPath(f))).status).toBe(404);
    for (const who of ROLES) {
      expect(await listedIds(f, who), who).not.toContain(f.id);
      expect(await listedIds(f, who), who).toContain(other.id);
    }
  });

  it('AC-8 a name that differs in case answers 400 confirmation_mismatch and deletes nothing', async () => {
    // Given
    const f = await fixture();
    const before = snapshot(f);

    // When
    const response = await call(f.w, 'owner', 'DELETE', wsPath(f), {
      confirmName: f.name.toLowerCase(),
    });

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('confirmation_mismatch');
    expect(snapshot(f)).toBe(before);
  });

  it.each([
    ['no body', undefined, '', 'Body must be valid JSON.'],
    ['an empty object', {}, 'confirmName', MISSING_STRING_MESSAGE],
    ['an empty confirmName', { confirmName: '' }, 'confirmName', 'Workspace name is required.'],
    ['an unknown key', { confirmName: 'x', extra: true }, '', 'Unrecognized field.'],
  ])(
    'AC-8 %s answers 400 validation_failed with details and deletes nothing',
    async (_n, body, path, message) => {
      // Given
      const f = await fixture();
      const before = snapshot(f);

      // When
      const response = await call(f.w, 'owner', 'DELETE', wsPath(f), body);

      // Then
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('validation_failed');
      expect(error.details).toEqual([{ path, message }]);
      expect(snapshot(f)).toBe(before);
    },
  );
});

describe('AC-9 leave a workspace', () => {
  it.each(['admin', 'editor', 'viewer'] as const)(
    'AC-9 the %s leaves: 204, only their membership is removed, then 404',
    async (role) => {
      // Given
      const f = await fixture();

      // When
      const response = await call(f.w, role, 'POST', wsPath(f, '/leave'), { ignored: true });

      // Then
      expect(response.status).toBe(204);
      expect(roleOf(f, role)).toBeUndefined();
      expect(countOf(f, 'memberships')).toBe(3);
      expect(roleOf(f, 'owner')).toBe('owner');
      expect((await call(f.w, role, 'GET', wsPath(f))).status).toBe(404);
    },
  );

  it('AC-9 the owner gets 409 owner_cannot_leave and stays owner', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, 'owner', 'POST', wsPath(f, '/leave'));

    // Then
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('owner_cannot_leave');
    expect(roleOf(f, 'owner')).toBe('owner');
    expect(countOf(f, 'memberships')).toBe(4);
  });
});

describe('AC-10 transfer ownership', () => {
  it('AC-10 transfers to a member: roles swap, the owner column follows and one owner remains', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.viewer.id,
    });

    // Then
    expect(response.status).toBe(200);
    expect(workspaceResponse.parse(await response.json()).workspace).toMatchObject({
      role: 'admin',
      owner: { id: f.w.people.viewer.id },
    });
    expect(roleOf(f, 'viewer')).toBe('owner');
    expect(roleOf(f, 'owner')).toBe('admin');
    expect(workspaceRow(f)?.owner_user_id).toBe(f.w.people.viewer.id);
    expect(
      f.w.h.queryAll<{ n: number }>(
        "SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND role = 'owner'",
        f.id,
      )[0]?.n,
    ).toBe(1);
  });

  it.each(['admin', 'editor'] as const)('AC-10 transfers to the %s', async (target) => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people[target].id,
    });

    // Then
    expect(response.status).toBe(200);
    expect(roleOf(f, target)).toBe('owner');
    expect(roleOf(f, 'owner')).toBe('admin');
    expect(workspaceRow(f)?.owner_user_id).toBe(f.w.people[target].id);
  });

  it('AC-10 after a transfer the new owner can transfer and delete', async () => {
    // Given
    const f = await fixture();
    const moved = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.viewer.id,
    });
    expect(moved.status).toBe(200);

    // When
    const back = await call(f.w, 'viewer', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.owner.id,
    });
    const again = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.viewer.id,
    });
    const deleted = await call(f.w, 'viewer', 'DELETE', wsPath(f), { confirmName: f.name });

    // Then
    expect(back.status).toBe(200);
    expect(again.status).toBe(200);
    expect(deleted.status).toBe(204);
    expect(workspaceRow(f)).toBeUndefined();
  });

  it('AC-10 after a transfer the old owner may leave but not transfer or delete', async () => {
    // Given
    const f = await fixture();
    const moved = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.viewer.id,
    });
    expect(moved.status).toBe(200);

    // When
    const transfer = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.admin.id,
    });
    const remove = await call(f.w, 'owner', 'DELETE', wsPath(f), { confirmName: f.name });
    const leave = await call(f.w, 'owner', 'POST', wsPath(f, '/leave'));

    // Then
    expect(transfer.status).toBe(403);
    expect(remove.status).toBe(403);
    expect(leave.status).toBe(204);
    expect(roleOf(f, 'owner')).toBeUndefined();
    expect(roleOf(f, 'viewer')).toBe('owner');
  });

  it('AC-10 an unknown uuid gets 404 member_not_found', async () => {
    // Given
    const f = await fixture();
    const before = snapshot(f);

    // When
    const response = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: UNKNOWN_ID,
    });

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('member_not_found');
    expect(snapshot(f)).toBe(before);
  });

  it('AC-10 a user who is no member gets 404 member_not_found', async () => {
    // Given
    const f = await fixture();
    const before = snapshot(f);

    // When
    const response = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.outsider.id,
    });

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('member_not_found');
    expect(snapshot(f)).toBe(before);
  });

  it('AC-10 the owner as target gets 409 cannot_modify_self', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.owner.id,
    });

    // Then
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('cannot_modify_self');
    expect(roleOf(f, 'owner')).toBe('owner');
  });

  it.each([
    ['a non-uuid', { userId: 'abc' }, 'userId'],
    ['a missing userId', {}, 'userId'],
    ['an unknown key', { userId: UNKNOWN_ID, extra: 1 }, ''],
  ])('AC-10 %s answers 400 validation_failed with details', async (_n, body, path) => {
    // Given
    const f = await fixture();
    const before = snapshot(f);

    // When
    const response = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), body);

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('validation_failed');
    expect(error.details?.map((detail) => detail.path)).toEqual([path]);
    expect(snapshot(f)).toBe(before);
  });

  it('AC-10 a failure after the demotion rolls everything back and answers 500 internal_error', async () => {
    // Given
    const f = await fixture();
    const real = createWorkspaceRepository(f.w.h.db);
    const failing: WorkspaceRepository = {
      ...real,
      transaction: (work) =>
        real.transaction((tx) =>
          work({
            ...tx,
            setMemberRole: (workspaceId, userId, role, at) => {
              if (role === 'owner') throw new Error('disk full');
              tx.setMemberRole(workspaceId, userId, role, at);
            },
          }),
        ),
    };
    const app = buildApp(f.w.h, f.w.auth, failing);
    const before = snapshot(f);
    const marker = f.w.h.lines.length;

    // When
    const response = await call(
      f.w,
      'owner',
      'POST',
      wsPath(f, '/transfer'),
      { userId: f.w.people.viewer.id },
      app,
    );

    // Then
    expect(response.status).toBe(500);
    const error = await errorOf(response);
    expect(error.code).toBe('internal_error');
    expect(JSON.stringify(error)).not.toContain('disk full');
    expect(snapshot(f)).toBe(before);
    expect(roleOf(f, 'owner')).toBe('owner');
    expect(roleOf(f, 'viewer')).toBe('viewer');
    const text = f.w.h.lines.slice(marker).join('\n');
    expect(text).toContain('unhandled_error');
    const needles = [...Object.values(PEOPLE).flatMap((p) => [p.email, p.name]), f.name];
    for (const needle of needles) expect(text).not.toContain(needle);
  });
});

describe('AC-11 list members', () => {
  it.each(ROLES)(
    'AC-11 the %s sees the owner first, then by name, with emails and joinedAt',
    async (role) => {
      // Given
      const f = await fixture();
      insertInvitation(f);

      // When
      const response = await call(f.w, role, 'GET', wsPath(f, '/members'));

      // Then
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const { members } = memberListResponse.parse(await response.json());
      expect(members.map((member) => member.role)).toEqual(['owner', 'editor', 'viewer', 'admin']);
      expect(members[0]).toMatchObject({
        userId: f.w.people.owner.id,
        email: PEOPLE.owner.email,
        displayName: PEOPLE.owner.name,
      });
      expect(members.map((member) => member.displayName)).toEqual([
        PEOPLE.owner.name,
        PEOPLE.editor.name,
        PEOPLE.viewer.name,
        PEOPLE.admin.name,
      ]);
      expect(members.map((member) => member.email)).not.toContain('pending@example.com');
      expect(members.slice(1).map((member) => member.joinedAt)).toEqual([
        new Date(NOW + 2).toISOString(),
        new Date(NOW + 3).toISOString(),
        new Date(NOW + 1).toISOString(),
      ]);
    },
  );
});

describe('AC-12 change a role', () => {
  it.each(BOTH)('AC-12 the %s changes a viewer to editor and the row follows', async (role) => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, role, 'PATCH', wsPath(f, `/members/${f.w.people.viewer.id}`), {
      role: 'editor',
    });

    // Then
    expect(response.status).toBe(200);
    expect(memberResponse.parse(await response.json()).member).toMatchObject({
      userId: f.w.people.viewer.id,
      role: 'editor',
    });
    expect(roleOf(f, 'viewer')).toBe('editor');
  });

  it('AC-12 setting the current role again answers 200 and writes nothing', async () => {
    // Given
    const f = await fixture();
    const before = snapshot(f);

    // When
    const response = await call(
      f.w,
      'owner',
      'PATCH',
      wsPath(f, `/members/${f.w.people.viewer.id}`),
      {
        role: 'viewer',
      },
    );

    // Then
    expect(response.status).toBe(200);
    expect(memberResponse.parse(await response.json()).member.role).toBe('viewer');
    expect(snapshot(f)).toBe(before);
  });

  it('AC-12 an admin can change another admin', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await call(
      f.w,
      'admin',
      'PATCH',
      wsPath(f, `/members/${f.w.people.editor.id}`),
      {
        role: 'admin',
      },
    );
    const second = await call(
      f.w,
      'admin',
      'PATCH',
      wsPath(f, `/members/${f.w.people.editor.id}`),
      {
        role: 'viewer',
      },
    );

    // Then
    expect(response.status).toBe(200);
    expect(second.status).toBe(200);
    expect(roleOf(f, 'editor')).toBe('viewer');
  });

  it.each([
    ['the owner', 'owner', 403, 'cannot_modify_owner'],
    ['the caller', 'admin', 409, 'cannot_modify_self'],
    ['a user who is no member', 'outsider', 404, 'member_not_found'],
  ] as const)('AC-12 %s as target answers %i %s', async (_n, target, status, code) => {
    // Given
    const f = await fixture();
    const before = snapshot(f);

    // When
    const response = await call(
      f.w,
      'admin',
      'PATCH',
      wsPath(f, `/members/${f.w.people[target].id}`),
      {
        role: 'viewer',
      },
    );

    // Then
    expect(response.status).toBe(status);
    expect((await errorOf(response)).code).toBe(code);
    expect(snapshot(f)).toBe(before);
  });

  it.each([
    ['an unknown uuid', UNKNOWN_ID],
    ['a non-uuid', 'abc'],
  ])('AC-12 %s as target answers 404 member_not_found', async (_n, target) => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, 'owner', 'PATCH', wsPath(f, `/members/${target}`), {
      role: 'viewer',
    });

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('member_not_found');
  });

  it('AC-12 the owner targeting themselves gets 403 cannot_modify_owner', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await call(
      f.w,
      'owner',
      'PATCH',
      wsPath(f, `/members/${f.w.people.owner.id}`),
      {
        role: 'viewer',
      },
    );

    // Then
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('cannot_modify_owner');
  });

  it.each([
    ['owner', { role: 'owner' }],
    ['an unknown role', { role: 'superuser' }],
    ['no role', {}],
    ['an unknown key', { role: 'editor', extra: true }],
  ])('AC-12 %s in the body answers 400 validation_failed with details', async (_n, body) => {
    // Given
    const f = await fixture();

    // When
    const response = await call(
      f.w,
      'owner',
      'PATCH',
      wsPath(f, `/members/${f.w.people.viewer.id}`),
      body,
    );

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('validation_failed');
    expect(error.details?.length).toBeGreaterThan(0);
    expect(roleOf(f, 'viewer')).toBe('viewer');
  });
});

describe('AC-13 remove a member', () => {
  it.each([
    ['owner', 'owner', 'editor'],
    ['admin', 'admin', 'editor'],
    ['admin', 'admin', 'viewer'],
  ] as const)(
    'AC-13 the %s caller (%s) removes the %s: 204, only that row goes, then 404',
    async (_c, caller, target) => {
      // Given
      const f = await fixture();

      // When
      const response = await call(
        f.w,
        caller,
        'DELETE',
        wsPath(f, `/members/${f.w.people[target].id}`),
      );

      // Then
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
      expect(roleOf(f, target)).toBeUndefined();
      expect(countOf(f, 'memberships')).toBe(3);
      expect((await call(f.w, target, 'GET', wsPath(f))).status).toBe(404);
    },
  );

  it('AC-13 an admin removes another admin', async () => {
    // Given
    const f = await fixture();
    f.w.h.sqlite
      .prepare("UPDATE memberships SET role = 'admin' WHERE workspace_id = ? AND user_id = ?")
      .run(f.id, f.w.people.editor.id);

    // When
    const response = await call(
      f.w,
      'admin',
      'DELETE',
      wsPath(f, `/members/${f.w.people.editor.id}`),
    );

    // Then
    expect(response.status).toBe(204);
    expect(roleOf(f, 'editor')).toBeUndefined();
  });

  it.each([
    ['the owner', 'owner', 403, 'cannot_modify_owner'],
    ['the caller', 'admin', 409, 'cannot_modify_self'],
    ['a user who is no member', 'outsider', 404, 'member_not_found'],
  ] as const)('AC-13 %s as target answers %i %s', async (_n, target, status, code) => {
    // Given
    const f = await fixture();
    const before = snapshot(f);

    // When
    const response = await call(
      f.w,
      'admin',
      'DELETE',
      wsPath(f, `/members/${f.w.people[target].id}`),
    );

    // Then
    expect(response.status).toBe(status);
    expect((await errorOf(response)).code).toBe(code);
    expect(snapshot(f)).toBe(before);
  });

  it.each([
    ['an unknown uuid', UNKNOWN_ID],
    ['a non-uuid', 'abc'],
  ])('AC-13 %s as target answers 404 member_not_found', async (_n, target) => {
    // Given
    const f = await fixture();

    // When
    const response = await call(f.w, 'owner', 'DELETE', wsPath(f, `/members/${target}`));

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('member_not_found');
    expect(countOf(f, 'memberships')).toBe(4);
  });
});

describe('AC-14 changes apply on the next request with the same session', () => {
  it('AC-14 a role change applies at once: an editor promoted to admin can manage, then is demoted', async () => {
    // Given
    const f = await fixture();
    const manage = () =>
      call(f.w, 'editor', 'PATCH', wsPath(f, `/members/${f.w.people.viewer.id}`), {
        role: 'editor',
      });
    expect((await manage()).status).toBe(403);

    // When
    const promotion = await call(
      f.w,
      'owner',
      'PATCH',
      wsPath(f, `/members/${f.w.people.editor.id}`),
      { role: 'admin' },
    );
    const promoted = await manage();
    const demotion = await call(
      f.w,
      'owner',
      'PATCH',
      wsPath(f, `/members/${f.w.people.editor.id}`),
      { role: 'viewer' },
    );
    const demoted = await manage();

    // Then
    expect(promotion.status).toBe(200);
    expect(demotion.status).toBe(200);
    expect(promoted.status).toBe(200);
    expect(demoted.status).toBe(403);
    expect(
      workspaceResponse.parse(await (await call(f.w, 'editor', 'GET', wsPath(f))).json()).workspace
        .role,
    ).toBe('viewer');
  });

  it('AC-14 a removed member gets 404 on the next request', async () => {
    // Given
    const f = await fixture();
    expect((await call(f.w, 'viewer', 'GET', wsPath(f))).status).toBe(200);

    // When
    const removal = await call(
      f.w,
      'owner',
      'DELETE',
      wsPath(f, `/members/${f.w.people.viewer.id}`),
    );

    // Then
    expect(removal.status).toBe(204);
    const response = await call(f.w, 'viewer', 'GET', wsPath(f, '/members'));
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('workspace_not_found');
    expect(await listedIds(f, 'viewer')).not.toContain(f.id);
  });

  it('AC-14 a rename shows in the next read of another member', async () => {
    // Given
    const f = await fixture();

    // When
    const rename = await call(f.w, 'owner', 'PATCH', wsPath(f), { name: 'Brand new name' });

    // Then
    expect(rename.status).toBe(200);
    const body = workspaceResponse.parse(
      await (await call(f.w, 'viewer', 'GET', wsPath(f))).json(),
    );
    expect(body.workspace.name).toBe('Brand new name');
  });

  it('AC-14 after a transfer the old owner is refused and the new owner is allowed', async () => {
    // Given
    const f = await fixture();

    // When
    const transfer = await call(f.w, 'owner', 'POST', wsPath(f, '/transfer'), {
      userId: f.w.people.viewer.id,
    });
    const oldOwner = await call(f.w, 'owner', 'PATCH', wsPath(f), { name: 'Again' });
    const newOwner = await call(f.w, 'viewer', 'PATCH', wsPath(f), { name: 'Again' });

    // Then
    expect(transfer.status).toBe(200);
    expect(oldOwner.status).toBe(403);
    expect((await errorOf(oldOwner)).code).toBe('forbidden');
    expect(newOwner.status).toBe(200);
  });
});

describe('AC-15 logging carries ids only', () => {
  it('AC-15 no route logs an email address, display name or workspace name', async () => {
    // Given
    const f = await fixture();
    const other = await fixture();
    const marker = f.w.h.lines.length;
    const secretName = 'Confidential Renamed Team';
    const viewerId = f.w.people.viewer.id;
    const editorId = f.w.people.editor.id;

    // When
    const steps: [Who, string, string, unknown][] = [
      ['owner', 'GET', wsPath(f), undefined],
      ['owner', 'GET', wsPath(f, '/members'), undefined],
      ['owner', 'PATCH', wsPath(f), { name: secretName }],
      ['admin', 'PATCH', wsPath(f, `/members/${viewerId}`), { role: 'editor' }],
      ['admin', 'DELETE', wsPath(f, `/members/${editorId}`), undefined],
      ['viewer', 'PATCH', wsPath(f), { name: 'Refused' }],
      ['outsider', 'GET', wsPath(f), undefined],
      ['viewer', 'POST', wsPath(f, '/leave'), undefined],
      ['owner', 'POST', wsPath(f, '/transfer'), { userId: f.w.people.admin.id }],
      ['admin', 'DELETE', wsPath(f), { confirmName: 'wrong name' }],
      ['admin', 'DELETE', wsPath(f), { confirmName: secretName }],
      ['owner', 'DELETE', wsPath(other), { confirmName: other.name }],
    ];
    const statuses: number[] = [];
    for (const [who, method, path, body] of steps) {
      statuses.push((await call(f.w, who, method, path, body)).status);
    }

    // Then
    expect(statuses).toEqual([200, 200, 200, 200, 204, 403, 404, 204, 200, 400, 204, 204]);
    const text = f.w.h.lines.slice(marker).join('\n');
    const needles = [
      ...Object.values(PEOPLE).flatMap((person) => [person.email, person.name]),
      f.name,
      other.name,
      secretName,
    ];
    for (const needle of needles) expect(text).not.toContain(needle);
    const renamed = logEntries(f.w.h, 'workspace_renamed').at(-1);
    expect(renamed).toMatchObject({ workspaceId: f.id, userId: f.w.people.owner.id });
    const changed = logEntries(f.w.h, 'member_role_changed').at(-1);
    expect(changed).toMatchObject({ workspaceId: f.id, targetUserId: viewerId });
  });
});
