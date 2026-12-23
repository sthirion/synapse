import { presentationDetailResponse, presentationSummaryResponse } from '@synapse/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  FOREIGN_ORIGIN,
  UNKNOWN_ID,
  callLibrary,
  createLibraryWorld,
  createViaApi,
  errorOf,
  ifMatch,
  librarySnapshot,
  newLibrary,
  personalLibrary,
  presentationRow,
  seedPresentation,
  type CallOptions,
  type Library,
  type Who,
  type World,
} from './presentation-http-test-support.js';

interface Route {
  name: string;
  method: string;
  path: (id: string) => string;
  options: CallOptions;
  /** True for the routes that need `content.edit`. */
  write: boolean;
}

const ROUTES: Route[] = [
  { name: 'GET /presentations', method: 'GET', path: () => '', options: {}, write: false },
  {
    name: 'POST /presentations',
    method: 'POST',
    path: () => '',
    options: { body: { title: 'New quiz' } },
    write: true,
  },
  {
    name: 'GET /presentations/:id',
    method: 'GET',
    path: (id) => `/${id}`,
    options: {},
    write: false,
  },
  {
    name: 'PATCH /presentations/:id',
    method: 'PATCH',
    path: (id) => `/${id}`,
    options: { body: { title: 'Renamed' }, headers: ifMatch(1) },
    write: true,
  },
  {
    name: 'POST /presentations/:id/archive',
    method: 'POST',
    path: (id) => `/${id}/archive`,
    options: {},
    write: true,
  },
  {
    name: 'POST /presentations/:id/restore',
    method: 'POST',
    path: (id) => `/${id}/restore`,
    options: {},
    write: true,
  },
  {
    name: 'DELETE /presentations/:id',
    method: 'DELETE',
    path: (id) => `/${id}`,
    options: {},
    write: true,
  },
];
const WRITE_ROUTES = ROUTES.filter((route) => route.write);

const callRoute = (
  lib: Library,
  who: Who | null,
  route: Route,
  id: string,
  extra: CallOptions = {},
): Promise<Response> =>
  callLibrary(lib, who, route.method, route.path(id), { ...route.options, ...extra });

let world: World;

beforeAll(async () => {
  world = await createLibraryWorld();
}, 120_000);

describe('presentation library authorization', () => {
  describe('roles that may edit', () => {
    const cases: { label: string; who: Who; personal: boolean }[] = [
      { label: 'owner', who: 'owner', personal: false },
      { label: 'admin', who: 'admin', personal: false },
      { label: 'editor', who: 'editor', personal: false },
      { label: 'personal workspace owner', who: 'owner', personal: true },
    ];

    it.each(cases)('the $label succeeds on every route', async ({ who, personal }) => {
      // Given
      const lib = personal ? personalLibrary(world) : await newLibrary(world);

      // When
      const listed = await callLibrary(lib, who, 'GET');
      const created = await callLibrary(lib, who, 'POST', '', { body: { title: 'Quiz' } });
      const id = presentationDetailResponse.parse(await created.json()).presentation.id;
      const read = await callLibrary(lib, who, 'GET', `/${id}`);
      const renamed = await callLibrary(lib, who, 'PATCH', `/${id}`, {
        body: { title: 'Quiz 2' },
        headers: ifMatch(1),
      });
      const archived = await callLibrary(lib, who, 'POST', `/${id}/archive`);
      const restored = await callLibrary(lib, who, 'POST', `/${id}/restore`);
      await callLibrary(lib, who, 'POST', `/${id}/archive`);
      const deleted = await callLibrary(lib, who, 'DELETE', `/${id}`);

      // Then
      expect(
        [listed, created, read, renamed, archived, restored, deleted].map((r) => r.status),
      ).toEqual([200, 201, 200, 200, 200, 200, 204]);
      expect(presentationRow(lib, id)).toBeUndefined();
    });
  });

  describe('viewer', () => {
    it('may list and read', async () => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'Seeded' });

      // When
      const listed = await callLibrary(lib, 'viewer', 'GET');
      const read = await callLibrary(lib, 'viewer', 'GET', `/${id}`);

      // Then
      expect(listed.status).toBe(200);
      expect(read.status).toBe(200);
    });

    it.each(WRITE_ROUTES)(
      '$name is refused with 403 forbidden and nothing changes',
      async (route) => {
        // Given
        const lib = await newLibrary(world);
        const id = seedPresentation(lib, { title: 'Seeded', archivedAt: 1_700_000_000_000 });
        const before = librarySnapshot(lib);

        // When
        const response = await callRoute(lib, 'viewer', route, id);

        // Then
        expect(response.status).toBe(403);
        expect((await errorOf(response)).code).toBe('forbidden');
        expect(librarySnapshot(lib)).toBe(before);
      },
    );

    it('is refused before the body, If-Match and id are checked', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const rename = await callLibrary(lib, 'viewer', 'PATCH', `/${UNKNOWN_ID}`, {
        body: { title: '' },
      });
      const create = await callLibrary(lib, 'viewer', 'POST', '', { body: { unknown: true } });
      const archive = await callLibrary(lib, 'viewer', 'POST', '/abc/archive');
      const remove = await callLibrary(lib, 'viewer', 'DELETE', `/${UNKNOWN_ID}`);

      // Then
      expect([rename, create, archive, remove].map((r) => r.status)).toEqual([403, 403, 403, 403]);
    });
  });

  describe('non-member and unknown workspace', () => {
    it.each(ROUTES)('$name answers 404 workspace_not_found to a non-member', async (route) => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'Seeded' });
      const before = librarySnapshot(lib);

      // When
      const response = await callRoute(lib, 'outsider', route, id);

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('workspace_not_found');
      expect(librarySnapshot(lib)).toBe(before);
    });

    it.each(ROUTES)(
      '$name answers 404 workspace_not_found for an unknown workspace id',
      async (route) => {
        // Given
        const lib = await newLibrary(world);
        const missing: Library = { ...lib, base: `/api/workspaces/${UNKNOWN_ID}/presentations` };

        // When
        const response = await callRoute(missing, 'owner', route, UNKNOWN_ID);

        // Then
        expect(response.status).toBe(404);
        expect((await errorOf(response)).code).toBe('workspace_not_found');
      },
    );

    it.each(ROUTES)(
      '$name answers 404 workspace_not_found for a malformed workspace id',
      async (route) => {
        // Given
        const lib = await newLibrary(world);
        const malformed: Library = { ...lib, base: '/api/workspaces/abc/presentations' };

        // When
        const response = await callRoute(malformed, 'owner', route, UNKNOWN_ID);

        // Then
        expect(response.status).toBe(404);
        expect((await errorOf(response)).code).toBe('workspace_not_found');
      },
    );

    it('answers a non-member 404 before it looks at an invalid body', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'outsider', 'PATCH', `/${UNKNOWN_ID}`, {
        body: { title: '' },
      });

      // Then
      expect((await errorOf(response)).code).toBe('workspace_not_found');
    });
  });

  describe('no session and foreign origin', () => {
    it.each(ROUTES)('$name without a session answers 401 unauthenticated', async (route) => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'Seeded' });
      const before = librarySnapshot(lib);

      // When
      const response = await callRoute(lib, null, route, id);

      // Then
      expect(response.status).toBe(401);
      expect((await errorOf(response)).code).toBe('unauthenticated');
      expect(librarySnapshot(lib)).toBe(before);
    });

    it('answers 401 before 404 workspace_not_found', async () => {
      // Given
      const missing: Library = {
        ...(await newLibrary(world)),
        base: `/api/workspaces/${UNKNOWN_ID}/presentations`,
      };

      // When
      const response = await callLibrary(missing, null, 'GET');

      // Then
      expect(response.status).toBe(401);
    });

    it.each(WRITE_ROUTES)(
      '$name from another origin without a session answers 403 origin_rejected',
      async (route) => {
        // Given
        const lib = await newLibrary(world);
        const id = seedPresentation(lib, { title: 'Seeded' });
        const before = librarySnapshot(lib);

        // When
        const response = await callRoute(lib, null, route, id, { origin: FOREIGN_ORIGIN });

        // Then
        expect(response.status).toBe(403);
        expect((await errorOf(response)).code).toBe('origin_rejected');
        expect(librarySnapshot(lib)).toBe(before);
      },
    );

    it.each(WRITE_ROUTES)(
      '$name from another origin answers origin_rejected before forbidden',
      async (route) => {
        // Given
        const lib = await newLibrary(world);
        const id = seedPresentation(lib, { title: 'Seeded' });

        // When
        const response = await callRoute(lib, 'viewer', route, id, { origin: FOREIGN_ORIGIN });

        // Then
        expect((await errorOf(response)).code).toBe('origin_rejected');
      },
    );

    it('answers a foreign origin before workspace_not_found', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'outsider', 'POST', '', {
        origin: FOREIGN_ORIGIN,
        body: { title: 'x' },
      });

      // Then
      expect((await errorOf(response)).code).toBe('origin_rejected');
    });
  });

  describe('order of checks', () => {
    it('rename answers an invalid title with 400 before the missing If-Match and unknown id', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'editor', 'PATCH', `/${UNKNOWN_ID}`, {
        body: { title: '' },
      });

      // Then
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe('validation_failed');
    });

    it('rename answers invalid JSON with 400 before the missing If-Match', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'editor', 'PATCH', `/${UNKNOWN_ID}`, {
        body: '{',
      });

      // Then
      expect(response.status).toBe(400);
    });

    it('rename answers a valid title without If-Match with 428 before the unknown id', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'editor', 'PATCH', `/${UNKNOWN_ID}`, {
        body: { title: 'Valid' },
      });

      // Then
      expect(response.status).toBe(428);
      expect((await errorOf(response)).code).toBe('version_required');
    });

    it('rename answers a malformed If-Match with 400 before the unknown id', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'editor', 'PATCH', `/${UNKNOWN_ID}`, {
        body: { title: 'Valid' },
        headers: ifMatch('abc'),
      });

      // Then
      expect(response.status).toBe(400);
      expect((await errorOf(response)).details?.[0]?.path).toBe('If-Match');
    });

    it('rename answers an unknown id with 404 when the title and If-Match are valid', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'editor', 'PATCH', `/${UNKNOWN_ID}`, {
        body: { title: 'Valid' },
        headers: ifMatch(1),
      });

      // Then
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('presentation_not_found');
    });

    it('rename answers 404 presentation_not_found before version_conflict', async () => {
      // Given
      const lib = await newLibrary(world);
      const other = await newLibrary(world);
      const foreign = seedPresentation(other, { title: 'Elsewhere', version: 4 });

      // When
      const response = await callLibrary(lib, 'owner', 'PATCH', `/${foreign}`, {
        body: { title: 'Valid' },
        headers: ifMatch(3),
      });

      // Then
      expect((await errorOf(response)).code).toBe('presentation_not_found');
    });

    it('delete answers 404 presentation_not_found before not_archived', async () => {
      // Given
      const lib = await newLibrary(world);
      const other = await newLibrary(world);
      const foreign = seedPresentation(other, { title: 'Active elsewhere' });

      // When
      const response = await callLibrary(lib, 'owner', 'DELETE', `/${foreign}`);

      // Then
      expect((await errorOf(response)).code).toBe('presentation_not_found');
    });

    it('list answers an invalid query with 400 for a viewer', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'viewer', 'GET', '?sort=size');

      // Then
      expect(response.status).toBe(400);
    });

    it('list answers 404 workspace_not_found before it checks the query', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'outsider', 'GET', '?sort=size');

      // Then
      expect((await errorOf(response)).code).toBe('workspace_not_found');
    });

    it('create answers an invalid body with 400 and a missing body with 400', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const invalid = await callLibrary(lib, 'editor', 'POST', '', { body: { title: '' } });
      const missing = await callLibrary(lib, 'editor', 'POST', '');

      // Then
      expect([invalid.status, missing.status]).toEqual([400, 400]);
    });
  });

  describe('body ignored on archive, restore and delete', () => {
    it('restore ignores a text/plain body that is not JSON', async () => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'Old', archivedAt: 1_700_000_000_000 });

      // When
      const response = await callLibrary(lib, 'editor', 'POST', `/${id}/restore`, {
        body: 'not json',
        contentType: 'text/plain',
      });

      // Then
      expect(response.status).toBe(200);
      expect(
        presentationSummaryResponse.parse(await response.json()).presentation.archivedAt,
      ).toBeNull();
    });

    it('archive ignores a JSON body with an unknown key on an archived presentation', async () => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'Old', archivedAt: 1_700_000_000_000, version: 3 });

      // When
      const response = await callLibrary(lib, 'editor', 'POST', `/${id}/archive`, {
        body: '{"unknown": true}',
      });

      // Then
      expect(response.status).toBe(200);
      expect(presentationSummaryResponse.parse(await response.json()).presentation.version).toBe(3);
    });

    it('archive ignores a body that is invalid JSON', async () => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'Live' });

      // When
      const response = await callLibrary(lib, 'editor', 'POST', `/${id}/archive`, { body: '{' });

      // Then
      expect(response.status).toBe(200);
      expect(presentationRow(lib, id)?.archived_at).not.toBeNull();
    });

    it('delete ignores an invalid JSON body', async () => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'Old', archivedAt: 1_700_000_000_000 });

      // When
      const response = await callLibrary(lib, 'editor', 'DELETE', `/${id}`, {
        body: '{',
        contentType: 'application/json',
      });

      // Then
      expect(response.status).toBe(204);
      expect(presentationRow(lib, id)).toBeUndefined();
    });

    it('archive of an unknown id with a garbage body answers 404, not 400', async () => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'editor', 'POST', `/${UNKNOWN_ID}/archive`, {
        body: '{',
      });

      // Then
      expect((await errorOf(response)).code).toBe('presentation_not_found');
    });
  });

  describe('workspace scoping', () => {
    const idRoutes = ROUTES.filter((route) => route.path('x') !== '');

    it.each(idRoutes)(
      "$name answers 404 presentation_not_found for another workspace's presentation",
      async (route) => {
        // Given
        const a = await newLibrary(world);
        const b = await newLibrary(world);
        const foreign = seedPresentation(b, { title: 'In B', archivedAt: 1_700_000_000_000 });
        const before = librarySnapshot(b);

        // When
        const response = await callRoute(a, 'owner', route, foreign);

        // Then
        expect(response.status).toBe(404);
        expect((await errorOf(response)).code).toBe('presentation_not_found');
        expect(librarySnapshot(b)).toBe(before);
      },
    );

    it.each(idRoutes)(
      '$name answers 404 presentation_not_found for an unknown uuid',
      async (route) => {
        // Given
        const lib = await newLibrary(world);

        // When
        const response = await callRoute(lib, 'owner', route, UNKNOWN_ID);

        // Then
        expect(response.status).toBe(404);
        expect((await errorOf(response)).code).toBe('presentation_not_found');
      },
    );

    it.each(idRoutes)(
      '$name answers 404 presentation_not_found for a malformed id, never 400',
      async (route) => {
        // Given
        const lib = await newLibrary(world);

        // When
        const response = await callRoute(lib, 'owner', route, 'abc');

        // Then
        expect(response.status).toBe(404);
        expect((await errorOf(response)).code).toBe('presentation_not_found');
      },
    );

    it('a presentation created in one workspace is not listed in another', async () => {
      // Given
      const a = await newLibrary(world);
      const b = await newLibrary(world);
      await createViaApi(b, 'Only in B');

      // When
      const response = await callLibrary(a, 'owner', 'GET');

      // Then
      expect(((await response.json()) as { presentations: unknown[] }).presentations).toEqual([]);
    });
  });
});
