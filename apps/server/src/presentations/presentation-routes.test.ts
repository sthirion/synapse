import {
  presentationDetailResponse,
  presentationListResponse,
  presentationSummaryResponse,
  slideMutationResponse,
  versionResponse,
} from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import {
  TEST_ORIGIN,
  createAuthHarness,
  sessionCookiePair,
  withCookie,
  type AuthHarness,
} from '../test-support.js';

interface Signed {
  h: AuthHarness;
  cookie: string;
  base: string;
  userId: string;
}

async function signedInOwner(): Promise<Signed> {
  const h = createAuthHarness();
  const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
  const me = (await (await h.get('/api/me', cookie)).json()) as { user: { id: string } };
  const workspace = h.workspaceService.create(me.user.id, 'Training team');
  return { h, cookie, base: `/api/workspaces/${workspace.id}/presentations`, userId: me.user.id };
}

function request(
  s: Signed,
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string>; origin?: boolean } = {},
): Promise<Response> {
  const headers: Record<string, string> = { Cookie: s.cookie, ...options.headers };
  if (options.origin !== false && method !== 'GET') headers['Origin'] = TEST_ORIGIN;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  return s.h.send(path, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

describe('presentation routes', () => {
  it('creates, reads, renames, archives, restores and deletes through the sub-router', async () => {
    const s = await signedInOwner();

    const created = await request(s, 'POST', s.base, { body: { title: '  Quiz  ' } });
    const createdBody = presentationDetailResponse.parse(await created.json());
    const id = createdBody.presentation.id;
    const read = await request(s, 'GET', `${s.base}/${id}`);
    const renamed = await request(s, 'PATCH', `${s.base}/${id}`, {
      body: { title: 'New' },
      headers: { 'If-Match': '"1"' },
    });
    const archived = await request(s, 'POST', `${s.base}/${id}/archive`);
    const restored = await request(s, 'POST', `${s.base}/${id}/restore`);
    await request(s, 'POST', `${s.base}/${id}/archive`);
    const deleted = await request(s, 'DELETE', `${s.base}/${id}`);

    expect(created.status).toBe(201);
    expect(created.headers.get('etag')).toBe('"1"');
    expect(createdBody.presentation.title).toBe('Quiz');
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect(read.headers.get('etag')).toBe('"1"');
    expect(renamed.status).toBe(200);
    expect(renamed.headers.get('etag')).toBe('"2"');
    expect(presentationSummaryResponse.parse(await renamed.json()).presentation.version).toBe(2);
    expect(presentationSummaryResponse.parse(await archived.json()).presentation.version).toBe(3);
    expect(
      presentationSummaryResponse.parse(await restored.json()).presentation.archivedAt,
    ).toBeNull();
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
  });

  it('lists with no-store and parses with the list schema', async () => {
    const s = await signedInOwner();
    await request(s, 'POST', s.base, { body: {} });

    const response = await request(s, 'GET', `${s.base}?sort=title&q=untitled`);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(presentationListResponse.parse(await response.json()).presentations).toHaveLength(1);
  });

  it('refuses an invalid list query without echoing the input', async () => {
    const s = await signedInOwner();

    const response = await request(s, 'GET', `${s.base}?secret-key=1&sort=size`);
    const text = await response.text();

    expect(response.status).toBe(400);
    expect(text).not.toContain('secret-key');
    expect(text).not.toContain('size');
  });

  it('checks the body before If-Match, and If-Match before the presentation id', async () => {
    const s = await signedInOwner();
    const path = `${s.base}/unknown`;
    const status = async (body: unknown, headers: Record<string, string> = {}) =>
      (await request(s, 'PATCH', path, { body, headers })).status;

    expect(await status({ title: '' })).toBe(400);
    expect(await status({ title: 'X' })).toBe(428);
    expect(await status({ title: 'X' }, { 'If-Match': '*' })).toBe(400);
    expect(await status({ title: 'X' }, { 'If-Match': '1' })).toBe(404);
  });

  it('answers a stale rename with version_conflict and its meta detail', async () => {
    const s = await signedInOwner();
    const created = presentationDetailResponse.parse(
      await (await request(s, 'POST', s.base, { body: { title: 'Quiz' } })).json(),
    );

    const response = await request(s, 'PATCH', `${s.base}/${created.presentation.id}`, {
      body: { title: 'New' },
      headers: { 'If-Match': '7' },
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string; details: unknown[] } };
    expect(body.error.code).toBe('version_conflict');
    expect(body.error.details).toHaveLength(1);
  });

  it('answers not_archived for an active presentation and ignores a body on delete', async () => {
    const s = await signedInOwner();
    const created = presentationDetailResponse.parse(
      await (await request(s, 'POST', s.base, { body: { title: 'Quiz' } })).json(),
    );

    const response = await s.h.send(`${s.base}/${created.presentation.id}`, {
      method: 'DELETE',
      headers: { Cookie: s.cookie, Origin: TEST_ORIGIN, 'Content-Type': 'application/json' },
      body: '{',
    });

    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'not_archived',
    );
  });

  it('answers a request from another origin with origin_rejected before anything else', async () => {
    const s = await signedInOwner();

    const response = await s.h.post(
      s.base,
      { title: 'X' },
      withCookie(s.cookie, { origin: 'https://evil.example' }),
    );

    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'origin_rejected',
    );
  });

  it('answers 401 without a session and 404 for an unknown workspace', async () => {
    const s = await signedInOwner();

    const anonymous = await s.h.get(s.base);
    const unknown = await request(s, 'GET', '/api/workspaces/abc/presentations');

    expect(anonymous.status).toBe(401);
    expect(unknown.status).toBe(404);
  });

  it('lets a viewer read but refuses every change with 403 before the body is checked', async () => {
    const s = await signedInOwner();
    const created = presentationDetailResponse.parse(
      await (await request(s, 'POST', s.base, { body: { title: 'Quiz' } })).json(),
    );
    const viewerCookie =
      sessionCookiePair(await s.h.createVerifiedUser('grace@example.com', undefined, 'Grace')) ??
      '';
    const viewerId = (
      (await (await s.h.get('/api/me', viewerCookie)).json()) as { user: { id: string } }
    ).user.id;
    const workspaceId = s.base.split('/')[3] ?? '';
    s.h.sqlite
      .prepare(
        "INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, 'viewer', 1, 1)",
      )
      .run(workspaceId, viewerId);
    const asViewer = (method: string, path: string, body?: unknown) =>
      request({ ...s, cookie: viewerCookie }, method, path, body === undefined ? {} : { body });
    const id = created.presentation.id;

    expect((await asViewer('GET', s.base)).status).toBe(200);
    expect((await asViewer('GET', `${s.base}/${id}`)).status).toBe(200);
    expect((await asViewer('POST', s.base, { bad: 1 })).status).toBe(403);
    expect((await asViewer('PATCH', `${s.base}/unknown`, { bad: 1 })).status).toBe(403);
    expect((await asViewer('POST', `${s.base}/${id}/archive`)).status).toBe(403);
    expect((await asViewer('POST', `${s.base}/${id}/restore`)).status).toBe(403);
    expect((await asViewer('DELETE', `${s.base}/${id}`)).status).toBe(403);
  });

  it('logs only ids for each success, never the title or the query', async () => {
    const s = await signedInOwner();
    const created = presentationDetailResponse.parse(
      await (await request(s, 'POST', s.base, { body: { title: 'Secret title' } })).json(),
    );
    const id = created.presentation.id;
    await request(s, 'GET', `${s.base}?q=secretquery`);
    await request(s, 'PATCH', `${s.base}/${id}`, {
      body: { title: 'Renamed secret' },
      headers: { 'If-Match': '1' },
    });
    await request(s, 'POST', `${s.base}/${id}/archive`);
    await request(s, 'POST', `${s.base}/${id}/restore`);
    await request(s, 'POST', `${s.base}/${id}/archive`);
    await request(s, 'DELETE', `${s.base}/${id}`);

    const entries = s.h.lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => String(entry['msg']).startsWith('presentation_'));

    expect(entries.map((entry) => entry['msg'])).toEqual([
      'presentation_created',
      'presentation_renamed',
      'presentation_archived',
      'presentation_restored',
      'presentation_archived',
      'presentation_deleted',
    ]);
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual([
        'level',
        'msg',
        'presentationId',
        'requestId',
        'time',
        'userId',
        'workspaceId',
      ]);
    }
    const everything = s.h.lines.join('\n');
    expect(everything).not.toContain('secretquery');
    expect(everything).not.toContain('Secret title');
    expect(everything).not.toContain('Renamed secret');
  });
});

describe('slide routes', () => {
  async function newPresentation(s: Signed): Promise<{ path: string; slideId: string }> {
    const created = presentationDetailResponse.parse(
      await (await request(s, 'POST', s.base, { body: { title: 'Deck' } })).json(),
    );
    return {
      path: `${s.base}/${created.presentation.id}`,
      slideId: created.presentation.slides[0]?.id ?? '',
    };
  }

  const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });
  const codeOf = async (response: Response) =>
    ((await response.json()) as { error: { code: string } }).error.code;

  it('adds, updates, duplicates, reorders and deletes with ETag, schema and ids-only logs', async () => {
    const s = await signedInOwner();
    const { path, slideId } = await newPresentation(s);

    const added = await request(s, 'POST', `${path}/slides`, {
      body: { type: 'content' },
      headers: ifMatch(1),
    });
    const addedBody = slideMutationResponse.parse(await added.json());
    const updated = await request(s, 'PATCH', `${path}/slides/${slideId}`, {
      body: { config: { title: 'Secret title', body: '' }, notes: 'secret notes' },
      headers: ifMatch(2),
    });
    const duplicated = await request(s, 'POST', `${path}/slides/${slideId}/duplicate`, {
      headers: ifMatch(3),
    });
    const copy = slideMutationResponse.parse(await duplicated.json());
    const reordered = await request(s, 'PUT', `${path}/slide-order`, {
      body: { slideIds: [addedBody.slide.id, copy.slide.id, slideId] },
      headers: ifMatch(4),
    });
    const deleted = await request(s, 'DELETE', `${path}/slides/${slideId}`, {
      headers: ifMatch(5),
    });

    expect([added.status, updated.status, duplicated.status, reordered.status]).toEqual([
      201, 200, 201, 200,
    ]);
    expect(slideMutationResponse.parse(await updated.json()).slide.ready).toBe(true);
    expect(versionResponse.parse(await reordered.json())).toEqual({ version: 5 });
    expect(deleted.status).toBe(200);
    expect(versionResponse.parse(await deleted.json())).toEqual({ version: 6 });
    expect(added.headers.get('etag')).toBe('"2"');
    expect(deleted.headers.get('etag')).toBe('"6"');
    const entries = s.h.lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => String(entry['msg']).startsWith('slide'));
    expect(entries.map((entry) => entry['msg'])).toEqual([
      'slide_added',
      'slide_updated',
      'slide_duplicated',
      'slides_reordered',
      'slide_deleted',
    ]);
    expect(Object.keys(entries[0] ?? {}).sort()).toEqual([
      'level',
      'msg',
      'presentationId',
      'requestId',
      'slideId',
      'time',
      'userId',
      'workspaceId',
    ]);
    expect(Object.keys(entries[3] ?? {})).not.toContain('slideId');
    expect(s.h.lines.join('\n')).not.toContain('Secret title');
    expect(s.h.lines.join('\n')).not.toContain('secret notes');
  });

  it('checks the add type before If-Match and the body schema before the type', async () => {
    const s = await signedInOwner();
    const { path } = await newPresentation(s);
    const add = async (body: unknown, headers: Record<string, string> = {}) =>
      request(s, 'POST', `${path}/slides`, { body, headers });

    const invalid = await add({ type: 'content', extra: 1 });
    const unknown = await add({ type: 'quiz-choice' });
    const noVersion = await add({ type: 'content' });

    expect(await codeOf(invalid)).toBe('validation_failed');
    expect(await codeOf(unknown)).toBe('unknown_slide_type');
    expect(JSON.stringify(await (await add({ type: 'quiz-choice' })).json())).not.toContain(
      'quiz-choice',
    );
    expect(noVersion.status).toBe(428);
  });

  it('answers 404 slide_not_found for a malformed slide id and ignores a bad body on delete and duplicate', async () => {
    const s = await signedInOwner();
    const { path, slideId } = await newPresentation(s);
    const withBody = (method: string, target: string, version: number) =>
      s.h.send(target, {
        method,
        headers: {
          Cookie: s.cookie,
          Origin: TEST_ORIGIN,
          'Content-Type': 'text/plain',
          'If-Match': String(version),
        },
        body: '{',
      });

    const missing = await withBody('DELETE', `${path}/slides/abc`, 1);
    const duplicated = await withBody('POST', `${path}/slides/${slideId}/duplicate`, 1);

    expect(await codeOf(missing)).toBe('slide_not_found');
    expect(duplicated.status).toBe(201);
  });

  it('refuses a viewer with 403 before body and If-Match are checked', async () => {
    const s = await signedInOwner();
    const { path } = await newPresentation(s);
    const viewerCookie =
      sessionCookiePair(await s.h.createVerifiedUser('grace@example.com', undefined, 'Grace')) ??
      '';
    const viewerId = (
      (await (await s.h.get('/api/me', viewerCookie)).json()) as { user: { id: string } }
    ).user.id;
    s.h.sqlite
      .prepare(
        "INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, 'viewer', 1, 1)",
      )
      .run(s.base.split('/')[3] ?? '', viewerId);
    const asViewer = (method: string, target: string, body?: unknown) =>
      request({ ...s, cookie: viewerCookie }, method, target, body === undefined ? {} : { body });

    const statuses = [
      (await asViewer('POST', `${path}/slides`, { bad: 1 })).status,
      (await asViewer('PATCH', `${path}/slides/x`, { bad: 1 })).status,
      (await asViewer('DELETE', `${path}/slides/x`)).status,
      (await asViewer('POST', `${path}/slides/x/duplicate`)).status,
      (await asViewer('PUT', `${path}/slide-order`, { bad: 1 })).status,
    ];

    expect(statuses).toEqual([403, 403, 403, 403, 403]);
  });
});
