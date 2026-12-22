import { workspaceListResponse, workspaceResponse } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import {
  OTHER_EMAIL,
  OTHER_PASSWORD,
  TEST_EMAIL,
  TEST_PASSWORD,
  UNAUTHENTICATED_BODY,
  createAuthHarness,
  logEntries,
  parseSetCookie,
  sessionCookiePair,
  tamperLastSegment,
  trackHarnesses,
  withCookie,
  MINUTE_MS,
  TEST_START,
  type AuthHarness,
  type AuthHarnessOptions,
} from '../test-support.js';
import { WORKSPACES_PATH } from './workspace-routes.js';

// AC-15: no address in any log line or body of any test here.
const track = trackHarnesses([TEST_EMAIL, OTHER_EMAIL, TEST_PASSWORD, OTHER_PASSWORD]);

const NOW = 1_700_000_000_000;

const userIdOf = (h: AuthHarness, email: string): string =>
  h.queryAll<{ id: string }>('SELECT id FROM users WHERE email = ?', email)[0]?.id ?? '';

const count = (h: AuthHarness, sql: string, ...parameters: unknown[]): number =>
  h.queryAll<{ n: number }>(sql, ...parameters)[0]?.n ?? Number.NaN;

const workspaceCount = (h: AuthHarness): number => count(h, 'SELECT COUNT(*) AS n FROM workspaces');

const rowsOf = (h: AuthHarness, userId: string) =>
  h.queryAll<{ id: string; name: string; kind: string; owner_user_id: string }>(
    'SELECT id, name, kind, owner_user_id FROM workspaces WHERE owner_user_id = ?',
    userId,
  );

const cookieOf = async (h: AuthHarness, email = TEST_EMAIL): Promise<string> =>
  sessionCookiePair(await h.get(h.verifyLink(email).path)) ?? '';

const list = async (h: AuthHarness, cookie: string) => {
  const response = await h.get(WORKSPACES_PATH, cookie);
  return { response, body: workspaceListResponse.parse(await response.clone().json()) };
};

const create = (h: AuthHarness, cookie: string, body: unknown, origin?: string | null) =>
  h.post(WORKSPACES_PATH, body, withCookie(cookie, origin === undefined ? {} : { origin }));

/** The shape of a JSON value: its keys and the types of its leaves, ignoring values. */
function shapeOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shapeOf);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shapeOf(item)]));
  }
  return typeof value;
}

async function ada(options: AuthHarnessOptions = {}) {
  const h = track(createAuthHarness(options));
  const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
  return { h, cookie, userId: userIdOf(h, TEST_EMAIL) };
}

describe('personal workspace at sign-up (AC-7)', () => {
  it('AC-7 a successful sign-up leaves one personal workspace and one owner membership before any workspace route', async () => {
    // Given
    const h = track(createAuthHarness());

    // When
    const response = await h.signUp();

    // Then
    expect(response.status).toBe(200);
    const userId = userIdOf(h, TEST_EMAIL);
    const rows = rowsOf(h, userId);
    expect(rows).toEqual([
      { id: expect.any(String), name: 'Personal', kind: 'personal', owner_user_id: userId },
    ]);
    expect(
      h.queryAll<{ user_id: string; role: string }>(
        'SELECT user_id, role FROM memberships WHERE workspace_id = ?',
        rows[0]?.id,
      ),
    ).toEqual([{ user_id: userId, role: 'owner' }]);
  });

  it('AC-7 after verifying, GET /api/workspaces lists exactly the personal workspace as owner', async () => {
    // Given
    const h = track(createAuthHarness());
    await h.signUp();
    const cookie = await cookieOf(h);

    // When
    const { response, body } = await list(h, cookie);

    // Then
    expect(response.status).toBe(200);
    expect(body.workspaces).toHaveLength(1);
    expect(body.workspaces[0]).toMatchObject({ kind: 'personal', role: 'owner', name: 'Personal' });
  });

  it('AC-7 signing up again with a registered address creates no workspace and no membership', async () => {
    // Given
    const h = track(createAuthHarness());
    await h.signUp();
    const before = [workspaceCount(h), count(h, 'SELECT COUNT(*) AS n FROM memberships')];

    // When
    await h.signUp();

    // Then
    expect([workspaceCount(h), count(h, 'SELECT COUNT(*) AS n FROM memberships')]).toEqual(before);
    expect(before).toEqual([1, 1]);
  });
});

describe('sign-up hook failure is healed (AC-8)', () => {
  const failing: AuthHarnessOptions = {
    onUserCreated: () => {
      throw new Error('boom');
    },
  };

  it('AC-8 a failing hook answers like a normal sign-up and logs one warn line with the user id and no email', async () => {
    // Given
    const normal = track(createAuthHarness());
    const normalResponse = await normal.signUp();
    const h = track(createAuthHarness(failing));

    // When
    const response = await h.signUp();

    // Then
    expect(response.status).toBe(normalResponse.status);
    expect(shapeOf(await response.json())).toEqual(shapeOf(await normalResponse.json()));
    const userId = userIdOf(h, TEST_EMAIL);
    expect(userId).not.toBe('');
    const warnings = logEntries(h, 'personal_workspace_failed');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: 'warn', userId });
    expect(JSON.stringify(warnings[0]).toLowerCase()).not.toContain('example.com');
    expect(workspaceCount(h)).toBe(0);
  });

  it('AC-8 the personal workspace is created on the first list call and the second call returns the same id', async () => {
    // Given
    const h = track(createAuthHarness(failing));
    await h.signUp();
    const cookie = await cookieOf(h);

    // When
    const first = await list(h, cookie);
    const second = await list(h, cookie);

    // Then
    expect(first.response.status).toBe(200);
    expect(first.body.workspaces).toHaveLength(1);
    expect(first.body.workspaces[0]).toMatchObject({ kind: 'personal', role: 'owner' });
    expect(second.body.workspaces[0]?.id).toBe(first.body.workspaces[0]?.id);
    expect(workspaceCount(h)).toBe(1);
  });
});

describe('ensurePersonalWorkspace is idempotent (AC-9)', () => {
  it('AC-9 running it again returns the existing workspace and creates nothing', async () => {
    // Given
    const { h, userId } = await ada();
    const existing = rowsOf(h, userId)[0];

    // When
    const again = h.workspaceService.ensurePersonalWorkspace(userId);

    // Then
    expect(again.id).toBe(existing?.id);
    expect(workspaceCount(h)).toBe(1);
  });

  it('AC-9 five concurrent GET /api/workspaces after the personal workspace was deleted create it once', async () => {
    // Given
    const { h, cookie, userId } = await ada();
    h.sqlite
      .prepare("DELETE FROM workspaces WHERE owner_user_id = ? AND kind = 'personal'")
      .run(userId);
    expect(workspaceCount(h)).toBe(0);

    // When
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => h.get(WORKSPACES_PATH, cookie)),
    );

    // Then
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    const bodies = await Promise.all(
      responses.map(async (response) => workspaceListResponse.parse(await response.clone().json())),
    );
    const personal = rowsOf(h, userId);
    expect(personal).toHaveLength(1);
    expect(bodies.map((body) => body.workspaces.map((item) => item.id))).toEqual(
      Array.from({ length: 5 }, () => [personal[0]?.id]),
    );
    expect(count(h, 'SELECT COUNT(*) AS n FROM memberships')).toBe(1);
  });
});

describe('GET /api/workspaces with a real session (AC-11)', () => {
  it('AC-11 lists the personal workspace first, then by name ignoring case, with the caller role and no-store', async () => {
    // Given
    const { h, cookie, userId } = await ada();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
    const graceId = userIdOf(h, OTHER_EMAIL);
    await create(h, cookie, { name: 'beta' });
    const alpha = h.workspaceService.create(graceId, 'Alpha');
    h.workspaceService.create(graceId, 'Hidden');
    h.sqlite
      .prepare(
        "INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, 'viewer', ?, ?)",
      )
      .run(alpha.id, userId, NOW, NOW);

    // When
    const { response, body } = await list(h, cookie);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(body.workspaces.map((item) => [item.name, item.kind, item.role])).toEqual([
      ['Personal', 'personal', 'owner'],
      ['Alpha', 'organization', 'viewer'],
      ['beta', 'organization', 'owner'],
    ]);
    expect(body.workspaces[1]).toMatchObject({
      memberCount: 2,
      owner: { id: graceId, displayName: 'Grace' },
    });
  });

  it('AC-11 a workspace is not listed once the caller membership is removed', async () => {
    // Given
    const { h, cookie, userId } = await ada();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
    const alpha = h.workspaceService.create(userIdOf(h, OTHER_EMAIL), 'Alpha');
    h.sqlite
      .prepare(
        "INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, 'viewer', ?, ?)",
      )
      .run(alpha.id, userId, NOW, NOW);
    expect((await list(h, cookie)).body.workspaces).toHaveLength(2);

    // When
    h.sqlite
      .prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?')
      .run(alpha.id, userId);

    // Then
    expect((await list(h, cookie)).body.workspaces.map((item) => item.name)).toEqual(['Personal']);
  });
});

describe('POST /api/workspaces with a real session (AC-12)', () => {
  it('AC-12 creates a trimmed organization workspace with one owner membership and lists it', async () => {
    // Given
    const { h, cookie, userId } = await ada();

    // When
    const response = await create(h, cookie, { name: '  Training team  ' });

    // Then
    expect(response.status).toBe(201);
    const { workspace } = workspaceResponse.parse(await response.json());
    expect(workspace).toMatchObject({
      name: 'Training team',
      kind: 'organization',
      role: 'owner',
      memberCount: 1,
      owner: { id: userId },
    });
    expect(
      h.queryAll<{ owner_user_id: string }>(
        'SELECT owner_user_id FROM workspaces WHERE id = ?',
        workspace.id,
      ),
    ).toEqual([{ owner_user_id: userId }]);
    expect(
      h.queryAll<{ user_id: string; role: string }>(
        'SELECT user_id, role FROM memberships WHERE workspace_id = ?',
        workspace.id,
      ),
    ).toEqual([{ user_id: userId, role: 'owner' }]);
    expect((await list(h, cookie)).body.workspaces.map((item) => item.id)).toContain(workspace.id);
  });

  it.each([
    ['an empty name', { name: '' }],
    ['a whitespace name', { name: '   ' }],
    ['an 81 code point name', { name: 'x'.repeat(81) }],
    ['a control character', { name: 'Te\u0007am' }],
    ['a missing name', {}],
    ['an unknown key', { name: 'Team', extra: 1 }],
    ['a body that is not JSON', 'not json'],
  ])('AC-12 %s answers 400 validation_failed and creates nothing', async (_label, body) => {
    // Given
    const { h, cookie } = await ada();
    const before = workspaceCount(h);

    // When
    const response = await create(h, cookie, body);

    // Then
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'validation_failed',
    );
    expect(workspaceCount(h)).toBe(before);
  });

  it.each([
    ['a missing Origin', null],
    ['a foreign Origin', 'https://evil.example'],
  ])('AC-12 %s answers 403 origin_rejected and creates nothing', async (_label, origin) => {
    // Given
    const { h, cookie } = await ada();
    const before = workspaceCount(h);

    // When
    const response = await create(h, cookie, { name: 'Team' }, origin);

    // Then
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'origin_rejected',
    );
    expect(workspaceCount(h)).toBe(before);
  });
});

describe('create rate limit with a real session (AC-13)', () => {
  it('AC-13 the 11th create within the window answers 429 with Retry-After 3000 and creates nothing', async () => {
    // Given
    let time = TEST_START;
    const { h, cookie } = await ada({ limits: 'on', now: () => time });
    for (let i = 0; i < 10; i += 1) {
      time = TEST_START + i * MINUTE_MS;
      expect((await create(h, cookie, { name: `W${i}` })).status).toBe(201);
    }
    time = TEST_START + 10 * MINUTE_MS;
    const before = workspaceCount(h);

    // When
    const response = await create(h, cookie, { name: 'Eleventh' });

    // Then
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('3000');
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'rate_limited',
    );
    expect(workspaceCount(h)).toBe(before);
  });

  it('AC-13 when the first create leaves the window one create succeeds and the next is limited again', async () => {
    // Given
    let time = TEST_START;
    const { h, cookie } = await ada({ limits: 'on', now: () => time });
    for (let i = 0; i < 10; i += 1) {
      time = TEST_START + i * MINUTE_MS;
      await create(h, cookie, { name: `W${i}` });
    }

    // When
    time = TEST_START + 60 * MINUTE_MS;
    const allowed = await create(h, cookie, { name: 'After window' });
    const limited = await create(h, cookie, { name: 'Again' });

    // Then
    expect(allowed.status).toBe(201);
    expect(limited.status).toBe(429);
  });

  it('AC-13 another host is not affected by the first host count', async () => {
    // Given
    const time = TEST_START;
    const { h, cookie } = await ada({ limits: 'on', now: () => time });
    for (let i = 0; i < 10; i += 1) await create(h, cookie, { name: `W${i}` });
    expect((await create(h, cookie, { name: 'Over' })).status).toBe(429);
    const otherCookie =
      sessionCookiePair(await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace')) ?? '';

    // When
    const response = await create(h, otherCookie, { name: 'Mine' });

    // Then
    expect(response.status).toBe(201);
  });
});

describe('authentication on the workspace routes (AC-14)', () => {
  const NAME = 'Should not exist';

  const presentations: [string, (h: AuthHarness, cookie: string) => string][] = [
    ['no session cookie', () => ''],
    [
      'an invalid session cookie',
      (_h, cookie) => `${cookie.slice(0, cookie.indexOf('='))}=garbage`,
    ],
    ['a tampered session cookie', (_h, cookie) => tamperLastSegment(cookie)],
    [
      'an expired session',
      (h, cookie) => {
        h.sqlite
          .prepare('UPDATE auth_sessions SET expires_at = ?, updated_at = ?')
          .run(Date.now() - 1000, Date.now());
        return cookie;
      },
    ],
  ];

  it.each(presentations)(
    'AC-14 %s answers 401 unauthenticated on GET and POST and creates nothing',
    async (_label, present) => {
      // Given
      const { h, cookie } = await ada();
      const presented = present(h, cookie);
      const before = workspaceCount(h);

      // When
      const get = await h.get(WORKSPACES_PATH, presented || undefined);
      const post = await h.post(
        WORKSPACES_PATH,
        { name: NAME },
        presented ? withCookie(presented) : {},
      );

      // Then
      expect(get.status).toBe(401);
      expect(await get.json()).toEqual(UNAUTHENTICATED_BODY);
      expect(post.status).toBe(401);
      expect(await post.json()).toEqual(UNAUTHENTICATED_BODY);
      expect(workspaceCount(h)).toBe(before);
      expect(count(h, 'SELECT COUNT(*) AS n FROM workspaces WHERE name = ?', NAME)).toBe(0);
    },
  );

  it('AC-14 a response to an unauthenticated request sets no session cookie', async () => {
    // Given
    const h = track(createAuthHarness());

    // When
    const response = await h.get(WORKSPACES_PATH);

    // Then
    expect(response.headers.getSetCookie().map((entry) => parseSetCookie(entry).name)).toEqual([]);
  });
});

describe('logging of the workspace flows (AC-15)', () => {
  it('AC-15 log lines of sign-up, create, list, limit and hook failure hold no email and no workspace name', async () => {
    // Given
    const NAME = 'Quarterly Confidential Plan';
    const failing = track(
      createAuthHarness({
        limits: 'on',
        now: () => TEST_START,
        onUserCreated: () => {
          throw new Error('boom');
        },
      }),
    );
    const cookie = sessionCookiePair(await failing.createVerifiedUser()) ?? '';

    // When
    for (let i = 0; i < 11; i += 1) await create(failing, cookie, { name: `${NAME} ${i}` });
    await list(failing, cookie);

    // Then
    const text = failing.lines.join('\n').toLowerCase();
    expect(text).toContain('workspace_created');
    expect(text).toContain('workspace_create_limited');
    expect(text).toContain('personal_workspace_failed');
    expect(text).not.toContain(TEST_EMAIL);
    expect(text).not.toContain('example.com');
    expect(text).not.toContain('quarterly');
    expect(text).not.toContain('confidential');
  });
});
