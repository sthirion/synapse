import { randomBytes, randomUUID } from 'node:crypto';
import {
  acceptInvitationResponse,
  invitationPreviewResponse,
  invitationResponse,
  workspaceListResponse,
  workspaceResponse,
} from '@synapse/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type App, type CreateAppOptions } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import {
  TEST_ORIGIN,
  TEST_PASSWORD,
  TEST_START,
  createAuthHarness,
  createTestMail,
  headersWithoutVolatile,
  logEntries,
  sessionCookiePair,
  settleMails,
  trackHarnesses,
  waitForMails,
  type AuthHarness,
} from '../test-support.js';
import { InvitationIpLimiter, InvitationLimiter } from './invitation-limits.js';
import { createInvitationRepository, type InvitationRepository } from './invitation-repository.js';
import { mintInvitationToken } from './invitation-token.js';

const track = trackHarnesses([TEST_PASSWORD]);

const RUN = randomBytes(4).toString('hex');
const WEEK_MS = 7 * 86_400_000;
const MINUTE_MS = 60_000;
const IP_A = '203.0.113.7';
const IP_B = '203.0.113.8';
const IP_C = '203.0.113.9';

type Who = 'owner' | 'invitee' | 'other' | 'unverified';

const PEOPLE: Record<Who, { email: string; name: string }> = {
  owner: { email: `olive-${RUN}@example.com`, name: `Olive-${RUN}` },
  invitee: { email: `ada-${RUN}-invitee@example.com`, name: `Ada-${RUN}` },
  other: { email: `grace-${RUN}@example.com`, name: `Grace-${RUN}` },
  unverified: { email: `ula-${RUN}@example.com`, name: `Ula-${RUN}` },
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

/** Every token and token hash this file has seen, for the final log check (AC-17). */
const secrets: string[] = [];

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

function clocked(w: World, extra: Partial<CreateAppOptions> = {}) {
  let time = TEST_START;
  const now = (): number => time;
  const app = appFor(w, {
    now: () => new Date(time),
    invitationLimiter: new InvitationLimiter({ now }),
    invitationIpLimiter: new InvitationIpLimiter({ now }),
    ...extra,
  });
  return {
    app,
    advance: (ms: number): void => {
      time += ms;
    },
    at: (): number => time,
  };
}
type Clock = ReturnType<typeof clocked>;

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
  // The session of this person stays valid; only the stored flag changes (as the story says).
  h.sqlite
    .prepare('UPDATE users SET email_verified = 0 WHERE email = ?')
    .run(PEOPLE.unverified.email);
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
const addr = (label: string): string => `${label}-${RUN}-${nextCount()}@example.com`;

interface Fixture {
  w: World;
  id: string;
  name: string;
  c: Clock;
}

/** An organization workspace owned by `owner`, with a name that holds the run marker. */
async function fixture(clock?: (w: World) => Clock): Promise<Fixture> {
  const w = await world();
  const name = `Team-${RUN}-${nextCount()}`;
  const created = await w.h.post(
    '/api/workspaces',
    { name },
    { headers: { Cookie: w.people.owner.cookie } },
  );
  expect(created.status).toBe(201);
  const id = workspaceResponse.parse(await created.json()).workspace.id;
  return { w, id, name, c: clock?.(w) ?? clocked(w) };
}

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

const errorOf = async (response: Response): Promise<ErrorBody['error']> =>
  ((await response.clone().json()) as ErrorBody).error;

interface CallOptions {
  /** `null` sends no Origin header. */
  origin?: string | null;
  headers?: Record<string, string>;
}

function post(
  app: App,
  who: Person | null,
  path: string,
  body?: unknown,
  { origin = TEST_ORIGIN, headers: extra = {} }: CallOptions = {},
): Promise<Response> | Response {
  const headers: Record<string, string> = { ...extra };
  if (origin !== null) headers['Origin'] = origin;
  if (who) headers['Cookie'] = who.cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return app.request(path, {
    method: 'POST',
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const preview = (app: App, token: string, headers: Record<string, string> = {}) =>
  app.request(`/api/invitations/${token}`, { headers });
const accept = (f: Fixture, who: Person | null, token: string, options?: CallOptions) =>
  post(f.c.app, who, '/api/invitations/accept', { token }, options);
const decline = (f: Fixture, who: Person | null, token: string, options?: CallOptions) =>
  post(f.c.app, who, '/api/invitations/decline', { token }, options);

interface InvitationDbRow {
  id: string;
  email: string;
  role: string;
  token_hash: string;
  expires_at: number;
}

const rowsOf = (f: Fixture): InvitationDbRow[] =>
  f.w.h.queryAll<InvitationDbRow>(
    'SELECT * FROM invitations WHERE workspace_id = ? ORDER BY id',
    f.id,
  );

const roleOf = (f: Fixture, who: Who): string | undefined =>
  f.w.h.queryAll<{ role: string }>(
    'SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?',
    f.id,
    f.w.people[who].id,
  )[0]?.role;

const INVITE_LINK = new RegExp(`^${TEST_ORIGIN}/invite/([A-Za-z0-9_-]{43})$`);

/** The owner invites an address (expects 201); returns the invitation id and the token read from the mail. */
async function inviteToken(
  f: Fixture,
  email: string,
  role = 'editor',
): Promise<{ id: string; token: string }> {
  const before = f.w.h.mailsOf(email, 'workspace-invitation').length;
  const response = await post(f.c.app, f.w.people.owner, `/api/workspaces/${f.id}/invitations`, {
    email,
    role,
  });
  expect(response.status).toBe(201);
  const { invitation } = invitationResponse.parse(await response.json());
  const mails = await waitForMails(f.w.h, email, 'workspace-invitation', before + 1);
  const token = INVITE_LINK.exec(mails.at(-1)?.links[0] ?? '')?.[1];
  if (!token) throw new Error('the mail holds no invitation link');
  secrets.push(token);
  return { id: invitation.id, token };
}

/** An invitation written through the repository with a token the test knows. */
function seed(
  f: Fixture,
  expiresAt = f.c.at() + WEEK_MS,
): { id: string; token: string; email: string } {
  const minted = mintInvitationToken();
  const id = randomUUID();
  const email = addr('seed');
  createInvitationRepository(f.w.h.db).insert({
    id,
    workspaceId: f.id,
    email,
    role: 'viewer',
    tokenHash: minted.tokenHash,
    invitedByUserId: f.w.people.owner.id,
    expiresAt: new Date(expiresAt),
    createdAt: new Date(f.c.at()),
  });
  secrets.push(minted.token, minted.tokenHash);
  return { id, token: minted.token, email };
}

const unknownToken = (): string => randomBytes(32).toString('base64url');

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

describe('AC-12 preview', () => {
  it.each([
    ['without a session', null],
    ['with a session', 'invitee'],
  ] as const)(
    'AC-12 a valid token %s answers 200 with no-store and the invitation facts',
    async (_name, who) => {
      // Given
      const f = await fixture();
      const email = addr('ada');
      const { token } = await inviteToken(f, email, 'viewer');
      const headers = who ? { Cookie: f.w.people[who].cookie } : {};

      // When
      const response = await preview(f.c.app, token, headers);

      // Then
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(invitationPreviewResponse.parse(await response.json())).toEqual({
        workspaceName: f.name,
        inviterName: PEOPLE.owner.name,
        role: 'viewer',
        email,
        expiresAt: new Date(TEST_START + WEEK_MS).toISOString(),
      });
    },
  );

  it('AC-12 answers inviterName null when the inviter account was deleted', async () => {
    // Given
    const f = await fixture();
    const { id, token } = await inviteToken(f, addr('ada'));
    f.w.h.sqlite.prepare('UPDATE invitations SET invited_by_user_id = NULL WHERE id = ?').run(id);

    // When
    const response = await preview(f.c.app, token);

    // Then
    expect(response.status).toBe(200);
    expect(invitationPreviewResponse.parse(await response.json()).inviterName).toBeNull();
  });

  it('AC-12 changes nothing', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, addr('ada'));
    const before = JSON.stringify(rowsOf(f));

    // When
    const response = await preview(f.c.app, token);

    // Then
    expect(response.status).toBe(200);
    expect(JSON.stringify(rowsOf(f))).toBe(before);
  });

  it.each([
    ['an unknown token', unknownToken()],
    ['a token of 42 characters', 'a'.repeat(42)],
    ['a token of 44 characters', 'a'.repeat(44)],
    ['a token with a plus sign', `${'a'.repeat(42)}+`],
    ['a token with an equals sign', `${'a'.repeat(42)}=`],
    ['a token with an encoded slash', `${'a'.repeat(21)}%2F${'a'.repeat(21)}`],
  ])('AC-12 %s answers one 404 invitation_not_found (never 400)', async (_name, token) => {
    // Given
    const f = await fixture();
    const reference = await preview(f.c.app, unknownToken());

    // When
    const response = await preview(f.c.app, token);

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('invitation_not_found');
    expect(await response.text()).toBe(await reference.text());
  });
});

describe('AC-13 accept', () => {
  it('AC-13 a verified invitee with the same address joins with the invited role and the token dies', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, PEOPLE.invitee.email, 'admin');

    // When
    const response = await accept(f, f.w.people.invitee, token);

    // Then
    expect(response.status).toBe(200);
    expect(acceptInvitationResponse.parse(await response.json())).toEqual({ workspaceId: f.id });
    expect(roleOf(f, 'invitee')).toBe('admin');
    expect(rowsOf(f)).toEqual([]);
    const listed = await f.c.app.request('/api/workspaces', {
      headers: { Cookie: f.w.people.invitee.cookie },
    });
    expect(workspaceListResponse.parse(await listed.json()).workspaces).toContainEqual(
      expect.objectContaining({ id: f.id, role: 'admin' }),
    );
  });

  it('AC-13 after the accept the token answers 404 invitation_not_found on preview, accept and decline', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, PEOPLE.invitee.email);
    expect((await accept(f, f.w.people.invitee, token)).status).toBe(200);

    // When
    const responses = [
      await preview(f.c.app, token),
      await accept(f, f.w.people.invitee, token),
      await decline(f, null, token),
    ];

    // Then
    expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
    for (const response of responses) {
      expect((await errorOf(response)).code).toBe('invitation_not_found');
    }
  });

  it('AC-13 a user who is already a member keeps their role, gets the same 200 and the invitation is deleted', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, PEOPLE.invitee.email, 'admin');
    f.w.h.sqlite
      .prepare(
        'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(f.id, f.w.people.invitee.id, 'editor', TEST_START, TEST_START);

    // When
    const response = await accept(f, f.w.people.invitee, token);

    // Then
    expect(response.status).toBe(200);
    expect(acceptInvitationResponse.parse(await response.json())).toEqual({ workspaceId: f.id });
    expect(roleOf(f, 'invitee')).toBe('editor');
    expect(rowsOf(f)).toEqual([]);
  });

  it('AC-13 a failing membership insert answers 500 internal_error and the invitation still exists', async () => {
    // Given
    const w = await world();
    const real = createInvitationRepository(w.h.db);
    const failing: InvitationRepository = {
      ...real,
      transaction: (work) =>
        real.transaction((tx) =>
          work({
            ...tx,
            insertMembership: () => {
              throw new Error('disk full');
            },
          }),
        ),
    };
    const f = await fixture((world) => clocked(world, { invitationRepository: failing }));
    const { token } = await inviteToken(f, PEOPLE.invitee.email);

    // When
    const response = await accept(f, f.w.people.invitee, token);

    // Then
    expect(response.status).toBe(500);
    expect((await errorOf(response)).code).toBe('internal_error');
    expect(rowsOf(f)).toHaveLength(1);
    expect(roleOf(f, 'invitee')).toBeUndefined();
  });

  it('AC-13 an unverified email answers 403 email_not_verified, also when the address differs, and the invitation remains', async () => {
    // Given
    const f = await fixture();
    const ownAddress = await inviteToken(f, PEOPLE.unverified.email);
    const otherAddress = await inviteToken(f, PEOPLE.invitee.email);

    // When
    const own = await accept(f, f.w.people.unverified, ownAddress.token);
    const differs = await accept(f, f.w.people.unverified, otherAddress.token);

    // Then
    for (const response of [own, differs]) {
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('email_not_verified');
    }
    expect(rowsOf(f)).toHaveLength(2);
    expect(roleOf(f, 'unverified')).toBeUndefined();
  });

  it('AC-13 the stored address is compared in lower case with the invited address', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, PEOPLE.invitee.email);
    const set = f.w.h.sqlite.prepare('UPDATE users SET email = ? WHERE id = ?');
    set.run(PEOPLE.invitee.email.toUpperCase(), f.w.people.invitee.id);

    // When
    let response: Response;
    try {
      response = await accept(f, f.w.people.invitee, token);
    } finally {
      set.run(PEOPLE.invitee.email, f.w.people.invitee.id);
    }

    // Then
    expect(response.status).toBe(200);
    expect(roleOf(f, 'invitee')).toBe('editor');
  });

  it('AC-13 a different verified address answers 403 invitation_email_mismatch and the invitation remains', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, PEOPLE.invitee.email);

    // When
    const response = await accept(f, f.w.people.other, token);

    // Then
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('invitation_email_mismatch');
    expect(rowsOf(f)).toHaveLength(1);
    expect(roleOf(f, 'other')).toBeUndefined();
  });

  it('AC-13 without a session answers 401 unauthenticated and the invitation remains', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, PEOPLE.invitee.email);

    // When
    const response = await accept(f, null, token);

    // Then
    expect(response.status).toBe(401);
    expect((await errorOf(response)).code).toBe('unauthenticated');
    expect(rowsOf(f)).toHaveLength(1);
  });

  it.each([
    ['a missing token', {}, ['token']],
    ['a token of 42 characters', { token: 'a'.repeat(42) }, ['token']],
    ['a token with a plus sign', { token: `${'a'.repeat(42)}+` }, ['token']],
    ['an unknown key', { token: 'a'.repeat(43), extra: 1 }, ['']],
  ] as const)('AC-13 %s answers 400 validation_failed with details', async (_name, body, paths) => {
    // Given
    const f = await fixture();

    // When
    const response = await post(f.c.app, f.w.people.invitee, '/api/invitations/accept', body);

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('validation_failed');
    expect(error.details?.map((detail) => detail.path)).toEqual(paths);
  });

  it.each([
    ['a foreign Origin', 'https://evil.example'],
    ['no Origin', null],
  ] as const)(
    'AC-13 %s answers 403 origin_rejected and the invitation remains',
    async (_name, origin) => {
      // Given
      const f = await fixture();
      const { token } = await inviteToken(f, PEOPLE.invitee.email);

      // When
      const response = await accept(f, f.w.people.invitee, token, { origin });

      // Then
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('origin_rejected');
      expect(rowsOf(f)).toHaveLength(1);
    },
  );

  it('AC-13 an expired token answers 404 invitation_not_found at exactly the expiry time', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, PEOPLE.invitee.email);
    f.c.advance(WEEK_MS);

    // When
    const response = await accept(f, f.w.people.invitee, token);

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('invitation_not_found');
    expect(roleOf(f, 'invitee')).toBeUndefined();
  });

  it('AC-13 the token still works one millisecond before the expiry', async () => {
    // Given
    const f = await fixture();
    const { token } = await inviteToken(f, PEOPLE.invitee.email);
    f.c.advance(WEEK_MS - 1);

    // When
    const response = await accept(f, f.w.people.invitee, token);

    // Then
    expect(response.status).toBe(200);
  });
});

describe('AC-14 decline', () => {
  it.each([
    ['without a session', null],
    ['by the invited user', 'invitee'],
    ['by a user with another address', 'other'],
  ] as const)(
    'AC-14 %s answers 204 without a body, deletes the invitation and adds no member',
    async (_name, who) => {
      // Given
      const f = await fixture();
      const { token } = await inviteToken(f, PEOPLE.invitee.email);
      const mails = f.w.h.sent.length;

      // When
      const response = await decline(f, who ? f.w.people[who] : null, token);

      // Then
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
      expect(rowsOf(f)).toEqual([]);
      expect(roleOf(f, 'invitee')).toBeUndefined();
      expect(roleOf(f, 'other')).toBeUndefined();
      await settleMails();
      expect(f.w.h.sent.length).toBe(mails);
      expect((await preview(f.c.app, token)).status).toBe(404);
    },
  );

  it.each([
    ['a missing token', {}, ['token']],
    ['a malformed token', { token: 'a'.repeat(42) }, ['token']],
    ['an unknown key', { token: 'a'.repeat(43), extra: 1 }, ['']],
  ] as const)('AC-14 %s answers 400 validation_failed with details', async (_name, body, paths) => {
    // Given
    const f = await fixture();

    // When
    const response = await post(f.c.app, null, '/api/invitations/decline', body);

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('validation_failed');
    expect(error.details?.map((detail) => detail.path)).toEqual(paths);
  });

  it.each([
    ['a foreign Origin', 'https://evil.example'],
    ['no Origin', null],
  ] as const)(
    'AC-14 %s answers 403 origin_rejected and the invitation remains',
    async (_name, origin) => {
      // Given
      const f = await fixture();
      const { token } = await inviteToken(f, PEOPLE.invitee.email);

      // When
      const response = await decline(f, null, token, { origin });

      // Then
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('origin_rejected');
      expect(rowsOf(f)).toHaveLength(1);
    },
  );
});

/** Repository calls are counted, so a test can show that a refused request read nothing. */
function countingRepository(real: InvitationRepository): {
  repository: InvitationRepository;
  calls: string[];
} {
  const calls: string[] = [];
  const entries = Object.entries(real).map(([name, method]) => [
    name,
    (...args: unknown[]) => {
      calls.push(name);
      return (method as (...parameters: unknown[]) => unknown)(...args);
    },
  ]);
  return { repository: Object.fromEntries(entries) as unknown as InvitationRepository, calls };
}

describe('AC-15 per-IP limit on preview, accept and decline', () => {
  const forwarded = (value: string | null): Record<string, string> =>
    value === null ? {} : { 'X-Forwarded-For': value };

  /** `count` requests that reach the limiter: previews of an unknown token with the given header. */
  async function hit(f: Fixture, count: number, header: string | null): Promise<number[]> {
    const statuses: number[] = [];
    for (let index = 0; index < count; index += 1) {
      statuses.push((await preview(f.c.app, unknownToken(), forwarded(header))).status);
    }
    return statuses;
  }

  it('AC-15 the 31st request of one IP (any mix and outcome) answers 429 rate_limited with Retry-After, reads nothing and writes nothing', async () => {
    // Given
    const w = await world();
    const counted = countingRepository(createInvitationRepository(w.h.db));
    const f = await fixture((world) =>
      clocked(world, { invitationRepository: counted.repository }),
    );
    const valid = seed(f);
    const headers = forwarded(IP_A);
    const setup: number[] = [];
    for (let index = 0; index < 10; index += 1) {
      setup.push((await preview(f.c.app, unknownToken(), headers)).status);
      setup.push(
        (
          await post(
            f.c.app,
            null,
            '/api/invitations/accept',
            { token: unknownToken() },
            { headers },
          )
        ).status,
      );
      setup.push(
        (
          await post(
            f.c.app,
            null,
            '/api/invitations/decline',
            { token: unknownToken() },
            { headers },
          )
        ).status,
      );
    }
    expect(setup).toHaveLength(30);
    expect(setup).not.toContain(429);
    f.c.advance(5000);
    const callsBefore = counted.calls.length;

    // When
    const response = await decline(f, null, valid.token, { headers });

    // Then
    expect(response.status).toBe(429);
    expect((await errorOf(response)).code).toBe('rate_limited');
    expect(response.headers.get('Retry-After')).toBe('55');
    expect(counted.calls.length).toBe(callsBefore);
    expect(rowsOf(f)).toHaveLength(1);
  });

  it('AC-15 another IP is not affected and after the window the same IP is served again', async () => {
    // Given
    const f = await fixture();
    const valid = seed(f);
    expect(await hit(f, 30, IP_A)).not.toContain(429);
    expect((await preview(f.c.app, valid.token, forwarded(IP_A))).status).toBe(429);

    // When
    const otherIp = await preview(f.c.app, valid.token, forwarded(IP_B));
    f.c.advance(MINUTE_MS);
    const afterWindow = await preview(f.c.app, valid.token, forwarded(IP_A));

    // Then
    expect(otherIp.status).toBe(200);
    expect(afterWindow.status).toBe(200);
  });

  it.each([
    ['a single value', IP_A, IP_A],
    ['a single value with spaces around it', IP_C, `  ${IP_C}  `],
    [
      'an IPv4-mapped IPv6 value in upper case, which shares the key of its IPv4',
      '::FFFF:203.0.113.10',
      '203.0.113.10',
    ],
    ['two IPv6 addresses of one /64 prefix', '2001:db8:1:2::1', '2001:db8:1:2::ffff'],
    ['no header', null, null],
    ['an empty header', '', null],
    ['a value that is not an IP address', 'not-an-ip', null],
  ] as const)(
    'AC-15 30 requests with %s make the 31st answer 429 rate_limited',
    async (_name, first, second) => {
      // Given
      const f = await fixture();
      expect(await hit(f, 30, first)).not.toContain(429);

      // When
      const response = await preview(f.c.app, unknownToken(), forwarded(second));

      // Then
      expect(response.status).toBe(429);
      expect((await errorOf(response)).code).toBe('rate_limited');
    },
  );

  it('AC-15 30 requests with a two-value header use the fallback key: the 31st without a header answers 429 and each single value is still served', async () => {
    // Given
    const f = await fixture();
    expect(await hit(f, 30, `${IP_B}, ${IP_C}`)).not.toContain(429);

    // When
    const withoutHeader = await preview(f.c.app, unknownToken(), forwarded(null));
    const singleB = await preview(f.c.app, unknownToken(), forwarded(IP_B));
    const singleC = await preview(f.c.app, unknownToken(), forwarded(IP_C));

    // Then
    expect(withoutHeader.status).toBe(429);
    expect(singleB.status).toBe(404);
    expect(singleC.status).toBe(404);
  });

  it('AC-15 a 31st accept and a 31st decline with an empty body answer 429 before body validation', async () => {
    // Given
    const f = await fixture();
    expect(await hit(f, 30, IP_A)).not.toContain(429);
    const options = { headers: forwarded(IP_A) };

    // When
    const accepted = await post(
      f.c.app,
      f.w.people.invitee,
      '/api/invitations/accept',
      {},
      options,
    );
    const declined = await post(f.c.app, null, '/api/invitations/decline', {}, options);

    // Then
    expect(accepted.status).toBe(429);
    expect((await errorOf(accepted)).code).toBe('rate_limited');
    expect(declined.status).toBe(429);
    expect((await errorOf(declined)).code).toBe('rate_limited');
  });

  it('AC-15 an accept without a session answers 429 before 401 once the limit is reached', async () => {
    // Given
    const f = await fixture();
    expect(await hit(f, 30, IP_A)).not.toContain(429);

    // When
    const response = await post(
      f.c.app,
      null,
      '/api/invitations/accept',
      { token: unknownToken() },
      {
        headers: forwarded(IP_A),
      },
    );

    // Then
    expect(response.status).toBe(429);
    expect((await errorOf(response)).code).toBe('rate_limited');
  });
});

describe('AC-16 one answer for every invalid token', () => {
  type Prepare = (f: Fixture) => Promise<string>;
  const states: [string, Prepare][] = [
    ['unknown', () => Promise.resolve(unknownToken())],
    [
      'expired',
      async (f) => {
        const { token } = await inviteToken(f, PEOPLE.invitee.email);
        f.c.advance(WEEK_MS);
        return token;
      },
    ],
    [
      'replaced by a re-invite',
      async (f) => {
        const { token } = await inviteToken(f, PEOPLE.invitee.email);
        await inviteToken(f, PEOPLE.invitee.email);
        return token;
      },
    ],
    [
      'replaced by a resend',
      async (f) => {
        const { id, token } = await inviteToken(f, PEOPLE.invitee.email);
        const resent = await post(
          f.c.app,
          f.w.people.owner,
          `/api/workspaces/${f.id}/invitations/${id}/resend`,
        );
        expect(resent.status).toBe(200);
        return token;
      },
    ],
    [
      'revoked',
      async (f) => {
        const { id, token } = await inviteToken(f, PEOPLE.invitee.email);
        const revoked = await f.c.app.request(`/api/workspaces/${f.id}/invitations/${id}`, {
          method: 'DELETE',
          headers: { Origin: TEST_ORIGIN, Cookie: f.w.people.owner.cookie },
        });
        expect(revoked.status).toBe(204);
        return token;
      },
    ],
    [
      'accepted',
      async (f) => {
        const { token } = await inviteToken(f, PEOPLE.invitee.email);
        expect((await accept(f, f.w.people.invitee, token)).status).toBe(200);
        return token;
      },
    ],
    [
      'declined',
      async (f) => {
        const { token } = await inviteToken(f, PEOPLE.invitee.email);
        expect((await decline(f, null, token)).status).toBe(204);
        return token;
      },
    ],
  ];

  const routes: [string, (f: Fixture, token: string) => Promise<Response> | Response][] = [
    ['preview', (f, token) => preview(f.c.app, token)],
    ['accept', (f, token) => accept(f, f.w.people.invitee, token)],
    ['decline', (f, token) => decline(f, null, token)],
  ];

  const shapeOf = async (response: Response) => ({
    status: response.status,
    headers: headersWithoutVolatile(response),
    body: await response.clone().text(),
  });

  it.each(
    states.flatMap(([state, prepare]) =>
      routes.map(([route, call]) => [`${state} token on ${route}`, prepare, call] as const),
    ),
  )(
    'AC-16 a(n) %s answers 404 invitation_not_found with the body and headers of an unknown token',
    async (_name, prepare, call) => {
      // Given
      const f = await fixture();
      const reference = await shapeOf(await call(f, unknownToken()));
      const token = await prepare(f);

      // When
      const response = await call(f, token);

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('invitation_not_found');
      expect(await shapeOf(response)).toEqual(reference);
    },
  );

  it('AC-16 a malformed token answers on preview the same 404 as an unknown token', async () => {
    // Given
    const f = await fixture();
    const reference = await shapeOf(await preview(f.c.app, unknownToken()));

    // When
    const response = await preview(f.c.app, 'a'.repeat(42));

    // Then
    expect(await shapeOf(response)).toEqual(reference);
    expect((await errorOf(response)).code).toBe('invitation_not_found');
  });
});

describe('AC-17 no email or token in logs', () => {
  it('AC-17 invitation events carry ids only and every invitation path is logged redacted', async () => {
    // Given
    const f = await fixture();
    const marker = f.w.h.lines.length;
    const first = await inviteToken(f, PEOPLE.invitee.email, 'viewer');
    const second = await inviteToken(f, addr('declined'));
    const third = await inviteToken(f, addr('revoked'));
    const unknown = unknownToken();
    secrets.push(unknown);
    const ownerRoute = `/api/workspaces/${f.id}/invitations`;

    // When
    const statuses = [
      (await f.c.app.request(`/invite/${first.token}`)).status,
      (await f.c.app.request(`/invite/${unknown}`)).status,
      (await preview(f.c.app, first.token)).status,
      (await preview(f.c.app, unknown)).status,
      (await post(f.c.app, f.w.people.owner, `${ownerRoute}/${second.id}/resend`)).status,
      (
        await f.c.app.request(`${ownerRoute}/${third.id}`, {
          method: 'DELETE',
          headers: { Origin: TEST_ORIGIN, Cookie: f.w.people.owner.cookie },
        })
      ).status,
      (await accept(f, f.w.people.invitee, first.token)).status,
      (await decline(f, null, second.token)).status,
    ];

    // Then
    await settleMails();
    expect(statuses.slice(2)).toEqual([200, 404, 200, 204, 200, 404]);
    const lines = f.w.h.lines.slice(marker);
    const text = lines.join('\n');
    const paths = logEntries(f.w.h, 'request').map((entry) => entry['path']);
    expect(paths).toContain('/invite/:token');
    expect(paths).toContain('/api/invitations/:token');
    expect(text).not.toContain(first.token);
    expect(text).not.toContain(unknown);
    expect(text).not.toMatch(/\/invite\/(?!:token)/);
    const created = logEntries(f.w.h, 'invitation_created').find(
      (entry) => entry['invitationId'] === first.id,
    );
    expect(created).toMatchObject({ workspaceId: f.id, userId: f.w.people.owner.id });
  });
});
