import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  invitationListResponse,
  invitationResponse,
  workspaceResponse,
  type InvitationSummary,
} from '@synapse/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type App, type CreateAppOptions } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import type { MailMessage, MailService } from '../mail/types.js';
import {
  DAY_MS,
  TEST_ORIGIN,
  TEST_PASSWORD,
  TEST_START,
  createAuthHarness,
  createTestMail,
  sessionCookiePair,
  settleMails,
  flush,
  trackHarnesses,
  waitForMails,
  type AuthHarness,
} from '../test-support.js';
import { InvitationIpLimiter, InvitationLimiter } from './invitation-limits.js';
import { createInvitationRepository, type InvitationRepository } from './invitation-repository.js';
import { mintInvitationToken } from './invitation-token.js';

const track = trackHarnesses([TEST_PASSWORD]);

const RUN = randomBytes(4).toString('hex');
/** Every token and token hash this file mints or reads from a mail, for the log check after each test (AC-17). */
const secrets: string[] = [];
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * DAY_MS;
const UNKNOWN_ID = '20000000-0000-4000-8000-0000000000ff';
const MEMBER_SINCE = 1_700_000_000_000;

type Role = 'owner' | 'admin' | 'editor' | 'viewer';
type Who = Role | 'outsider' | 'stranger';

const PEOPLE: Record<Who, { email: string; name: string }> = {
  owner: { email: `olive.owner-${RUN}@example.com`, name: `Olive Owner ${RUN}` },
  admin: { email: `zoe.admin-${RUN}@example.com`, name: `Zoe Admin ${RUN}` },
  editor: { email: `adam.editor-${RUN}@example.com`, name: `Adam Editor ${RUN}` },
  viewer: { email: `bella.viewer-${RUN}@example.com`, name: `Bella Viewer ${RUN}` },
  outsider: { email: `oscar.outsider-${RUN}@example.com`, name: `Oscar Outsider ${RUN}` },
  stranger: { email: `sam.stranger-${RUN}@example.com`, name: `Sam Stranger ${RUN}` },
};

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
}

/** An app over the world's database; limiters off and the real clock unless `extra` says otherwise. */
function appFor(w: World, extra: Partial<CreateAppOptions> = {}): App {
  return createApp({
    config: w.h.config,
    logger: w.h.logger,
    db: w.h.db,
    mail: createTestMail(w.h.config, w.h.logger, w.h.outbox),
    outbox: w.h.outbox,
    auth: w.auth,
    emailSendLimiter: false,
    signInThrottle: false,
    createWorkspaceLimiter: false,
    invitationLimiter: false,
    invitationIpLimiter: false,
    ...extra,
  });
}

/** A fake clock shared by the invitation rules and the invitation limiters of one app. */
function clocked(w: World, extra: Partial<CreateAppOptions> = {}) {
  let time = TEST_START;
  const now = (): number => time;
  const limiter = new InvitationLimiter({ now });
  const ipLimiter = new InvitationIpLimiter({ now });
  const app = appFor(w, {
    now: () => new Date(time),
    invitationLimiter: limiter,
    invitationIpLimiter: ipLimiter,
    ...extra,
  });
  return {
    app,
    limiter,
    ipLimiter,
    advance: (ms: number): void => {
      time += ms;
    },
    at: (): number => time,
  };
}
type Clock = ReturnType<typeof clocked>;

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
    const response = await h.createVerifiedUser(email, TEST_PASSWORD, name);
    const cookie = sessionCookiePair(response) ?? '';
    const id = h.queryAll<{ id: string }>('SELECT id FROM users WHERE email = ?', email)[0]?.id;
    if (!cookie || !id) throw new Error('world setup failed');
    people[who] = { email, name, cookie, id };
  }
  if (!captured) throw new Error('auth gateway not captured');
  return { h, auth: captured, people };
}

function world(): Promise<World> {
  worldPromise ??= buildWorld();
  return worldPromise.then((w) => {
    track(w.h);
    return w;
  });
}

let counter = 0;
const nextCount = (): number => {
  counter += 1;
  return counter;
};

/** A new invited address that holds the random marker of this run. */
const addr = (label: string): string => `${label}-${RUN}-${nextCount()}@example.com`;

interface Fixture {
  w: World;
  id: string;
  name: string;
  c: Clock;
}

/** An organization workspace owned by `owner` with one admin, one editor and one viewer. */
async function fixture(
  options: { clock?: (w: World) => Clock; name?: string } = {},
): Promise<Fixture> {
  const w = await world();
  const c = options.clock?.(w) ?? clocked(w);
  const name = options.name ?? `Team-${RUN}-${nextCount()}`;
  const created = await w.h.post(
    '/api/workspaces',
    { name },
    { headers: { Cookie: w.people.owner.cookie } },
  );
  expect(created.status).toBe(201);
  const id = workspaceResponse.parse(await created.json()).workspace.id;
  const insert = w.h.sqlite.prepare(
    'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  );
  insert.run(id, w.people.admin.id, 'admin', MEMBER_SINCE, MEMBER_SINCE);
  insert.run(id, w.people.editor.id, 'editor', MEMBER_SINCE, MEMBER_SINCE);
  insert.run(id, w.people.viewer.id, 'viewer', MEMBER_SINCE, MEMBER_SINCE);
  return { w, id, name, c };
}

/** A second workspace that shares the clock, the app and the limiters of `other`. */
const sibling = (other: Fixture): Promise<Fixture> => fixture({ clock: () => other.c });

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

const errorOf = async (response: Response): Promise<ErrorBody['error']> =>
  ((await response.clone().json()) as ErrorBody).error;

function request(
  app: App,
  who: Person | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> | Response {
  const headers: Record<string, string> = { Origin: TEST_ORIGIN };
  if (who) headers['Cookie'] = who.cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

/** A call by `who` (or nobody) to a workspace route of the fixture. */
const send = (
  f: Fixture,
  who: Who | null,
  method: string,
  suffix: string,
  body?: unknown,
): Promise<Response> | Response =>
  request(f.c.app, who ? f.w.people[who] : null, method, `/api/workspaces/${f.id}${suffix}`, body);

const inviteAs = (f: Fixture, who: Who, email: string, role = 'editor') =>
  send(f, who, 'POST', '/invitations', { email, role });

const personalIdOf = (w: World, who: Who): string =>
  w.h.queryAll<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_user_id = ? AND kind = 'personal'",
    w.people[who].id,
  )[0]?.id ?? '';

interface InvitationDbRow {
  id: string;
  workspace_id: string;
  email: string;
  role: string;
  token_hash: string;
  invited_by_user_id: string | null;
  expires_at: number;
  created_at: number;
}

const rowsOf = (f: Fixture): InvitationDbRow[] =>
  f.w.h.queryAll<InvitationDbRow>(
    'SELECT * FROM invitations WHERE workspace_id = ? ORDER BY id',
    f.id,
  );

/** The invitation rows of the workspace and the number of mails sent so far, after pending sends settle. */
async function state(f: Fixture): Promise<string> {
  await settleMails();
  return JSON.stringify({ rows: rowsOf(f), mails: f.w.h.sent.length });
}

const mailsTo = (f: Fixture, email: string): ReturnType<AuthHarness['mailsOf']> =>
  f.w.h.mailsOf(email.trim().toLowerCase(), 'workspace-invitation');

const INVITE_LINK = new RegExp(`^${TEST_ORIGIN}/invite/([A-Za-z0-9_-]{43})$`);

function tokenOfMail(message: { links: string[] } | undefined): string {
  const link = message?.links[0] ?? '';
  const token = INVITE_LINK.exec(link)?.[1];
  if (!token) throw new Error('the mail holds no invitation link');
  secrets.push(token);
  return token;
}

/** Invites an address (expects 201) and returns the invitation and the token read from the mail. */
async function inviteOk(
  f: Fixture,
  who: Who,
  email: string,
  role = 'editor',
): Promise<{ invitation: InvitationSummary; token: string }> {
  const before = mailsTo(f, email).length;
  const response = await inviteAs(f, who, email, role);
  expect(response.status).toBe(201);
  const { invitation } = invitationResponse.parse(await response.json());
  const mails = await waitForMails(
    f.w.h,
    email.trim().toLowerCase(),
    'workspace-invitation',
    before + 1,
  );
  return { invitation, token: tokenOfMail(mails.at(-1)) };
}

/** An invitation row written through the repository (never over HTTP, so no limit applies). */
function seed(
  f: Fixture,
  over: { email?: string; id?: string; expiresAt?: number; createdAt?: number } = {},
): { id: string; token: string; email: string } {
  const minted = mintInvitationToken();
  const id = over.id ?? randomUUID();
  const email = over.email ?? addr('seed');
  createInvitationRepository(f.w.h.db).insert({
    id,
    workspaceId: f.id,
    email,
    role: 'viewer',
    tokenHash: minted.tokenHash,
    invitedByUserId: f.w.people.owner.id,
    expiresAt: new Date(over.expiresAt ?? f.c.at() + WEEK_MS),
    createdAt: new Date(over.createdAt ?? f.c.at()),
  });
  secrets.push(minted.token, minted.tokenHash);
  return { id, token: minted.token, email };
}

async function previewStatus(f: Fixture, token: string): Promise<number> {
  return (await f.c.app.request(`/api/invitations/${token}`)).status;
}

/** The token answers 404 invitation_not_found on preview, accept (by a signed-in user) and decline. */
async function expectDead(f: Fixture, token: string): Promise<void> {
  const responses = [
    await f.c.app.request(`/api/invitations/${token}`),
    await request(f.c.app, f.w.people.stranger, 'POST', '/api/invitations/accept', { token }),
    await request(f.c.app, null, 'POST', '/api/invitations/decline', { token }),
  ];
  for (const response of responses) {
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('invitation_not_found');
  }
}

let logStart = 0;
let secretStart = 0;

beforeEach(async () => {
  const w = await world();
  logStart = w.h.lines.length;
  secretStart = secrets.length;
});

// AC-17: after every test, the lines it logged hold no address, run marker, token, token hash or token path.
afterEach(async () => {
  const w = await world();
  const text = w.h.lines.slice(logStart).join('\n');
  const hashes = w.h
    .queryAll<{ token_hash: string }>('SELECT token_hash FROM invitations')
    .map((row) => row.token_hash);
  expect(text).not.toMatch(/[\w.+-]+@[\w-]+\./);
  expect(text).not.toContain(RUN);
  expect(text).not.toMatch(/\/invite\/(?!:token)/);
  for (const secret of [...secrets.slice(secretStart), ...hashes])
    expect(text).not.toContain(secret);
});

describe('AC-3 role and kind checks on the invitation routes', () => {
  interface RouteCase {
    name: string;
    method: string;
    suffix: (invitationId: string) => string;
    body: () => unknown;
    success: number;
  }
  const ROUTE_CASES: RouteCase[] = [
    {
      name: 'GET /invitations',
      method: 'GET',
      suffix: () => '/invitations',
      body: () => undefined,
      success: 200,
    },
    {
      name: 'POST /invitations',
      method: 'POST',
      suffix: () => '/invitations',
      body: () => ({ email: addr('route'), role: 'editor' }),
      success: 201,
    },
    {
      name: 'POST /invitations/:invitationId/resend',
      method: 'POST',
      suffix: (id) => `/invitations/${id}/resend`,
      body: () => undefined,
      success: 200,
    },
    {
      name: 'DELETE /invitations/:invitationId',
      method: 'DELETE',
      suffix: (id) => `/invitations/${id}`,
      body: () => undefined,
      success: 204,
    },
  ];

  it.each(
    ROUTE_CASES.flatMap((route) =>
      (['owner', 'admin'] as const).map(
        (role) => [`${route.name} as ${role}`, route, role] as const,
      ),
    ),
  )('AC-3 %s answers its success status', async (_name, route, role) => {
    // Given
    const f = await fixture();
    const pending = seed(f);

    // When
    const response = await send(f, role, route.method, route.suffix(pending.id), route.body());

    // Then
    expect(response.status).toBe(route.success);
  });

  it.each(
    ROUTE_CASES.flatMap((route) =>
      (['editor', 'viewer'] as const).map(
        (role) => [`${route.name} as ${role}`, route, role] as const,
      ),
    ),
  )(
    'AC-3 %s answers 403 forbidden, writes nothing and sends no mail',
    async (_name, route, role) => {
      // Given
      const f = await fixture();
      const pending = seed(f);
      const before = await state(f);

      // When
      const response = await send(f, role, route.method, route.suffix(pending.id), route.body());

      // Then
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('forbidden');
      expect(await state(f)).toBe(before);
    },
  );

  it('AC-3 an editor posting an invalid email gets 403 forbidden, not 400', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await inviteAs(f, 'editor', 'not-an-email');

    // Then
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('forbidden');
  });

  it.each(ROUTE_CASES.map((route) => [route.name, route] as const))(
    'AC-3 %s answers 403 forbidden for the owner of a personal workspace and sends no mail',
    async (_name, route) => {
      // Given
      const f = await fixture();
      const personal = { ...f, id: personalIdOf(f.w, 'owner') };
      expect(personal.id).not.toBe('');
      const before = await state(personal);

      // When
      const response = await send(
        personal,
        'owner',
        route.method,
        route.suffix(UNKNOWN_ID),
        route.body(),
      );

      // Then
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('forbidden');
      expect(await state(personal)).toBe(before);
    },
  );

  it.each(ROUTE_CASES.map((route) => [route.name, route] as const))(
    'AC-3 %s answers 404 workspace_not_found for a non-member and for unknown, uppercase and malformed ids',
    async (_name, route) => {
      // Given
      const f = await fixture();
      const pending = seed(f);
      const before = await state(f);
      const suffix = route.suffix(pending.id);
      const attempts: [Who, string][] = [
        ['outsider', f.id],
        ['owner', UNKNOWN_ID],
        ['owner', f.id.toUpperCase()],
        ['owner', 'abc'],
      ];

      // When
      const responses: Response[] = [];
      for (const [who, id] of attempts) {
        responses.push(
          await request(
            f.c.app,
            f.w.people[who],
            route.method,
            `/api/workspaces/${id}${suffix}`,
            route.body(),
          ),
        );
      }

      // Then
      for (const response of responses) {
        expect(response.status).toBe(404);
        expect((await errorOf(response)).code).toBe('workspace_not_found');
      }
      expect(await state(f)).toBe(before);
    },
  );
});

describe('AC-4 invite', () => {
  it('AC-4 answers 201 with the invitation, the normalized address and a 7 day expiry', async () => {
    // Given
    const f = await fixture();
    const email = addr('ada');

    // When
    const response = await inviteAs(f, 'owner', `  ${email.toUpperCase()} `, 'editor');

    // Then
    expect(response.status).toBe(201);
    const { invitation } = invitationResponse.parse(await response.json());
    expect(invitation).toEqual({
      id: invitation.id,
      email,
      role: 'editor',
      invitedBy: { id: f.w.people.owner.id, displayName: PEOPLE.owner.name },
      createdAt: new Date(TEST_START).toISOString(),
      expiresAt: new Date(TEST_START + WEEK_MS).toISOString(),
    });
  });

  it('AC-4 writes one row with the caller, the role and a 64 hex token hash, and never the token', async () => {
    // Given
    const f = await fixture();
    const email = addr('ada');

    // When
    const { invitation, token } = await inviteOk(f, 'admin', email, 'viewer');

    // Then
    const rows = rowsOf(f);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: invitation.id,
      email,
      role: 'viewer',
      invited_by_user_id: f.w.people.admin.id,
    });
    expect(rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(createHash('sha256').update(token).digest('hex')).toBe(rows[0]?.token_hash);
    expect(JSON.stringify(rowsOf(f))).not.toContain(token);
  });

  it('AC-4 sends one workspace-invitation mail with the invite link as its only link', async () => {
    // Given
    const f = await fixture();
    const email = addr('ada');

    // When
    await inviteOk(f, 'owner', email, 'editor');

    // Then
    const mails = mailsTo(f, email);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.kind).toBe('workspace-invitation');
    expect(mails[0]?.links).toHaveLength(1);
    expect(mails[0]?.links[0]).toMatch(INVITE_LINK);
  });

  it.each(['admin', 'editor', 'viewer'] as const)('AC-4 accepts the role %s', async (role) => {
    // Given
    const f = await fixture();
    const email = addr('role');

    // When
    const { invitation } = await inviteOk(f, 'owner', email, role);

    // Then
    expect(invitation.role).toBe(role);
    expect(rowsOf(f)[0]?.role).toBe(role);
  });

  it('AC-4 accepts an address of exactly 254 characters', async () => {
    // Given
    const f = await fixture();
    const email = `${'a'.repeat(242)}@example.com`;
    expect(email).toHaveLength(254);

    // When
    const response = await inviteAs(f, 'owner', email);

    // Then
    expect(response.status).toBe(201);
    expect(rowsOf(f)[0]?.email).toBe(email);
  });

  it.each([
    ['an invalid email', { email: 'not-an-email', role: 'editor' }, ['email']],
    [
      'an address of 255 characters',
      { email: `${'a'.repeat(243)}@example.com`, role: 'editor' },
      ['email'],
    ],
    ['the role owner', { email: 'who@example.com', role: 'owner' }, ['role']],
    ['an unknown role', { email: 'who@example.com', role: 'superuser' }, ['role']],
    ['a missing email', { role: 'editor' }, ['email']],
    ['a missing role', { email: 'who@example.com' }, ['role']],
    ['an unknown key', { email: 'who@example.com', role: 'editor', extra: 1 }, ['']],
    ['a body that is not JSON', 'nope', ['']],
  ] as const)(
    'AC-4 %s answers 400 validation_failed with details, writes nothing and sends no mail',
    async (_name, body, paths) => {
      // Given
      const f = await fixture();
      const before = await state(f);

      // When
      const response = await send(f, 'owner', 'POST', '/invitations', body);

      // Then
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('validation_failed');
      expect(error.details?.map((detail) => detail.path)).toEqual(paths);
      expect(await state(f)).toBe(before);
    },
  );
});

describe('AC-5 re-invite replaces the pending invitation', () => {
  it('AC-5 answers 201 with a new id, the new role and inviter, keeps one row and mails a new token', async () => {
    // Given
    const f = await fixture();
    const email = addr('ada');
    const first = await inviteOk(f, 'admin', email, 'viewer');
    f.c.advance(HOUR_MS);

    // When
    const second = await inviteOk(f, 'owner', email, 'admin');

    // Then
    expect(second.invitation.id).not.toBe(first.invitation.id);
    expect(second.invitation).toMatchObject({
      role: 'admin',
      invitedBy: { id: f.w.people.owner.id },
      createdAt: new Date(TEST_START + HOUR_MS).toISOString(),
      expiresAt: new Date(TEST_START + HOUR_MS + WEEK_MS).toISOString(),
    });
    expect(rowsOf(f).map((row) => row.id)).toEqual([second.invitation.id]);
    expect(second.token).not.toBe(first.token);
    expect(mailsTo(f, email)).toHaveLength(2);
  });

  it('AC-5 the old token answers 404 on preview, accept and decline and the new one previews 200', async () => {
    // Given
    const f = await fixture();
    const email = addr('ada');
    const first = await inviteOk(f, 'admin', email, 'viewer');
    const second = await inviteOk(f, 'owner', email, 'admin');

    // When
    const preview = await f.c.app.request(`/api/invitations/${second.token}`);

    // Then
    await expectDead(f, first.token);
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as { role: string }).role).toBe('admin');
  });

  it('AC-5 an address that became a member answers 409 already_member and leaves the old invitation', async () => {
    // Given
    const f = await fixture();
    const pending = seed(f, { email: PEOPLE.stranger.email });
    f.w.h.sqlite
      .prepare(
        'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(f.id, f.w.people.stranger.id, 'viewer', MEMBER_SINCE, MEMBER_SINCE);
    const before = await state(f);

    // When
    const response = await inviteAs(f, 'owner', PEOPLE.stranger.email, 'admin');

    // Then
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('already_member');
    expect(await state(f)).toBe(before);
    expect(await previewStatus(f, pending.token)).toBe(200);
  });

  it('AC-5 an address with its 3 slots used answers 429 rate_limited and leaves the old invitation', async () => {
    // Given
    const f = await fixture();
    const email = addr('ada');
    await inviteOk(f, 'owner', email, 'viewer');
    await inviteOk(f, 'owner', email, 'viewer');
    const latest = await inviteOk(f, 'owner', email, 'viewer');
    const before = await state(f);

    // When
    const response = await inviteAs(f, 'owner', email, 'admin');

    // Then
    expect(response.status).toBe(429);
    expect((await errorOf(response)).code).toBe('rate_limited');
    expect(await state(f)).toBe(before);
    expect(await previewStatus(f, latest.token)).toBe(200);
  });

  it('AC-5 a failing insert answers 500 internal_error, rolls the delete back and sends no mail', async () => {
    // Given
    const w = await world();
    const real = createInvitationRepository(w.h.db);
    const failing: InvitationRepository = {
      ...real,
      transaction: (work) =>
        real.transaction((tx) =>
          work({
            ...tx,
            insert: () => {
              throw new Error('disk full');
            },
          }),
        ),
    };
    const f = await fixture({ clock: () => clocked(w, { invitationRepository: failing }) });
    const email = addr('ada');
    const pending = seed(f, { email });
    const before = await state(f);

    // When
    const response = await inviteAs(f, 'owner', email, 'admin');

    // Then
    expect(response.status).toBe(500);
    const error = await errorOf(response);
    expect(error.code).toBe('internal_error');
    expect(JSON.stringify(error)).not.toContain('disk full');
    expect(await state(f)).toBe(before);
    expect(await previewStatus(f, pending.token)).toBe(200);
  });
});

describe('AC-6 already a member', () => {
  it.each(['owner', 'admin', 'editor', 'viewer'] as const)(
    'AC-6 inviting the %s in upper case answers 409 already_member, writes nothing and sends no mail',
    async (role) => {
      // Given
      const f = await fixture();
      const before = await state(f);

      // When
      const response = await inviteAs(f, 'owner', PEOPLE[role].email.toUpperCase());

      // Then
      expect(response.status).toBe(409);
      expect((await errorOf(response)).code).toBe('already_member');
      expect(await state(f)).toBe(before);
    },
  );

  it('AC-6 an existing pending invitation for the member address stays unchanged', async () => {
    // Given
    const f = await fixture();
    const pending = seed(f, { email: PEOPLE.viewer.email });
    const before = await state(f);

    // When
    const response = await inviteAs(f, 'admin', PEOPLE.viewer.email);

    // Then
    expect(response.status).toBe(409);
    expect(await state(f)).toBe(before);
    expect(await previewStatus(f, pending.token)).toBe(200);
  });

  it('AC-6 a user who exists but is not a member can be invited', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await inviteAs(f, 'owner', PEOPLE.stranger.email);

    // Then
    expect(response.status).toBe(201);
  });
});

describe('AC-7 at most 100 pending invitations', () => {
  const seedMany = (f: Fixture, count: number): string[] =>
    Array.from({ length: count }, () => seed(f).email);

  it('AC-7 a new address over 100 pending answers 409 too_many_invitations, writes nothing and sends no mail', async () => {
    // Given
    const f = await fixture();
    seedMany(f, 100);
    const before = await state(f);

    // When
    const response = await inviteAs(f, 'owner', addr('new'));

    // Then
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('too_many_invitations');
    expect(await state(f)).toBe(before);
    expect(rowsOf(f)).toHaveLength(100);
  });

  it('AC-7 re-inviting one of the 100 addresses answers 201 and the count stays 100', async () => {
    // Given
    const f = await fixture();
    const [first] = seedMany(f, 100);

    // When
    const response = await inviteAs(f, 'owner', first ?? '');

    // Then
    expect(response.status).toBe(201);
    expect(rowsOf(f)).toHaveLength(100);
  });

  it('AC-7 99 pending and 5 expired invitations: a new address answers 201 and the expired rows are pruned', async () => {
    // Given
    const f = await fixture();
    seedMany(f, 99);
    for (let index = 0; index < 5; index += 1) seed(f, { expiresAt: f.c.at() - 1 });

    // When
    const response = await inviteAs(f, 'owner', addr('new'));

    // Then
    expect(response.status).toBe(201);
    expect(rowsOf(f)).toHaveLength(100);
    expect(rowsOf(f).filter((row) => row.expires_at <= f.c.at())).toEqual([]);
  });
});

describe('AC-8 invitation rate limits', () => {
  const RETRY_AFTER = /^[1-9]\d*$/;

  it('AC-8 the 21st invite or resend of a workspace answers 429 rate_limited with the wait for the oldest, and another workspace is free', async () => {
    // Given
    const f = await fixture();
    const other = await sibling(f);
    const emails = Array.from({ length: 10 }, () => addr('mix'));
    const created: InvitationSummary[] = [];
    for (const email of emails) created.push((await inviteOk(f, 'owner', email)).invitation);
    for (const invitation of created) {
      expect((await send(f, 'admin', 'POST', `/invitations/${invitation.id}/resend`)).status).toBe(
        200,
      );
    }
    f.c.advance(10_000);
    const before = await state(f);

    // When
    const refused = await inviteAs(f, 'owner', addr('late'));
    const refusedState = await state(f);
    const elsewhere = await inviteAs(other, 'owner', addr('free'));

    // Then
    expect(refused.status).toBe(429);
    expect((await errorOf(refused)).code).toBe('rate_limited');
    expect(refused.headers.get('Retry-After')).toBe('3590');
    expect(refusedState).toBe(before);
    expect(elsewhere.status).toBe(201);
  });

  it('AC-8 the 4th invite or resend of one address answers 429 rate_limited and other addresses and workspaces are free', async () => {
    // Given
    const f = await fixture();
    const other = await sibling(f);
    const email = addr('busy');
    await inviteOk(f, 'owner', email);
    await inviteOk(f, 'owner', email);
    const third = await inviteOk(f, 'owner', email);
    f.c.advance(1000);
    const before = await state(f);

    // When
    const refused = await inviteAs(f, 'owner', email);
    const refusedResend = await send(
      f,
      'owner',
      'POST',
      `/invitations/${third.invitation.id}/resend`,
    );
    const refusedState = await state(f);
    const otherAddress = await inviteAs(f, 'owner', addr('free'));
    const otherWorkspace = await inviteAs(other, 'owner', email);

    // Then
    expect(refused.status).toBe(429);
    expect((await errorOf(refused)).code).toBe('rate_limited');
    expect(refused.headers.get('Retry-After')).toBe('3599');
    expect(refusedResend.status).toBe(429);
    expect(refusedState).toBe(before);
    expect(otherAddress.status).toBe(201);
    expect(otherWorkspace.status).toBe(201);
  });

  it('AC-8 after the window passes the next invite answers 201', async () => {
    // Given
    const f = await fixture();
    const email = addr('busy');
    for (let index = 0; index < 3; index += 1) await inviteOk(f, 'owner', email);
    expect((await inviteAs(f, 'owner', email)).status).toBe(429);
    f.c.advance(HOUR_MS);

    // When
    const response = await inviteAs(f, 'owner', email);

    // Then
    expect(response.status).toBe(201);
  });

  it.each([
    [
      'POST /invitations with an invalid body',
      (f: Fixture) => send(f, 'owner', 'POST', '/invitations', { email: 'x' }),
      400,
      'validation_failed',
    ],
    [
      'POST /invitations as an editor',
      (f: Fixture) => inviteAs(f, 'editor', addr('x')),
      403,
      'forbidden',
    ],
    [
      'POST /invitations for an unknown workspace',
      (f: Fixture) =>
        request(f.c.app, f.w.people.owner, 'POST', `/api/workspaces/${UNKNOWN_ID}/invitations`, {
          email: addr('x'),
          role: 'editor',
        }),
      404,
      'workspace_not_found',
    ],
    [
      'POST /invitations for a member',
      (f: Fixture) => inviteAs(f, 'owner', PEOPLE.viewer.email),
      409,
      'already_member',
    ],
    [
      'POST /invitations over 100 pending',
      (f: Fixture) => {
        for (let index = 0; index < 100; index += 1) seed(f);
        return inviteAs(f, 'owner', addr('x'));
      },
      409,
      'too_many_invitations',
    ],
    [
      'POST /invitations/:invitationId/resend with an unknown id',
      (f: Fixture) => send(f, 'owner', 'POST', `/invitations/${UNKNOWN_ID}/resend`),
      404,
      'invitation_not_found',
    ],
    [
      'POST /invitations/:invitationId/resend as an editor',
      (f: Fixture) => send(f, 'editor', 'POST', `/invitations/${UNKNOWN_ID}/resend`),
      403,
      'forbidden',
    ],
  ] as const)('AC-8 %s uses no slot', async (_name, run, status, code) => {
    // Given
    const f = await fixture();

    // When
    const response = await run(f);

    // Then
    expect(response.status).toBe(status);
    expect((await errorOf(response)).code).toBe(code);
    expect(f.c.limiter.size).toEqual({ workspaces: 0, addresses: 0 });
  });

  it('AC-8 a request refused with 429 records nothing: three refusals do not block the next window', async () => {
    // Given
    const f = await fixture();
    const email = addr('busy');
    for (let index = 0; index < 3; index += 1) await inviteOk(f, 'owner', email);
    f.c.advance(1000);
    for (let index = 0; index < 3; index += 1) {
      expect((await inviteAs(f, 'owner', email)).status).toBe(429);
    }
    f.c.advance(HOUR_MS - 1000);

    // When
    const statuses: number[] = [];
    for (let index = 0; index < 4; index += 1)
      statuses.push((await inviteAs(f, 'owner', email)).status);

    // Then
    expect(statuses).toEqual([201, 201, 201, 429]);
  });

  it('AC-8 with both limits used up one 429 carries the larger of the two waits', async () => {
    // Given
    const f = await fixture();
    for (let index = 0; index < 17; index += 1) await inviteOk(f, 'owner', addr('fill'));
    f.c.advance(600_000);
    const email = addr('busy');
    for (let index = 0; index < 3; index += 1) await inviteOk(f, 'owner', email);
    f.c.advance(100_000);

    // When
    const response = await inviteAs(f, 'owner', email);

    // Then
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('3500');
  });

  it('AC-8 with the workspace limit used up a member address answers 409 and an unknown resend answers 404, not 429', async () => {
    // Given
    const f = await fixture();
    for (let index = 0; index < 20; index += 1) await inviteOk(f, 'owner', addr('fill'));

    // When
    const member = await inviteAs(f, 'owner', PEOPLE.viewer.email);
    const resend = await send(f, 'owner', 'POST', `/invitations/${UNKNOWN_ID}/resend`);
    const fresh = await inviteAs(f, 'owner', addr('late'));

    // Then
    expect(member.status).toBe(409);
    expect((await errorOf(member)).code).toBe('already_member');
    expect(resend.status).toBe(404);
    expect((await errorOf(resend)).code).toBe('invitation_not_found');
    expect(fresh.status).toBe(429);
    expect(fresh.headers.get('Retry-After')).toMatch(RETRY_AFTER);
  });

  it('AC-8 with the workspace limit used up and 100 pending a new address answers 409 too_many_invitations, not 429', async () => {
    // Given
    const f = await fixture();
    for (let index = 0; index < 80; index += 1) seed(f);
    for (let index = 0; index < 20; index += 1) await inviteOk(f, 'owner', addr('fill'));

    // When
    const response = await inviteAs(f, 'owner', addr('late'));

    // Then
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('too_many_invitations');
  });
});

describe('AC-9 list', () => {
  const listOf = async (f: Fixture, who: Who = 'owner') => {
    const response = await send(f, who, 'GET', '/invitations');
    expect(response.status).toBe(200);
    return {
      response,
      list: invitationListResponse.parse(await response.clone().json()).invitations,
    };
  };

  it('AC-9 answers 200 with no-store and the pending invitations newest first, ties by id', async () => {
    // Given
    const f = await fixture();
    const older = seed(f, {
      id: '00000000-0000-4000-8000-000000000009',
      createdAt: TEST_START - HOUR_MS,
    });
    const low = seed(f, { id: '00000000-0000-4000-8000-000000000001', createdAt: TEST_START });
    const high = seed(f, { id: '00000000-0000-4000-8000-000000000002', createdAt: TEST_START });

    // When
    const { response, list } = await listOf(f, 'admin');

    // Then
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(list.map((item) => item.id)).toEqual([low.id, high.id, older.id]);
  });

  it('AC-9 does not list expired invitations and deletes them from the table', async () => {
    // Given
    const f = await fixture();
    const pending = seed(f);
    const expired = seed(f, { expiresAt: f.c.at() });

    // When
    const { list } = await listOf(f);

    // Then
    expect(list.map((item) => item.id)).toEqual([pending.id]);
    expect(rowsOf(f).map((row) => row.id)).not.toContain(expired.id);
  });

  it('AC-9 does not list accepted, declined or revoked invitations', async () => {
    // Given
    const f = await fixture();
    const accepted = await inviteOk(f, 'owner', PEOPLE.stranger.email);
    const declined = await inviteOk(f, 'owner', addr('declined'));
    const revoked = await inviteOk(f, 'owner', addr('revoked'));
    const accept = await request(f.c.app, f.w.people.stranger, 'POST', '/api/invitations/accept', {
      token: accepted.token,
    });
    const decline = await request(f.c.app, null, 'POST', '/api/invitations/decline', {
      token: declined.token,
    });
    const revoke = await send(f, 'owner', 'DELETE', `/invitations/${revoked.invitation.id}`);
    expect([accept.status, decline.status, revoke.status]).toEqual([200, 204, 204]);

    // When
    const { list } = await listOf(f);

    // Then
    expect(list).toEqual([]);
  });

  it('AC-9 lists an invitation whose inviter was deleted with invitedBy null', async () => {
    // Given
    const f = await fixture();
    const pending = seed(f);
    f.w.h.sqlite
      .prepare('UPDATE invitations SET invited_by_user_id = NULL WHERE id = ?')
      .run(pending.id);

    // When
    const { list } = await listOf(f);

    // Then
    expect(list).toHaveLength(1);
    expect(list[0]?.invitedBy).toBeNull();
  });

  it('AC-9 never lists another workspace and holds no token or hash', async () => {
    // Given
    const f = await fixture();
    const other = await sibling(f);
    const mine = await inviteOk(f, 'owner', addr('mine'));
    seed(other);
    const hash = rowsOf(f)[0]?.token_hash ?? 'missing';

    // When
    const { response, list } = await listOf(f);

    // Then
    expect(list.map((item) => item.id)).toEqual([mine.invitation.id]);
    const text = await response.text();
    expect(text).not.toContain(mine.token);
    expect(text).not.toContain(hash);
  });

  it('AC-9 answers 200 with an empty list when nothing is pending', async () => {
    // Given
    const f = await fixture();

    // When
    const response = await send(f, 'owner', 'GET', '/invitations');

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ invitations: [] });
  });
});

describe('AC-10 resend and revoke', () => {
  it('AC-10 resend keeps id, address, role and createdAt, sets the caller and a new expiry, and changes the hash', async () => {
    // Given
    const f = await fixture();
    const first = await inviteOk(f, 'owner', addr('ada'), 'viewer');
    const hashBefore = rowsOf(f)[0]?.token_hash;
    f.c.advance(HOUR_MS);

    // When
    const response = await send(f, 'admin', 'POST', `/invitations/${first.invitation.id}/resend`, {
      ignored: true,
    });

    // Then
    expect(response.status).toBe(200);
    const { invitation } = invitationResponse.parse(await response.json());
    expect(invitation).toEqual({
      ...first.invitation,
      invitedBy: { id: f.w.people.admin.id, displayName: PEOPLE.admin.name },
      expiresAt: new Date(TEST_START + HOUR_MS + WEEK_MS).toISOString(),
    });
    expect(rowsOf(f)[0]?.token_hash).not.toBe(hashBefore);
  });

  it('AC-10 resend ignores a body that is not JSON and answers 200', async () => {
    // Given
    const f = await fixture();
    const first = await inviteOk(f, 'owner', addr('ada'));

    // When
    const response = await send(
      f,
      'owner',
      'POST',
      `/invitations/${first.invitation.id}/resend`,
      'not json',
    );

    // Then
    expect(response.status).toBe(200);
  });

  it('AC-10 resend mails a new token, the old token answers 404 everywhere and the new one works', async () => {
    // Given
    const f = await fixture();
    const email = addr('ada');
    const first = await inviteOk(f, 'owner', email);

    // When
    const response = await send(f, 'owner', 'POST', `/invitations/${first.invitation.id}/resend`);

    // Then
    expect(response.status).toBe(200);
    const mails = await waitForMails(f.w.h, email, 'workspace-invitation', 2);
    const second = tokenOfMail(mails.at(-1));
    expect(second).not.toBe(first.token);
    await expectDead(f, first.token);
    expect(await previewStatus(f, second)).toBe(200);
  });

  it('AC-10 revoke answers 204 without a body, deletes the row, empties the list and kills the token', async () => {
    // Given
    const f = await fixture();
    const first = await inviteOk(f, 'owner', addr('ada'));
    const before = await state(f);

    // When
    const response = await send(f, 'admin', 'DELETE', `/invitations/${first.invitation.id}`);

    // Then
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(rowsOf(f)).toEqual([]);
    expect(JSON.parse(await state(f)).mails).toBe(JSON.parse(before).mails);
    expect(await (await send(f, 'owner', 'GET', '/invitations')).json()).toEqual({
      invitations: [],
    });
    await expectDead(f, first.token);
  });

  const NEGATIVE_IDS: [string, (f: Fixture, other: Fixture) => string][] = [
    ['an unknown uuid', () => UNKNOWN_ID],
    ['a non-uuid id', () => 'abc'],
    ['the id of an expired invitation', (f) => seed(f, { expiresAt: f.c.at() - 1 }).id],
    ['the id of another workspace invitation', (_f, other) => seed(other).id],
  ];

  it.each(
    NEGATIVE_IDS.flatMap(([name, idOf]) => [
      [`POST resend with ${name}`, 'POST', '/resend', idOf] as const,
      [`DELETE revoke with ${name}`, 'DELETE', '', idOf] as const,
    ]),
  )(
    'AC-10 %s answers 404 invitation_not_found, writes nothing and sends no mail',
    async (_name, method, tail, idOf) => {
      // Given
      const f = await fixture();
      const other = await sibling(f);
      const id = idOf(f, other);
      const before = await state(f);
      const otherBefore = JSON.stringify(rowsOf(other));

      // When
      const response = await send(f, 'owner', method, `/invitations/${id}${tail}`);

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('invitation_not_found');
      expect(JSON.parse(await state(f)).mails).toBe(JSON.parse(before).mails);
      expect(JSON.stringify(rowsOf(other))).toBe(otherBefore);
    },
  );
});

describe('AC-11 mail workspace-invitation', () => {
  it('AC-11 names the inviter, workspace, role and expiry date, greets without a name and holds one link', async () => {
    // Given
    const f = await fixture({ name: `Quarterly-${RUN}` });
    const email = addr('ada');

    // When
    await inviteOk(f, 'admin', email, 'editor');

    // Then
    const [message] = mailsTo(f, email);
    expect(message?.subject).toBe(`You're invited to join ${f.name} on synapse`);
    expect(message?.text).toContain(
      `${PEOPLE.admin.name} invited you to join the workspace ${f.name} as editor.`,
    );
    expect(message?.text).toContain('The invitation expires on 21 November 2023.');
    expect(message?.text.startsWith('Hi,\n')).toBe(true);
    expect(message?.links).toHaveLength(1);
  });

  it('AC-11 holds an inviter and workspace name with markup escaped in the HTML', async () => {
    // Given
    const w = await world();
    const captured: MailMessage[] = [];
    const real = createTestMail(w.h.config, w.h.logger, w.h.outbox);
    const mail: MailService = {
      send: (message) => {
        captured.push(message);
        return real.send(message);
      },
    };
    const f = await fixture({
      clock: () => clocked(w, { mail }),
      name: '<script>alert(1)</script>',
    });
    const email = addr('ada');

    // When
    await inviteOk(f, 'owner', email);

    // Then
    const html = captured.find((message) => message.to === email)?.html ?? '';
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('AC-11 a transport that never resolves still answers 201 and commits the row', async () => {
    // Given
    const w = await world();
    const f = await fixture({
      clock: () => clocked(w, { mail: { send: () => new Promise<void>(() => undefined) } }),
    });

    // When
    const response = await inviteAs(f, 'owner', addr('ada'));

    // Then
    expect(response.status).toBe(201);
    expect(rowsOf(f)).toHaveLength(1);
  });

  it('AC-11 a transport that rejects still answers 201, commits the row and logs mail_send_failed with ids only', async () => {
    // Given
    const w = await world();
    const f = await fixture({
      clock: () => clocked(w, { mail: { send: () => Promise.reject(new Error('boom')) } }),
    });
    const email = addr('ada');
    const marker = w.h.lines.length;

    // When
    const response = await inviteAs(f, 'owner', email);
    await flush();

    // Then
    expect(response.status).toBe(201);
    expect(rowsOf(f)).toHaveLength(1);
    const failed = w.h.lines
      .slice(marker)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry['msg'] === 'mail_send_failed');
    expect(failed).toMatchObject({ kind: 'workspace-invitation', userId: w.people.owner.id });
    expect(w.h.lines.slice(marker).join('\n')).not.toContain(email);
  });
});
