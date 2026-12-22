import { deletionCheckResponse, workspaceListResponse, workspaceResponse } from '@synapse/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createOutboxStore } from '../mail/outbox-transport.js';
import { TEST_ORIGIN, createTestDatabase, createTestMail } from '../test-support.js';
import { CreateWorkspaceLimiter } from './limits.js';

const USER_ID = '00000000-0000-4000-8000-0000000000a1';
const AT = 1_700_000_000_000;
const MINUTE = 60_000;

let app: App;
let lines: string[];
let signedIn: boolean;
let time: number;
let sqlite: ReturnType<typeof createTestDatabase>['sqlite'];

beforeEach(() => {
  signedIn = true;
  time = AT;
  lines = [];
  const logger = createLogger({ level: 'debug', write: (line) => lines.push(line) });
  const config = loadConfig({
    NODE_ENV: 'test',
    PUBLIC_ORIGIN: TEST_ORIGIN,
    STATIC_DIR: 'static-test',
  });
  const database = createTestDatabase();
  sqlite = database.sqlite;
  sqlite
    .prepare(
      'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(USER_ID, 'ada@example.com', 'Ada', AT, AT);
  const outbox = createOutboxStore();
  const auth: AuthGateway = {
    handler: () => Promise.resolve(new Response(null, { status: 404 })),
    getSession: () =>
      Promise.resolve(
        signedIn
          ? {
              user: {
                id: USER_ID,
                email: 'ada@example.com',
                displayName: 'Ada',
                emailVerified: true,
              },
              session: { id: 's1', userId: USER_ID, expiresAt: new Date(AT + 1_000_000) },
              headers: new Headers(),
            }
          : null,
      ),
  };
  app = createApp({
    config,
    logger,
    db: database.db,
    mail: createTestMail(config, logger, outbox),
    outbox,
    auth,
    createWorkspaceLimiter: new CreateWorkspaceLimiter({ now: () => time }),
  });
});

const post = (body: string, origin: string | null = TEST_ORIGIN) =>
  app.request('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body,
  });

const workspaceCount = (): number =>
  (sqlite.prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n;

describe('GET /api/workspaces', () => {
  it('returns 401 unauthenticated without a session', async () => {
    signedIn = false;

    const response = await app.request('/api/workspaces');
    const json = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(401);
    expect(json.error.code).toBe('unauthenticated');
    expect(workspaceCount()).toBe(0);
  });

  it('lists the personal workspace with no-store caching', async () => {
    const response = await app.request('/api/workspaces');
    const body = workspaceListResponse.parse(await response.json());

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(body.workspaces).toHaveLength(1);
    expect(body.workspaces[0]).toMatchObject({ kind: 'personal', role: 'owner' });
  });
});

describe('GET /api/me/deletion-check', () => {
  const OTHER_ID = '00000000-0000-4000-8000-0000000000b2';
  const WORKSPACE_ID = '00000000-0000-4000-8000-0000000000c3';

  it('returns 401 unauthenticated without a session', async () => {
    signedIn = false;

    const response = await app.request('/api/me/deletion-check');
    const json = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(401);
    expect(json.error.code).toBe('unauthenticated');
  });

  it('answers 200 no-store with empty lists and creates no personal workspace', async () => {
    const response = await app.request('/api/me/deletion-check');
    const body = deletionCheckResponse.parse(await response.json());

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(body).toEqual({ blocking: [], deletedWithAccount: [] });
    expect(workspaceCount()).toBe(0);
  });

  it('lists an owned shared workspace as blocking', async () => {
    sqlite
      .prepare(
        'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(OTHER_ID, 'grace@example.com', 'Grace', AT, AT);
    sqlite
      .prepare(
        "INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES (?, 'Team', 'organization', ?, ?, ?)",
      )
      .run(WORKSPACE_ID, USER_ID, AT, AT);
    const member = sqlite.prepare('INSERT INTO memberships VALUES (?, ?, ?, ?, ?)');
    member.run(WORKSPACE_ID, USER_ID, 'owner', AT, AT);
    member.run(WORKSPACE_ID, OTHER_ID, 'viewer', AT, AT);

    const response = await app.request('/api/me/deletion-check');
    const body = deletionCheckResponse.parse(await response.json());

    expect(body).toEqual({
      blocking: [{ id: WORKSPACE_ID, name: 'Team', memberCount: 2 }],
      deletedWithAccount: [],
    });
  });
});

describe('POST /api/workspaces', () => {
  it('creates a trimmed organization workspace and answers 201', async () => {
    const response = await post(JSON.stringify({ name: '  Training team  ' }));
    const body = workspaceResponse.parse(await response.json());

    expect(response.status).toBe(201);
    expect(body.workspace).toMatchObject({
      name: 'Training team',
      kind: 'organization',
      role: 'owner',
      memberCount: 1,
      owner: { id: USER_ID },
    });
  });

  it('returns 401 without a session and creates nothing', async () => {
    signedIn = false;

    const response = await post(JSON.stringify({ name: 'X' }));
    const json = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(401);
    expect(json.error.code).toBe('unauthenticated');
    expect(workspaceCount()).toBe(0);
  });

  it('answers 400 for an unknown key without echoing its name', async () => {
    const response = await post(JSON.stringify({ name: 'X', secretKey: 1 }));
    const text = await response.text();
    const json = JSON.parse(text) as { error: { details: { path: string; message: string }[] } };

    expect(response.status).toBe(400);
    expect(json.error.details).toContainEqual({ path: '', message: 'Unrecognized field.' });
    expect(text).not.toContain('secretKey');
  });

  it.each([
    ['an empty name', JSON.stringify({ name: '' })],
    ['a whitespace name', JSON.stringify({ name: '   ' })],
    ['an 81 code point name', JSON.stringify({ name: 'x'.repeat(81) })],
    ['a control character', JSON.stringify({ name: 'Te\u0007am' })],
    ['a missing name', '{}'],
    ['an unknown key', JSON.stringify({ name: 'X', extra: 1 })],
    ['a body that is not JSON', 'not json'],
  ])('answers 400 validation_failed for %s and creates nothing', async (_name, body) => {
    const response = await post(body);
    const json = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(400);
    expect(json.error.code).toBe('validation_failed');
    expect(workspaceCount()).toBe(0);
  });

  it('reports a name error on the path name', async () => {
    const response = await post(JSON.stringify({ name: '' }));
    const json = (await response.json()) as { error: { details: { path: string }[] } };

    expect(json.error.details[0]?.path).toBe('name');
  });

  it.each([
    ['no Origin', null],
    ['a foreign Origin', 'https://evil.example'],
  ])('answers 403 origin_rejected for %s', async (_name, origin) => {
    const response = await post(JSON.stringify({ name: 'X' }), origin);
    const json = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(403);
    expect(json.error.code).toBe('origin_rejected');
    expect(workspaceCount()).toBe(0);
  });

  it('answers 429 with Retry-After on the 11th create and creates nothing', async () => {
    for (let i = 0; i < 10; i += 1) {
      time = AT + i * MINUTE;
      expect((await post(JSON.stringify({ name: `W${i}` }))).status).toBe(201);
    }
    time = AT + 10 * MINUTE;

    const response = await post(JSON.stringify({ name: 'Eleventh' }));
    const json = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('3000');
    expect(json.error.code).toBe('rate_limited');
    expect(workspaceCount()).toBe(10);
    const limited = lines.filter((line) => line.includes('workspace_create_limited'));
    expect(limited).toHaveLength(1);
    expect(limited[0]).toContain(USER_ID);
    expect(limited[0]).not.toContain('Eleventh');
  });

  it('does not count a 400 answer toward the limit', async () => {
    for (let i = 0; i < 12; i += 1) await post(JSON.stringify({ name: '' }));

    expect((await post(JSON.stringify({ name: 'Fine' }))).status).toBe(201);
  });

  it('logs ids only, never the workspace name or the email', async () => {
    await post(JSON.stringify({ name: 'Secret project' }));

    const text = lines.join('\n');
    expect(text).toContain('workspace_created');
    expect(text).not.toContain('Secret project');
    expect(text).not.toContain('ada@example.com');
  });
});
