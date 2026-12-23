import { versionConflictMeta } from '@synapse/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  FOREIGN_ORIGIN,
  UNKNOWN_ID,
  callLibrary,
  createLibraryWorld,
  errorOf,
  ifMatch,
  librarySnapshot,
  newLibrary,
  personalLibrary,
  presentationRow,
  seedPresentation,
  slideRows,
  type CallOptions,
  type Library,
  type Who,
  type World,
} from './presentation-http-test-support.js';
import { mutationOf, slideCall, slideIdsOf, versionOf } from './presentation-slide-test-support.js';

const SEED_AT = 1_700_000_000_000;
const ARCHIVED_AT = 1_700_100_000_000;

interface Target {
  presentationId: string;
  slideIds: string[];
}

interface SlideRoute {
  name: string;
  method: string;
  /** The status of a successful call. */
  success: number;
  path: (target: Target, slideId?: string) => string;
  body?: (target: Target) => unknown;
  /** A body that fails the schema, for routes that read one. */
  invalidBody?: unknown;
}

const ROUTES: SlideRoute[] = [
  {
    name: 'POST /slides',
    method: 'POST',
    success: 201,
    path: (t) => `/${t.presentationId}/slides`,
    body: () => ({ type: 'content' }),
    invalidBody: { type: 5 },
  },
  {
    name: 'PATCH /slides/:slideId',
    method: 'PATCH',
    success: 200,
    path: (t, slideId) => `/${t.presentationId}/slides/${slideId ?? t.slideIds[0]}`,
    body: () => ({ notes: 'Speaker notes' }),
    invalidBody: {},
  },
  {
    name: 'DELETE /slides/:slideId',
    method: 'DELETE',
    success: 200,
    path: (t, slideId) => `/${t.presentationId}/slides/${slideId ?? t.slideIds[0]}`,
  },
  {
    name: 'POST /slides/:slideId/duplicate',
    method: 'POST',
    success: 201,
    path: (t, slideId) => `/${t.presentationId}/slides/${slideId ?? t.slideIds[0]}/duplicate`,
  },
  {
    name: 'PUT /slide-order',
    method: 'PUT',
    success: 200,
    path: (t) => `/${t.presentationId}/slide-order`,
    body: (t) => ({ slideIds: [...t.slideIds].reverse() }),
    invalidBody: { slideIds: [] },
  },
];

let world: World;

beforeAll(async () => {
  world = await createLibraryWorld();
}, 120_000);

function seed(
  lib: Library,
  options: { version?: number; slides?: number; archived?: boolean } = {},
) {
  const presentationId = seedPresentation(lib, {
    title: 'Slides',
    version: options.version ?? 5,
    slides: options.slides ?? 3,
    updatedAt: SEED_AT,
    ...(options.archived ? { archivedAt: ARCHIVED_AT } : {}),
  });
  return { presentationId, slideIds: slideIdsOf(lib, presentationId) } satisfies Target;
}

const callRoute = (
  lib: Library,
  who: Who | null,
  route: SlideRoute,
  target: Target,
  extra: CallOptions = {},
  slideId?: string,
): Promise<Response> =>
  callLibrary(lib, who, route.method, route.path(target, slideId), {
    ...(route.body ? { body: route.body(target) } : {}),
    headers: ifMatch(5),
    ...extra,
  });

describe('slide routes authorization (AC-1)', () => {
  const cases: { label: string; who: Who; personal: boolean }[] = [
    { label: 'owner', who: 'owner', personal: false },
    { label: 'admin', who: 'admin', personal: false },
    { label: 'editor', who: 'editor', personal: false },
    { label: 'personal workspace owner', who: 'owner', personal: true },
  ];

  it.each(cases)('the $label succeeds on every slide route', async ({ who, personal }) => {
    // Given
    const lib = personal ? personalLibrary(world) : await newLibrary(world);
    const target = seed(lib, { version: 1, slides: 2 });

    // When
    const added = await mutationOf(
      await slideCall(lib, who, 'POST', target.presentationId, '/slides', {
        body: { type: 'content' },
        headers: ifMatch(1),
      }),
      201,
    );
    const updated = await mutationOf(
      await slideCall(lib, who, 'PATCH', target.presentationId, `/slides/${added.slide.id}`, {
        body: { notes: 'n' },
        headers: ifMatch(2),
      }),
      200,
    );
    const duplicated = await mutationOf(
      await slideCall(
        lib,
        who,
        'POST',
        target.presentationId,
        `/slides/${added.slide.id}/duplicate`,
        { headers: ifMatch(3) },
      ),
      201,
    );
    const reordered = await versionOf(
      await slideCall(lib, who, 'PUT', target.presentationId, '/slide-order', {
        body: { slideIds: [...slideIdsOf(lib, target.presentationId)].reverse() },
        headers: ifMatch(4),
      }),
    );
    const deleted = await versionOf(
      await slideCall(lib, who, 'DELETE', target.presentationId, `/slides/${duplicated.slide.id}`, {
        headers: ifMatch(5),
      }),
    );

    // Then
    expect([added.version, updated.version, duplicated.version, reordered, deleted]).toEqual([
      2, 3, 4, 5, 6,
    ]);
    expect(presentationRow(lib, target.presentationId)?.updated_by).toBe(world.people[who].id);
  });

  it.each(ROUTES)('$name by a viewer answers 403 forbidden and changes nothing', async (route) => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await callRoute(lib, 'viewer', route, target);

    // Then
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('forbidden');
    expect(librarySnapshot(lib)).toBe(before);
  });

  it.each(ROUTES)(
    '$name by a viewer answers 403 even with an invalid body, no If-Match and unknown ids',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const before = librarySnapshot(lib);
      const unknown: Target = { presentationId: UNKNOWN_ID, slideIds: [UNKNOWN_ID] };

      // When
      const response = await callLibrary(lib, 'viewer', route.method, route.path(unknown), {
        ...(route.invalidBody === undefined ? {} : { body: route.invalidBody }),
      });

      // Then
      expect(response.status).toBe(403);
      expect(librarySnapshot(lib)).toBe(before);
    },
  );

  it.each(ROUTES)('$name by a non-member answers 404 workspace_not_found', async (route) => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await callRoute(lib, 'outsider', route, target);

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('workspace_not_found');
    expect(librarySnapshot(lib)).toBe(before);
  });

  it.each(ROUTES)(
    '$name answers 404 workspace_not_found for an unknown workspace',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib);
      const missing: Library = { ...lib, base: `/api/workspaces/${UNKNOWN_ID}/presentations` };

      // When
      const response = await callRoute(missing, 'owner', route, target);

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('workspace_not_found');
    },
  );

  it.each(ROUTES)(
    '$name answers 404 workspace_not_found for a malformed workspace',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib);
      const malformed: Library = { ...lib, base: '/api/workspaces/abc/presentations' };

      // When
      const response = await callRoute(malformed, 'owner', route, target);

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('workspace_not_found');
    },
  );

  it.each(ROUTES)('$name without a session answers 401 unauthenticated', async (route) => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await callRoute(lib, null, route, target);

    // Then
    expect(response.status).toBe(401);
    expect((await errorOf(response)).code).toBe('unauthenticated');
    expect(librarySnapshot(lib)).toBe(before);
  });

  it.each(ROUTES)('$name from another origin answers 403 origin_rejected first', async (route) => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);
    const before = librarySnapshot(lib);

    // When
    const withoutSession = await callRoute(lib, null, route, target, { origin: FOREIGN_ORIGIN });
    const asViewer = await callRoute(lib, 'viewer', route, target, { origin: FOREIGN_ORIGIN });
    const asOutsider = await callRoute(lib, 'outsider', route, target, { origin: FOREIGN_ORIGIN });

    // Then
    for (const response of [withoutSession, asViewer, asOutsider]) {
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('origin_rejected');
    }
    expect(librarySnapshot(lib)).toBe(before);
  });
});

describe('slide routes order of checks (AC-2)', () => {
  it('add answers an invalid body with 400 validation_failed before a missing If-Match', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const response = await slideCall(lib, 'editor', 'POST', target.presentationId, '/slides', {
      body: { type: 'content', position: -1 },
    });

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation_failed');
  });

  it('add answers an unregistered type with 400 unknown_slide_type before a missing If-Match', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await slideCall(lib, 'editor', 'POST', target.presentationId, '/slides', {
      body: { type: 'quiz-choice' },
    });

    // Then
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toEqual({
      code: 'unknown_slide_type',
      message: 'Unknown slide type.',
    });
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('add answers an unregistered type with 400 before a stale If-Match and an unknown presentation', async () => {
    // Given
    const lib = await newLibrary(world);

    // When
    const response = await slideCall(lib, 'editor', 'POST', UNKNOWN_ID, '/slides', {
      body: { type: 'quiz-choice' },
      headers: ifMatch(99),
    });

    // Then
    expect((await errorOf(response)).code).toBe('unknown_slide_type');
  });

  it('add answers a schema failure before unknown_slide_type', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const response = await slideCall(lib, 'editor', 'POST', target.presentationId, '/slides', {
      body: { type: 'quiz-choice', position: 1.5 },
    });

    // Then
    expect((await errorOf(response)).code).toBe('validation_failed');
  });

  it.each(ROUTES)('$name without If-Match answers 428 version_required', async (route) => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await callLibrary(lib, 'editor', route.method, route.path(target), {
      ...(route.body ? { body: route.body(target) } : {}),
    });

    // Then
    expect(response.status).toBe(428);
    expect(await errorOf(response)).toEqual({
      code: 'version_required',
      message: 'If-Match header required.',
    });
    expect(librarySnapshot(lib)).toBe(before);
  });

  it.each(ROUTES)('$name answers 428 before presentation_not_found', async (route) => {
    // Given
    const lib = await newLibrary(world);
    const target: Target = { presentationId: UNKNOWN_ID, slideIds: [UNKNOWN_ID] };

    // When
    const response = await callLibrary(lib, 'editor', route.method, route.path(target), {
      ...(route.body ? { body: route.body(target) } : {}),
    });

    // Then
    expect(response.status).toBe(428);
  });

  it.each(ROUTES)(
    '$name with a malformed If-Match answers 400 validation_failed with path If-Match',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib);
      const before = librarySnapshot(lib);

      // When
      const response = await callRoute(lib, 'editor', route, target, {
        headers: { 'If-Match': 'W/"secret-etag"' },
      });

      // Then
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('validation_failed');
      expect(error.details?.map((detail) => detail.path)).toEqual(['If-Match']);
      expect(JSON.stringify(error)).not.toContain('secret-etag');
      expect(librarySnapshot(lib)).toBe(before);
    },
  );

  it.each(ROUTES)(
    '$name answers 404 presentation_not_found for an unknown presentation with a valid If-Match',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target: Target = { presentationId: UNKNOWN_ID, slideIds: [UNKNOWN_ID] };

      // When
      const response = await callRoute(lib, 'editor', route, target);

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('presentation_not_found');
    },
  );

  it.each(ROUTES.filter((route) => route.name !== 'POST /slides'))(
    '$name answers 409 version_conflict before slide_not_found or the own rules',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib);
      const before = librarySnapshot(lib);

      // When
      const response = await callRoute(
        lib,
        'editor',
        route,
        target,
        { headers: ifMatch(4) },
        UNKNOWN_ID,
      );

      // Then
      expect(response.status).toBe(409);
      expect((await errorOf(response)).code).toBe('version_conflict');
      expect(librarySnapshot(lib)).toBe(before);
    },
  );

  it('add answers 409 version_conflict before a position past the end', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const response = await slideCall(lib, 'editor', 'POST', target.presentationId, '/slides', {
      body: { type: 'content', position: 9 },
      headers: ifMatch(4),
    });

    // Then
    expect((await errorOf(response)).code).toBe('version_conflict');
  });

  it('update answers 404 slide_not_found before image_not_found and a draft failure', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'PATCH',
      target.presentationId,
      `/slides/${UNKNOWN_ID}`,
      { body: { imageId: UNKNOWN_ID, config: { title: 5 } }, headers: ifMatch(5) },
    );

    // Then
    expect((await errorOf(response)).code).toBe('slide_not_found');
  });

  it('update answers 404 image_not_found before a draft config failure', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'PATCH',
      target.presentationId,
      `/slides/${target.slideIds[0]}`,
      { body: { imageId: UNKNOWN_ID, config: { title: 5 } }, headers: ifMatch(5) },
    );

    // Then
    expect((await errorOf(response)).code).toBe('image_not_found');
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('update answers 409 version_conflict before a draft config failure', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'PATCH',
      target.presentationId,
      `/slides/${target.slideIds[0]}`,
      { body: { config: { title: 5 } }, headers: ifMatch(4) },
    );

    // Then
    expect((await errorOf(response)).code).toBe('version_conflict');
  });

  it('reorder answers a schema failure before a missing If-Match', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const response = await slideCall(lib, 'editor', 'PUT', target.presentationId, '/slide-order', {
      body: { slideIds: [] },
    });

    // Then
    expect((await errorOf(response)).code).toBe('validation_failed');
  });

  it.each([
    { label: 'valid JSON', body: '{"unknown": true}', contentType: 'application/json' },
    { label: 'invalid JSON', body: '{', contentType: 'application/json' },
    { label: 'a text/plain body', body: 'not json', contentType: 'text/plain' },
  ])('delete and duplicate ignore $label', async ({ body, contentType }) => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const duplicated = await slideCall(
      lib,
      'editor',
      'POST',
      target.presentationId,
      `/slides/${target.slideIds[1]}/duplicate`,
      { body, contentType, headers: ifMatch(5) },
    );
    const deleted = await slideCall(
      lib,
      'editor',
      'DELETE',
      target.presentationId,
      `/slides/${target.slideIds[0]}`,
      { body, contentType, headers: ifMatch(6) },
    );

    // Then
    expect((await mutationOf(duplicated, 201)).version).toBe(6);
    expect(await versionOf(deleted)).toBe(7);
  });

  it('duplicate ignores a body when the slide is unknown and answers 404, not 400', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'POST',
      target.presentationId,
      `/slides/${UNKNOWN_ID}/duplicate`,
      { body: '{', headers: ifMatch(5) },
    );

    // Then
    expect((await errorOf(response)).code).toBe('slide_not_found');
  });

  it.each(ROUTES.filter((route) => route.body))(
    '$name with a body over 102,400 bytes answers 413 payload_too_large and changes nothing',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib);
      const before = librarySnapshot(lib);

      // When
      const response = await callLibrary(lib, 'editor', route.method, route.path(target), {
        body: JSON.stringify({ padding: 'x'.repeat(102_401) }),
        headers: ifMatch(5),
      });

      // Then
      expect(response.status).toBe(413);
      expect((await errorOf(response)).code).toBe('payload_too_large');
      expect(librarySnapshot(lib)).toBe(before);
    },
  );
});

describe('slide routes version check and concurrency (AC-3)', () => {
  const forms = [
    { label: 'bare', header: (version: number) => String(version) },
    { label: 'quoted', header: (version: number) => `"${version}"` },
  ];
  const cases = ROUTES.flatMap((route) => forms.map((form) => ({ route, form })));

  it.each(cases)(
    '$route.name with a $form.label If-Match succeeds, bumps the version and sets the ETag',
    async ({ route, form }) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib);

      // When
      const response = await callRoute(lib, 'editor', route, target, {
        headers: { 'If-Match': form.header(5) },
      });

      // Then
      expect(response.status).toBe(route.success);
      expect(response.headers.get('etag')).toBe('"6"');
      expect(((await response.json()) as { version: number }).version).toBe(6);
      const row = presentationRow(lib, target.presentationId);
      expect(row).toMatchObject({ version: 6, updated_by: world.people.editor.id });
      expect(row?.updated_at).toBeGreaterThan(SEED_AT);
    },
  );

  it.each(ROUTES)(
    '$name with a stale If-Match answers 409 version_conflict with the current version, editor and time',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib);
      lib.w.h.sqlite
        .prepare('UPDATE presentations SET updated_by = ? WHERE id = ?')
        .run(world.people.admin.id, target.presentationId);
      const seeded = librarySnapshot(lib);

      // When
      const response = await callRoute(lib, 'editor', route, target, { headers: ifMatch(4) });

      // Then
      expect(response.status).toBe(409);
      const error = await errorOf(response);
      expect(error.code).toBe('version_conflict');
      expect(error.details).toEqual([
        {
          path: 'version',
          message: 'conflict',
          meta: {
            currentVersion: 5,
            updatedBy: 'Zoe Admin',
            updatedAt: new Date(SEED_AT).toISOString(),
          },
        },
      ]);
      expect(versionConflictMeta.safeParse(error.details?.[0]?.meta).success).toBe(true);
      expect(librarySnapshot(lib)).toBe(seeded);
    },
  );

  it('two deletes with the same version answer 200 to one and 409 with currentVersion 6 to the other', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const responses = await Promise.all([
      slideCall(lib, 'editor', 'DELETE', target.presentationId, `/slides/${target.slideIds[0]}`, {
        headers: ifMatch(5),
      }),
      slideCall(lib, 'admin', 'DELETE', target.presentationId, `/slides/${target.slideIds[1]}`, {
        headers: ifMatch(5),
      }),
    ]);

    // Then
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const loser = responses.find((response) => response.status === 409);
    const meta = (await errorOf(loser as Response)).details?.[0]?.meta;
    expect(meta).toMatchObject({ currentVersion: 6 });
    expect(presentationRow(lib, target.presentationId)?.version).toBe(6);
    expect(slideRows(lib, target.presentationId)).toHaveLength(2);
  });

  it('an add and a reorder with the same version answer one success and one 409', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);

    // When
    const responses = await Promise.all([
      slideCall(lib, 'editor', 'POST', target.presentationId, '/slides', {
        body: { type: 'content' },
        headers: ifMatch(5),
      }),
      slideCall(lib, 'admin', 'PUT', target.presentationId, '/slide-order', {
        body: { slideIds: [...target.slideIds].reverse() },
        headers: ifMatch(5),
      }),
    ]);

    // Then
    expect(responses.filter((response) => response.status === 409)).toHaveLength(1);
    expect(responses.filter((response) => response.status < 300)).toHaveLength(1);
    expect(presentationRow(lib, target.presentationId)?.version).toBe(6);
  });

  it.each(ROUTES)(
    '$name on an archived presentation succeeds and keeps it archived',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib, { archived: true });

      // When
      const response = await callRoute(lib, 'editor', route, target);

      // Then
      expect(response.status).toBe(route.success);
      expect(presentationRow(lib, target.presentationId)).toMatchObject({
        version: 6,
        archived_at: ARCHIVED_AT,
      });
    },
  );
});

describe('slide routes scoped lookups (AC-4)', () => {
  const SLIDE_ROUTES = ROUTES.filter((route) =>
    route.path({ presentationId: 'p', slideIds: [] }, 's').includes('/slides/'),
  );

  it.each(SLIDE_ROUTES)(
    '$name answers 404 slide_not_found for an unknown and a malformed slide id',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target = seed(lib);
      const before = librarySnapshot(lib);

      // When
      const unknown = await callRoute(lib, 'editor', route, target, {}, UNKNOWN_ID);
      const malformed = await callRoute(lib, 'editor', route, target, {}, 'abc');

      // Then
      for (const response of [unknown, malformed]) {
        expect(response.status).toBe(404);
        expect(await errorOf(response)).toEqual({
          code: 'slide_not_found',
          message: 'Slide not found.',
        });
      }
      expect(librarySnapshot(lib)).toBe(before);
    },
  );

  it.each(SLIDE_ROUTES)(
    '$name answers 404 slide_not_found for a slide of another presentation or workspace',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const other = await newLibrary(world);
      const target = seed(lib);
      const sibling = seed(lib);
      const foreign = seed(other);
      const before = librarySnapshot(lib);
      const foreignBefore = librarySnapshot(other);

      // When
      const sameWorkspace = await callRoute(lib, 'editor', route, target, {}, sibling.slideIds[0]);
      const otherWorkspace = await callRoute(lib, 'editor', route, target, {}, foreign.slideIds[0]);

      // Then
      for (const response of [sameWorkspace, otherWorkspace]) {
        expect(response.status).toBe(404);
        expect((await errorOf(response)).code).toBe('slide_not_found');
      }
      expect(librarySnapshot(lib)).toBe(before);
      expect(librarySnapshot(other)).toBe(foreignBefore);
    },
  );

  it.each(ROUTES)(
    "$name answers 404 presentation_not_found for another workspace's presentation",
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const other = await newLibrary(world);
      const foreign = seed(other);
      const before = librarySnapshot(other);

      // When
      const response = await callRoute(lib, 'owner', route, foreign);

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('presentation_not_found');
      expect(librarySnapshot(other)).toBe(before);
    },
  );

  it.each(ROUTES)(
    '$name answers 404 presentation_not_found for a malformed presentation id',
    async (route) => {
      // Given
      const lib = await newLibrary(world);
      const target: Target = { presentationId: 'abc', slideIds: [UNKNOWN_ID] };

      // When
      const response = await callRoute(lib, 'owner', route, target);

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('presentation_not_found');
    },
  );

  it('finds a slide whose id in the path is upper case, as the lowercase stored id', async () => {
    // Given
    const lib = await newLibrary(world);
    const target = seed(lib);
    const upper = (target.slideIds[0] ?? '').toUpperCase();

    // When
    const updated = await slideCall(
      lib,
      'editor',
      'PATCH',
      target.presentationId,
      `/slides/${upper}`,
      {
        body: { notes: 'Found' },
        headers: ifMatch(5),
      },
    );
    const duplicated = await slideCall(
      lib,
      'editor',
      'POST',
      target.presentationId,
      `/slides/${upper}/duplicate`,
      { headers: ifMatch(6) },
    );
    const deleted = await slideCall(
      lib,
      'editor',
      'DELETE',
      target.presentationId,
      `/slides/${upper}`,
      {
        headers: ifMatch(7),
      },
    );

    // Then
    expect((await mutationOf(updated, 200)).slide.id).toBe(target.slideIds[0]);
    expect((await mutationOf(duplicated, 201)).version).toBe(7);
    expect(await versionOf(deleted)).toBe(8);
    expect(slideIdsOf(lib, target.presentationId)).not.toContain(target.slideIds[0]);
  });
});
