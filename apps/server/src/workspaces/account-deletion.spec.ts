import { randomBytes, randomUUID } from 'node:crypto';
import { ApiError, deletionCheckResponse } from '@synapse/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DELETE_USER_PATH,
  TEST_ORIGIN,
  TEST_PASSWORD,
  UNAUTHENTICATED_BODY,
  WRONG_PASSWORD,
  createAuthHarness,
  createIpSource,
  findLeaks,
  forwardedFor,
  logEntries,
  meOf,
  parseSetCookie,
  sessionCookiePair,
  settleMails,
  waitForMails,
  withCookie,
  type AuthHarness,
  type AuthHarnessOptions,
} from '../test-support.js';

const RUN = randomBytes(4).toString('hex');
const NOW = 1_700_000_000_000;
const DELETION_CHECK = '/api/me/deletion-check';

type Who = 'u' | 'm' | 'v';

const EMAILS: Record<Who, string> = {
  u: `uma.host-${RUN}@example.com`,
  m: `mia.member-${RUN}@example.com`,
  v: `vic.other-${RUN}@example.com`,
};
const USER_NAMES: Record<Who, string> = {
  u: `Uma Host ${RUN}`,
  m: `Mia Member ${RUN}`,
  v: `Vic Other ${RUN}`,
};
const NAMES = {
  alpha: `Alpha-${RUN}`,
  beta: `beta-${RUN}`,
  solo: `solo-${RUN}`,
  gamma: `Gamma-${RUN}`,
  shared: `Shared-${RUN}`,
  second: `Second-${RUN}`,
};

/** Everything that must never appear in a log line of this suite (AC-6). */
const NEEDLES = [
  ...Object.values(EMAILS),
  ...Object.values(USER_NAMES),
  ...Object.values(NAMES),
  TEST_PASSWORD,
  WRONG_PASSWORD,
];

const tracked: AuthHarness[] = [];
const track = (h: AuthHarness): AuthHarness => {
  tracked.push(h);
  return h;
};

afterEach(() => {
  // AC-6: per-test whole-log check (lines only; the response bodies carry names by design).
  const leaks = tracked.flatMap((h) => findLeaks({ lines: h.lines, bodies: [] }, NEEDLES));
  tracked.length = 0;
  expect(leaks).toEqual([]);
});

interface Person {
  id: string;
  cookie: string;
}

interface World {
  h: AuthHarness;
  people: Record<Who, Person>;
}

/** A harness with the requested users signed in (verified, with a personal workspace each). */
async function world(
  who: Who[] = ['u'],
  options: AuthHarnessOptions = {},
): Promise<World & { people: Record<Who, Person> }> {
  const h = track(createAuthHarness(options));
  const people = {} as Record<Who, Person>;
  for (const key of who) {
    const response = await h.createVerifiedUser(EMAILS[key], TEST_PASSWORD, USER_NAMES[key]);
    const id = h.queryAll<{ id: string }>('SELECT id FROM users WHERE email = ?', EMAILS[key])[0]
      ?.id;
    const cookie = sessionCookiePair(response);
    if (!id || !cookie) throw new Error('world setup failed');
    people[key] = { id, cookie };
  }
  return { h, people };
}

type Seed = { user: Person; role: 'owner' | 'admin' | 'editor' | 'viewer' };

/** An organization workspace with the given memberships and `invitations` pending invitations. */
function org(
  w: World,
  name: string,
  owner: Person,
  others: Seed[] = [],
  invitations: { id: string; by: Person }[] = [],
  createdAt = NOW,
): string {
  const id = randomUUID();
  const run = (sql: string, ...parameters: unknown[]) => w.h.sqlite.prepare(sql).run(...parameters);
  run(
    "INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES (?, ?, 'organization', ?, ?, ?)",
    id,
    name,
    owner.id,
    createdAt,
    createdAt,
  );
  const member = (user: Person, role: string) =>
    run(
      'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      id,
      user.id,
      role,
      NOW,
      NOW,
    );
  member(owner, 'owner');
  for (const { user, role } of others) member(user, role);
  for (const invitation of invitations) {
    run(
      "INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by_user_id, expires_at, created_at) VALUES (?, ?, ?, 'viewer', ?, ?, ?, ?)",
      invitation.id,
      id,
      `${invitation.id}-${RUN}@example.com`,
      `hash-${invitation.id}-${RUN}`,
      invitation.by.id,
      NOW + 86_400_000,
      NOW,
    );
  }
  return id;
}

/** Every row of every table, as text: a byte-for-byte stand-in for the database. */
function dump(h: AuthHarness): string {
  const tables = h
    .queryAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => row.name);
  return JSON.stringify(
    tables.map((table) => [table, h.queryAll(`SELECT * FROM "${table}" ORDER BY rowid`)]),
  );
}

const check = (w: World, cookie?: string) => w.h.get(DELETION_CHECK, cookie ?? w.people.u.cookie);

const remove = (
  w: World,
  password = TEST_PASSWORD,
  extra: ReturnType<typeof withCookie> = withCookie(w.people.u.cookie),
) => w.h.post(DELETE_USER_PATH, { password }, extra);

const call = (
  w: World,
  who: Who,
  method: 'POST' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<Response> =>
  w.h.send(path, {
    method,
    headers: {
      Origin: TEST_ORIGIN,
      Cookie: w.people[who].cookie,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const deletedMails = (w: World) => w.h.mailsOf(EMAILS.u, 'account-deleted');

const errorOf = async (response: Response): Promise<{ code: string; message: string }> =>
  ApiError.parse(await response.clone().json()).error;

const countOf = (w: World, sql: string, ...parameters: unknown[]): number =>
  w.h.queryAll<{ n: number }>(sql, ...parameters)[0]?.n ?? -1;

/** U owns `Shared` with member M (a blocking workspace). */
const blockedWorld = async (options: AuthHarnessOptions = {}) => {
  const w = await world(['u', 'm'], options);
  const shared = org(w, NAMES.shared, w.people.u, [{ user: w.people.m, role: 'viewer' }]);
  return { w, shared };
};

describe('GET /api/me/deletion-check (AC-2)', () => {
  it('AC-2 lists blocking and deleted workspaces in order, with no-store, and omits Gamma and the personal workspace', async () => {
    // Given
    const w = await world(['u', 'm', 'v']);
    const { u, m, v } = w.people;
    const betaId = org(w, NAMES.beta, u, [
      { user: m, role: 'viewer' },
      { user: v, role: 'admin' },
    ]);
    const alphaId = org(w, NAMES.alpha, u, [{ user: m, role: 'editor' }]);
    const soloId = org(w, NAMES.solo, u, [], [{ id: 'inv-solo', by: u }]);
    org(w, NAMES.gamma, v, [{ user: u, role: 'editor' }]);

    // When
    const response = await check(w);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(deletionCheckResponse.parse(await response.json())).toEqual({
      blocking: [
        { id: alphaId, name: NAMES.alpha, memberCount: 2 },
        { id: betaId, name: NAMES.beta, memberCount: 3 },
      ],
      deletedWithAccount: [{ id: soloId, name: NAMES.solo }],
    });
  });

  it('AC-2 orders names case-insensitively and ties by createdAt then id', async () => {
    // Given
    const w = await world(['u', 'm']);
    const { u, m } = w.people;
    const member: Seed[] = [{ user: m, role: 'viewer' }];
    const upper = org(w, `B-${RUN}`, u, member, [], NOW + 1);
    const lowerLater = org(w, `b-${RUN}`, u, member, [], NOW + 2);
    const lowerEarlier = org(w, `b-${RUN}`, u, member, [], NOW);

    // When
    const response = await check(w);

    // Then
    const { blocking } = deletionCheckResponse.parse(await response.json());
    expect(blocking.map((entry) => entry.id)).toEqual([lowerEarlier, upper, lowerLater]);
  });

  it('AC-2 answers empty lists for a host who owns only the personal workspace', async () => {
    // Given
    const w = await world();

    // When
    const response = await check(w);

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ blocking: [], deletedWithAccount: [] });
  });

  it('AC-2 leaves the database byte-for-byte unchanged and creates no personal workspace', async () => {
    // Given
    const w = await world();
    org(w, NAMES.solo, w.people.u);
    w.h.sqlite.prepare("DELETE FROM workspaces WHERE kind = 'personal'").run();
    const before = dump(w.h);

    // When
    const responses = [await check(w), await check(w), await check(w)];

    // Then
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(dump(w.h)).toBe(before);
    expect(countOf(w, "SELECT COUNT(*) AS n FROM workspaces WHERE kind = 'personal'")).toBe(0);
  });

  it.each(['admin', 'editor', 'viewer'] as const)(
    'AC-2 never lists a workspace where the user is %s',
    async (role) => {
      // Given
      const w = await world(['u', 'v']);
      org(w, NAMES.gamma, w.people.v, [{ user: w.people.u, role }]);

      // When
      const response = await check(w);

      // Then
      expect(await response.json()).toEqual({ blocking: [], deletedWithAccount: [] });
    },
  );

  it('AC-2 does not list a former owner after a transfer', async () => {
    // Given
    const { w, shared } = await blockedWorld();
    const transfer = await call(w, 'u', 'POST', `/api/workspaces/${shared}/transfer`, {
      userId: w.people.m.id,
    });
    expect(transfer.status).toBe(200);

    // When
    const response = await check(w);

    // Then
    expect(await response.json()).toEqual({ blocking: [], deletedWithAccount: [] });
  });

  it('AC-2 answers each host only their own workspaces', async () => {
    // Given
    const { w } = await blockedWorld();

    // When
    const response = await check(w, w.people.m.cookie);

    // Then
    expect(await response.json()).toEqual({ blocking: [], deletedWithAccount: [] });
  });

  it('AC-2 answers 401 unauthenticated without a session cookie', async () => {
    // Given
    const w = await world();

    // When
    const response = await w.h.get(DELETION_CHECK);

    // Then
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHENTICATED_BODY);
  });

  it('AC-2 answers 401 unauthenticated with an invalid session cookie', async () => {
    // Given
    const w = await world();
    const name = w.people.u.cookie.split('=')[0] ?? '';

    // When
    const response = await check(w, `${name}=not-a-real-session`);

    // Then
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHENTICATED_BODY);
  });

  it('AC-2 answers 401 unauthenticated with an expired session', async () => {
    // Given
    const w = await world();
    w.h.sqlite.prepare('UPDATE auth_sessions SET expires_at = ?').run(Date.now() - 1000);

    // When
    const response = await check(w);

    // Then
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHENTICATED_BODY);
  });
});

describe('POST /api/auth/delete-user while U owns a shared workspace (AC-1, AC-3)', () => {
  it('AC-1 answers 409 owns_shared_workspaces with no details and no identifiers, and logs no auth_library_error', async () => {
    // Given
    const { w, shared } = await blockedWorld();

    // When
    const response = await remove(w);

    // Then
    expect(response.status).toBe(409);
    const body = (await response.clone().json()) as { error: Record<string, unknown> };
    expect(Object.keys(body.error).sort()).toEqual(['code', 'message']);
    const error = await errorOf(response);
    expect(error.code).toBe('owns_shared_workspaces');
    const text = error.message.toLowerCase();
    for (const secret of [...NEEDLES, w.people.u.id, w.people.m.id, shared]) {
      expect(text).not.toContain(secret.toLowerCase());
    }
    expect(logEntries(w.h, 'auth_library_error')).toEqual([]);
  });

  it('AC-3 leaves every row unchanged, keeps the session cookie working and sends no account-deleted mail', async () => {
    // Given
    const { w } = await blockedWorld();
    const before = dump(w.h);

    // When
    const response = await remove(w);
    await settleMails();

    // Then
    expect(response.status).toBe(409);
    expect(dump(w.h)).toBe(before);
    expect(
      response.headers
        .getSetCookie()
        .map(parseSetCookie)
        .filter((entry) => entry.name.endsWith('session_token')),
    ).toEqual([]);
    expect((await meOf(w.h, w.people.u.cookie)).status).toBe(200);
    expect(deletedMails(w)).toEqual([]);
  });

  it('AC-3 answers the same single 409 for two blocking workspaces, without a workspace list', async () => {
    // Given
    const { w: one } = await blockedWorld();
    const single = await remove(one);
    const { w } = await blockedWorld();
    org(w, NAMES.second, w.people.u, [{ user: w.people.m, role: 'admin' }]);

    // When
    const response = await remove(w);

    // Then
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(await single.json());
  });

  it('AC-3 answers 400 invalid_current_password for a wrong password and deletes nothing', async () => {
    // Given
    const { w } = await blockedWorld();
    const before = dump(w.h);

    // When
    const response = await remove(w, WRONG_PASSWORD);

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('invalid_current_password');
    expect(dump(w.h)).toBe(before);
  });

  it('AC-3 answers 401 unauthenticated without a session and deletes nothing', async () => {
    // Given
    const { w } = await blockedWorld();
    const before = dump(w.h);

    // When
    const response = await w.h.post(DELETE_USER_PATH, { password: TEST_PASSWORD });

    // Then
    expect(response.status).toBe(401);
    expect((await errorOf(response)).code).toBe('unauthenticated');
    expect(dump(w.h)).toBe(before);
  });

  it('AC-3 answers 403 origin_rejected for a foreign Origin and deletes nothing', async () => {
    // Given
    const { w } = await blockedWorld();
    const before = dump(w.h);

    // When
    const response = await remove(
      w,
      TEST_PASSWORD,
      withCookie(w.people.u.cookie, { origin: 'https://evil.example' }),
    );

    // Then
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('origin_rejected');
    expect(dump(w.h)).toBe(before);
  });

  it('AC-3 answers 429 rate_limited for the sixth request in 60 s from one IP and deletes nothing', async () => {
    // Given
    const { w } = await blockedWorld({ limits: 'on' });
    const ip = createIpSource()();
    const fromIp = withCookie(w.people.u.cookie, forwardedFor(ip));
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await remove(w, WRONG_PASSWORD, fromIp)).status).toBe(400);
    }
    const before = dump(w.h);

    // When
    const response = await remove(w, TEST_PASSWORD, fromIp);

    // Then
    expect(response.status).toBe(429);
    expect((await errorOf(response)).code).toBe('rate_limited');
    expect(dump(w.h)).toBe(before);
  });
});

describe('POST /api/auth/delete-user once the block is resolved (AC-4)', () => {
  /**
   * U owns W (member M, an invitation from U), "solo" alone (with a pending invitation) and is an editor
   * in V's Gamma, where U sent an invitation.
   */
  async function resolvable() {
    const w = await world(['u', 'm', 'v']);
    const { u, m, v } = w.people;
    const wId = org(w, NAMES.shared, u, [{ user: m, role: 'viewer' }], [{ id: 'inv-w', by: u }]);
    org(w, NAMES.solo, u, [], [{ id: 'inv-solo', by: u }]);
    org(
      w,
      NAMES.gamma,
      v,
      [
        { user: u, role: 'editor' },
        { user: m, role: 'viewer' },
      ],
      [{ id: 'inv-gamma', by: u }],
    );
    return { w, wId };
  }

  const resolutions: Record<string, (w: World, wId: string) => Promise<Response>> = {
    'U transferred W to M': (w, wId) =>
      call(w, 'u', 'POST', `/api/workspaces/${wId}/transfer`, { userId: w.people.m.id }),
    'M left W': (w, wId) => call(w, 'm', 'POST', `/api/workspaces/${wId}/leave`),
    'U deleted W': (w, wId) =>
      call(w, 'u', 'DELETE', `/api/workspaces/${wId}`, { confirmName: NAMES.shared }),
  };

  const labelOf = (w: World, id: string): string =>
    Object.entries(w.people).find(([, person]) => person.id === id)?.[0] ?? id;

  const orgMemberships = (w: World): string[] =>
    w.h
      .queryAll<{ name: string; user_id: string; role: string }>(
        "SELECT w.name, m.user_id, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE w.kind = 'organization'",
      )
      .map((row) => `${row.name.replace(`-${RUN}`, '')}|${labelOf(w, row.user_id)}|${row.role}`)
      .sort();

  it.each(Object.keys(resolutions))(
    'AC-4 deletes the account after "%s" with the exact end state',
    async (resolution) => {
      // Given
      const { w, wId } = await resolvable();
      const resolved = await resolutions[resolution]?.(w, wId);
      expect([200, 204]).toContain(resolved?.status);

      // When
      const response = await remove(w);
      await waitForMails(w.h, EMAILS.u, 'account-deleted', 1);

      // Then
      expect(response.status).toBe(200);
      const cleared = response.headers
        .getSetCookie()
        .map(parseSetCookie)
        .find((entry) => entry.name.endsWith('session_token'));
      expect(cleared?.value).toBe('');
      expect(deletedMails(w)).toHaveLength(1);
      const { u, m, v } = w.people;
      expect(countOf(w, 'SELECT COUNT(*) AS n FROM users WHERE id = ?', u.id)).toBe(0);
      expect(countOf(w, 'SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?', u.id)).toBe(0);
      expect(countOf(w, 'SELECT COUNT(*) AS n FROM workspaces WHERE owner_user_id = ?', u.id)).toBe(
        0,
      );
      expect(countOf(w, 'SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?', u.id)).toBe(0);
      expect(
        w.h
          .queryAll<{ owner_user_id: string }>(
            "SELECT owner_user_id FROM workspaces WHERE kind = 'personal'",
          )
          .map((row) => row.owner_user_id)
          .sort(),
      ).toEqual([m.id, v.id].sort());
      const transferred = resolution === 'U transferred W to M';
      expect(orgMemberships(w)).toEqual(
        ['Gamma|v|owner', 'Gamma|m|viewer', ...(transferred ? ['Shared|m|owner'] : [])].sort(),
      );
      expect(
        w.h.queryAll<{ id: string; invited_by_user_id: string | null }>(
          'SELECT id, invited_by_user_id FROM invitations ORDER BY id',
        ),
      ).toEqual([
        { id: 'inv-gamma', invited_by_user_id: null },
        ...(transferred ? [{ id: 'inv-w', invited_by_user_id: null }] : []),
      ]);
    },
  );

  it('AC-4 succeeds for a host who owns only the personal workspace', async () => {
    // Given
    const w = await world(['u', 'v']);

    // When
    const response = await remove(w);
    await waitForMails(w.h, EMAILS.u, 'account-deleted', 1);

    // Then
    expect(response.status).toBe(200);
    expect(countOf(w, 'SELECT COUNT(*) AS n FROM users WHERE id = ?', w.people.u.id)).toBe(0);
    expect(
      countOf(w, 'SELECT COUNT(*) AS n FROM workspaces WHERE owner_user_id = ?', w.people.u.id),
    ).toBe(0);
    expect(countOf(w, 'SELECT COUNT(*) AS n FROM workspaces')).toBe(1);
    expect(countOf(w, 'SELECT COUNT(*) AS n FROM users')).toBe(1);
  });

  it('AC-4 does not block on a pending invitation alone and deletes the workspace with it', async () => {
    // Given
    const w = await world();
    org(w, NAMES.solo, w.people.u, [], [{ id: 'inv-solo', by: w.people.u }]);

    // When
    const response = await remove(w);
    await waitForMails(w.h, EMAILS.u, 'account-deleted', 1);

    // Then
    expect(response.status).toBe(200);
    expect(countOf(w, 'SELECT COUNT(*) AS n FROM workspaces')).toBe(0);
    expect(countOf(w, 'SELECT COUNT(*) AS n FROM invitations')).toBe(0);
  });
});

describe('one rule for the check and the block (AC-5)', () => {
  const cases: [string, (w: World) => void][] = [
    ['a personal workspace only', () => undefined],
    [
      'a shared workspace with a second member',
      (w) => void org(w, NAMES.shared, w.people.u, [{ user: w.people.m, role: 'viewer' }]),
    ],
    [
      'a workspace owned alone and an admin seat elsewhere',
      (w) => {
        org(w, NAMES.solo, w.people.u);
        org(w, NAMES.gamma, w.people.m, [{ user: w.people.u, role: 'admin' }]);
      },
    ],
  ];

  it.each(cases)(
    'AC-5 refuses the deletion exactly when the check lists a blocking workspace: %s',
    async (_name, arrange) => {
      // Given
      const w = await world(['u', 'm']);
      arrange(w);
      const { blocking } = deletionCheckResponse.parse(await (await check(w)).json());

      // When
      const response = await remove(w);

      // Then
      expect(response.status).toBe(blocking.length > 0 ? 409 : 200);
    },
  );
});

describe('logging of a refused deletion (AC-6)', () => {
  it('AC-6 logs one info account_deletion_blocked line with request id, user id and blockingCount only', async () => {
    // Given
    const { w } = await blockedWorld();
    org(w, NAMES.second, w.people.u, [{ user: w.people.m, role: 'admin' }]);

    // When
    const response = await remove(w);

    // Then
    expect(response.status).toBe(409);
    const lines = logEntries(w.h, 'account_deletion_blocked');
    expect(lines).toHaveLength(1);
    const { time, level, msg, requestId, userId, blockingCount, ...rest } = lines[0] ?? {};
    expect(typeof time).toBe('string');
    expect([level, msg, userId, blockingCount]).toEqual([
      'info',
      'account_deletion_blocked',
      w.people.u.id,
      2,
    ]);
    expect(requestId).toBe(response.headers.get('X-Request-Id'));
    expect(rest).toEqual({});
  });

  it('AC-6 logs nothing about the refusal when the deletion is allowed', async () => {
    // Given
    const w = await world();

    // When
    const response = await remove(w);

    // Then
    expect(response.status).toBe(200);
    expect(logEntries(w.h, 'account_deletion_blocked')).toEqual([]);
  });
});
