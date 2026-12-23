import { randomUUID } from 'node:crypto';
import {
  imageUrl,
  presentationDetailResponse,
  presentationListResponse,
  presentationSummaryResponse,
  versionConflictMeta,
} from '@synapse/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { slideRegistry } from '../slides/registry.js';
import {
  callLibrary,
  createLibraryWorld,
  createViaApi,
  errorOf,
  ifMatch,
  librarySnapshot,
  logEntries,
  newLibrary,
  presentationCount,
  presentationRow,
  seedMany,
  seedPresentation,
  slideRows,
  UNKNOWN_ID,
  type Library,
  type World,
} from './presentation-http-test-support.js';

const BASE_TIME = 1_700_000_000_000;
const ARCHIVED_AT = 1_700_100_000_000;

let world: World;

beforeAll(async () => {
  world = await createLibraryWorld();
}, 120_000);

const iso = (ms: number): string => new Date(ms).toISOString();

async function summaryOf(response: Response) {
  expect(response.status).toBe(200);
  return presentationSummaryResponse.parse(await response.json()).presentation;
}

function seedImage(lib: Library, width = 640, height = 480): string {
  const id = randomUUID();
  world.h.sqlite
    .prepare(
      'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      lib.id,
      randomUUID().replaceAll('-', '').padEnd(64, '0'),
      width,
      height,
      1234,
      null,
      BASE_TIME,
    );
  return id;
}

describe('POST /presentations', () => {
  it('with a padded title creates the presentation with one default content slide', async () => {
    // Given
    const lib = await newLibrary(world);

    // When
    const response = await callLibrary(lib, 'editor', 'POST', '', { body: { title: '  Quiz  ' } });

    // Then
    expect(response.status).toBe(201);
    expect(response.headers.get('etag')).toBe('"1"');
    const { presentation } = presentationDetailResponse.parse(await response.json());
    expect(presentation).toMatchObject({
      title: 'Quiz',
      version: 1,
      archivedAt: null,
      slideCount: 1,
      updatedBy: { id: world.people.editor.id, displayName: 'Adam Editor' },
    });
    expect(presentation.slides).toHaveLength(1);
    expect(presentation.slides[0]).toMatchObject({
      position: 0,
      type: 'content',
      configVersion: 1,
      config: { title: '', body: '' },
      ready: false,
      issues: [{ path: 'title', code: 'title_or_body_required' }],
      notes: '',
      image: null,
    });
  });

  it('writes the presentation row and the slide row with the documented values', async () => {
    // Given
    const lib = await newLibrary(world);
    const draft = slideRegistry.parseDraft(
      'content',
      1,
      slideRegistry.get('content')?.defaultConfig(),
    );

    // When
    const response = await callLibrary(lib, 'editor', 'POST', '', {
      body: { title: ' Café Quiz ' },
    });

    // Then
    const created = presentationDetailResponse.parse(await response.json()).presentation;
    const row = presentationRow(lib, created.id);
    expect(row).toMatchObject({
      workspace_id: lib.id,
      title: 'Café Quiz',
      title_search: 'cafe quiz',
      settings: '{}',
      version: 1,
      created_by: world.people.editor.id,
      updated_by: world.people.editor.id,
      archived_at: null,
    });
    expect(row?.created_at).toBe(row?.updated_at);
    const slides = slideRows(lib, created.id);
    expect(slides).toHaveLength(1);
    expect(slides[0]).toMatchObject({
      position: 0,
      type: 'content',
      config_version: draft.configVersion,
      ready: draft.ready ? 1 : 0,
      notes: '',
      image_id: null,
      image_alt: '',
      image_decorative: 0,
    });
    expect(JSON.parse(slides[0]?.config ?? 'null')).toEqual(draft.config);
    expect(slides[0]?.ready === 1).toBe(created.slides[0]?.ready);
  });

  it('with {} uses the title "Untitled presentation"', async () => {
    // Given
    const lib = await newLibrary(world);

    // When
    const response = await callLibrary(lib, 'owner', 'POST', '', { body: {} });

    // Then
    expect(response.status).toBe(201);
    expect(presentationDetailResponse.parse(await response.json()).presentation.title).toBe(
      'Untitled presentation',
    );
  });

  it('accepts a title of 120 code points that are not single UTF-16 units', async () => {
    // Given
    const lib = await newLibrary(world);

    // When
    const response = await callLibrary(lib, 'owner', 'POST', '', {
      body: { title: '\u{1F600}'.repeat(120) },
    });

    // Then
    expect(response.status).toBe(201);
  });

  it('with 999 presentations (active and archived) creates the 1,000th', async () => {
    // Given
    const lib = await newLibrary(world);
    seedMany(lib, 999, (index) => ({
      title: `Bulk ${index}`,
      archivedAt: index % 2 === 0 ? ARCHIVED_AT : null,
    }));

    // When
    const response = await callLibrary(lib, 'owner', 'POST', '', { body: { title: 'Last one' } });

    // Then
    expect(response.status).toBe(201);
    expect(presentationCount(lib)).toBe(1000);
  });

  it('with 1,000 presentations answers 409 presentation_limit_reached and adds no row', async () => {
    // Given
    const lib = await newLibrary(world);
    seedMany(lib, 1000, (index) => ({
      title: `Bulk ${index}`,
      archivedAt: index % 2 === 0 ? ARCHIVED_AT : null,
    }));
    const slidesBefore = world.h.queryAll<{ n: number }>('SELECT COUNT(*) AS n FROM slides')[0]?.n;

    // When
    const response = await callLibrary(lib, 'owner', 'POST', '', {
      body: { title: 'One too many' },
    });

    // Then
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toEqual({
      code: 'presentation_limit_reached',
      message: 'Presentation limit reached.',
    });
    expect(presentationCount(lib)).toBe(1000);
    expect(world.h.queryAll<{ n: number }>('SELECT COUNT(*) AS n FROM slides')[0]?.n).toBe(
      slidesBefore,
    );
  });

  it('counts only its own workspace towards the limit', async () => {
    // Given
    const lib = await newLibrary(world);
    const full = await newLibrary(world);
    seedMany(full, 1000, (index) => ({ title: `Bulk ${index}` }));

    // When
    const response = await callLibrary(lib, 'owner', 'POST', '', { body: { title: 'Fine' } });

    // Then
    expect(response.status).toBe(201);
  });

  const invalidBodies: { label: string; body?: unknown; contentType?: string }[] = [
    { label: 'an empty title', body: { title: '' } },
    { label: 'a title of only spaces', body: { title: '   ' } },
    { label: 'a title of 121 code points', body: { title: 'a'.repeat(121) } },
    { label: 'a title with a control character', body: { title: 'bell\u0007' } },
    { label: 'an unknown key', body: { title: 'x', a: 1 } },
    { label: 'a title that is not a string', body: { title: 5 } },
    { label: 'no body' },
    { label: 'a body that is not JSON', body: 'not json' },
  ];

  it.each(invalidBodies)(
    'with $label answers 400 validation_failed and creates nothing',
    async ({ body }) => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(
        lib,
        'owner',
        'POST',
        '',
        body === undefined ? {} : { body },
      );

      // Then
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe('validation_failed');
      expect(presentationCount(lib)).toBe(0);
    },
  );
});

describe('GET /presentations/:presentationId', () => {
  it('returns the slides ordered by position with no-store and the version as ETag', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Seven', version: 7, slides: 3 });
    world.h.sqlite
      .prepare('UPDATE slides SET position = 2 - position WHERE presentation_id = ?')
      .run(id);

    // When
    const response = await callLibrary(lib, 'viewer', 'GET', `/${id}`);

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('etag')).toBe('"7"');
    const { presentation } = presentationDetailResponse.parse(await response.json());
    expect(presentation.slides.map((s) => s.position)).toEqual([0, 1, 2]);
    expect(presentation.slides.map((s) => s.config['title'])).toEqual([
      'Slide 2',
      'Slide 1',
      'Slide 0',
    ]);
    expect(presentation.slideCount).toBe(3);
  });

  it('returns the image of a slide with its url, size, alt and decorative flag', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'With image', slides: 2 });
    const imageId = seedImage(lib, 800, 600);
    world.h.sqlite
      .prepare(
        'UPDATE slides SET image_id = ?, image_alt = ?, image_decorative = 1 WHERE presentation_id = ? AND position = 1',
      )
      .run(imageId, '', id);

    // When
    const response = await callLibrary(lib, 'owner', 'GET', `/${id}`);

    // Then
    const { presentation } = presentationDetailResponse.parse(await response.json());
    expect(presentation.slides[0]?.image).toBeNull();
    expect(presentation.slides[1]?.image).toEqual({
      id: imageId,
      url: imageUrl(lib.id, imageId),
      width: 800,
      height: 600,
      alt: '',
      decorative: true,
    });
    expect(presentation.slides[1]?.ready).toBe(true);
  });

  it.each(['', '   '])(
    'marks a slide with a non-decorative image and alt "%s" as not ready with image_alt_required',
    async (alt) => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'No alt', slides: 1 });
      const imageId = seedImage(lib);
      world.h.sqlite
        .prepare(
          'UPDATE slides SET image_id = ?, image_alt = ?, image_decorative = 0 WHERE presentation_id = ?',
        )
        .run(imageId, alt, id);

      // When
      const response = await callLibrary(lib, 'owner', 'GET', `/${id}`);

      // Then
      const slide = presentationDetailResponse.parse(await response.json()).presentation.slides[0];
      expect(slide?.ready).toBe(false);
      expect(slide?.issues).toEqual([{ path: 'imageAlt', code: 'image_alt_required' }]);
    },
  );

  it('marks a slide with a non-decorative image and alt text as ready', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Alt', slides: 1 });
    const imageId = seedImage(lib);
    world.h.sqlite
      .prepare("UPDATE slides SET image_id = ?, image_alt = 'A chart' WHERE presentation_id = ?")
      .run(imageId, id);

    // When
    const response = await callLibrary(lib, 'owner', 'GET', `/${id}`);

    // Then
    const slide = presentationDetailResponse.parse(await response.json()).presentation.slides[0];
    expect(slide).toMatchObject({ ready: true, issues: [] });
    expect(slide?.image?.alt).toBe('A chart');
  });

  it('reads an archived presentation with its archivedAt', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', archivedAt: ARCHIVED_AT });

    // When
    const response = await callLibrary(lib, 'viewer', 'GET', `/${id}`);

    // Then
    expect(presentationDetailResponse.parse(await response.json()).presentation.archivedAt).toBe(
      iso(ARCHIVED_AT),
    );
  });

  it('answers 500 internal_error without detail when a stored config cannot be read', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Broken', slides: 1 });
    world.h.sqlite
      .prepare('UPDATE slides SET config = \'{"title": 5, "body": []}\' WHERE presentation_id = ?')
      .run(id);

    // When
    const response = await callLibrary(lib, 'owner', 'GET', `/${id}`);

    // Then
    expect(response.status).toBe(500);
    expect(await errorOf(response)).toEqual({
      code: 'internal_error',
      message: 'An unexpected error occurred.',
    });
  });
});

describe('PATCH /presentations/:presentationId', () => {
  it.each(['4', '"4"'])('with If-Match %s renames and bumps the version', async (header) => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', version: 4 });

    // When
    const response = await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body: { title: ' New ' },
      headers: ifMatch(header),
    });

    // Then
    const presentation = await summaryOf(response);
    expect(response.headers.get('etag')).toBe('"5"');
    expect(presentation).toMatchObject({
      id,
      title: 'New',
      version: 5,
      updatedBy: { id: world.people.editor.id, displayName: 'Adam Editor' },
    });
    expect(Date.parse(presentation.updatedAt)).toBeGreaterThan(BASE_TIME);
    expect(presentationRow(lib, id)?.title_search).toBe('new');
  });

  it('makes the new title findable by search', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', version: 4 });

    // When
    await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body: { title: 'New' },
      headers: ifMatch(4),
    });
    const found = await callLibrary(lib, 'editor', 'GET', '?q=new');
    const missed = await callLibrary(lib, 'editor', 'GET', '?q=old');

    // Then
    expect(
      presentationListResponse.parse(await found.json()).presentations.map((p) => p.id),
    ).toEqual([id]);
    expect(presentationListResponse.parse(await missed.json()).presentations).toEqual([]);
  });

  it('without If-Match answers 428 version_required and changes nothing', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', version: 4 });
    const before = librarySnapshot(lib);

    // When
    const response = await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body: { title: 'New' },
    });

    // Then
    expect(response.status).toBe(428);
    expect(await errorOf(response)).toEqual({
      code: 'version_required',
      message: 'If-Match header required.',
    });
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('with a stale If-Match answers 409 version_conflict with the current version, editor and time', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, {
      title: 'Old',
      version: 4,
      updatedAt: BASE_TIME + 5000,
      updatedBy: world.people.admin.id,
    });
    const before = librarySnapshot(lib);

    // When
    const response = await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body: { title: 'New' },
      headers: ifMatch(3),
    });

    // Then
    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('version_conflict');
    expect(error.details).toHaveLength(1);
    expect(error.details?.[0]).toEqual({
      path: 'version',
      message: 'conflict',
      meta: { currentVersion: 4, updatedBy: 'Zoe Admin', updatedAt: iso(BASE_TIME + 5000) },
    });
    expect(versionConflictMeta.safeParse(error.details?.[0]?.meta).success).toBe(true);
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('with a stale If-Match and a deleted last editor reports updatedBy null', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', version: 4, updatedBy: null });

    // When
    const response = await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body: { title: 'New' },
      headers: ifMatch(1),
    });

    // Then
    expect((await errorOf(response)).details?.[0]?.meta).toMatchObject({ updatedBy: null });
  });

  it('with two renames holding the same version answers 200 to one and 409 to the other', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', version: 4 });

    // When
    const responses = await Promise.all([
      callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
        body: { title: 'First' },
        headers: ifMatch(4),
      }),
      callLibrary(lib, 'admin', 'PATCH', `/${id}`, {
        body: { title: 'Second' },
        headers: ifMatch(4),
      }),
    ]);

    // Then
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(presentationRow(lib, id)?.version).toBe(5);
  });

  it.each([['*'], ['W/"4"'], ['"4", "5"'], ['0'], ['-1'], ['abc'], [''], ['1234567890123456']])(
    'with the malformed If-Match "%s" answers 400 with path If-Match',
    async (value) => {
      // Given
      const lib = await newLibrary(world);
      const id = seedPresentation(lib, { title: 'Old', version: 4 });
      const before = librarySnapshot(lib);

      // When
      const response = await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
        body: { title: 'New' },
        headers: { 'If-Match': value },
      });

      // Then
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('validation_failed');
      expect(error.details?.map((d) => d.path)).toEqual(['If-Match']);
      if (value.length > 2) expect(JSON.stringify(error)).not.toContain(value);
      expect(librarySnapshot(lib)).toBe(before);
    },
  );

  it.each([
    { title: '' },
    { title: '   ' },
    { title: 'a'.repeat(121) },
    { title: 'bell\u0007' },
    { title: 'ok', extra: 1 },
    {},
  ])('with the invalid body %j answers 400 and changes nothing', async (body) => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', version: 4 });
    const before = librarySnapshot(lib);

    // When
    const response = await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body,
      headers: ifMatch(4),
    });

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation_failed');
    expect(librarySnapshot(lib)).toBe(before);
  });
});

describe('POST archive and restore', () => {
  it('archive sets archivedAt, bumps the version and moves it to the archived list', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Live', version: 4 });

    // When
    const archived = await summaryOf(await callLibrary(lib, 'admin', 'POST', `/${id}/archive`));
    const active = await callLibrary(lib, 'admin', 'GET');
    const inArchive = await callLibrary(lib, 'admin', 'GET', '?archived=true');

    // Then
    expect(archived).toMatchObject({
      id,
      version: 5,
      updatedBy: { id: world.people.admin.id, displayName: 'Zoe Admin' },
    });
    expect(archived.archivedAt).not.toBeNull();
    expect(Date.parse(archived.updatedAt)).toBeGreaterThan(BASE_TIME);
    expect(presentationListResponse.parse(await active.json()).presentations).toEqual([]);
    expect(
      presentationListResponse.parse(await inArchive.json()).presentations.map((p) => p.id),
    ).toEqual([id]);
  });

  it('restore clears archivedAt and bumps the version', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', version: 5, archivedAt: ARCHIVED_AT });

    // When
    const restored = await summaryOf(await callLibrary(lib, 'editor', 'POST', `/${id}/restore`));

    // Then
    expect(restored).toMatchObject({ id, archivedAt: null, version: 6 });
    expect(restored.updatedBy?.id).toBe(world.people.editor.id);
  });

  it('archive then restore goes from version 4 to 5 to 6', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Live', version: 4 });

    // When
    const archived = await summaryOf(await callLibrary(lib, 'owner', 'POST', `/${id}/archive`));
    const restored = await summaryOf(await callLibrary(lib, 'owner', 'POST', `/${id}/restore`));

    // Then
    expect([archived.version, restored.version]).toEqual([5, 6]);
    expect(restored.archivedAt).toBeNull();
  });

  it('archive of an archived presentation returns it unchanged', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, {
      title: 'Old',
      version: 3,
      archivedAt: ARCHIVED_AT,
      updatedAt: ARCHIVED_AT,
    });
    const before = librarySnapshot(lib);

    // When
    const response = await callLibrary(lib, 'editor', 'POST', `/${id}/archive`);

    // Then
    expect(await summaryOf(response)).toMatchObject({
      version: 3,
      archivedAt: iso(ARCHIVED_AT),
      updatedAt: iso(ARCHIVED_AT),
    });
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('restore of an active presentation returns it unchanged', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Live', version: 3, updatedAt: BASE_TIME + 9000 });
    const before = librarySnapshot(lib);

    // When
    const response = await callLibrary(lib, 'editor', 'POST', `/${id}/restore`);

    // Then
    expect(await summaryOf(response)).toMatchObject({
      version: 3,
      archivedAt: null,
      updatedAt: iso(BASE_TIME + 9000),
    });
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('an archive by another host makes a rename with the old version a 409 version_conflict', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Live', version: 4 });
    await callLibrary(lib, 'admin', 'POST', `/${id}/archive`);

    // When
    const response = await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body: { title: 'Too late' },
      headers: ifMatch(4),
    });

    // Then
    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('version_conflict');
    expect(error.details?.[0]?.meta).toMatchObject({ currentVersion: 5, updatedBy: 'Zoe Admin' });
  });
});

describe('DELETE /presentations/:presentationId', () => {
  it('of an active presentation answers 409 not_archived and deletes nothing', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Live', slides: 2 });
    const before = librarySnapshot(lib);

    // When
    const response = await callLibrary(lib, 'editor', 'DELETE', `/${id}`);

    // Then
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toEqual({
      code: 'not_archived',
      message: 'Archive the presentation before deleting it.',
    });
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('of an archived presentation answers 204 with an empty body and removes its row and slides', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Old', slides: 3, archivedAt: ARCHIVED_AT });
    const otherId = seedPresentation(lib, { id: lib.idOf(1), title: 'Other', slides: 2 });
    const otherBefore = [presentationRow(lib, otherId), slideRows(lib, otherId)];

    // When
    const response = await callLibrary(lib, 'editor', 'DELETE', `/${id}`);
    const read = await callLibrary(lib, 'editor', 'GET', `/${id}`);
    const again = await callLibrary(lib, 'editor', 'DELETE', `/${id}`);

    // Then
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(presentationRow(lib, id)).toBeUndefined();
    expect(slideRows(lib, id)).toEqual([]);
    expect([presentationRow(lib, otherId), slideRows(lib, otherId)]).toEqual(otherBefore);
    expect((await errorOf(read)).code).toBe('presentation_not_found');
    expect(again.status).toBe(404);
    expect((await errorOf(again)).code).toBe('presentation_not_found');
  });
});

describe('logs and response schemas', () => {
  it('writes one info entry with only ids per successful write and never a title or query', async () => {
    // Given
    const lib = await newLibrary(world);
    const title = 'Zq-secret-title-91';
    const renamed = 'Zq-renamed-title-55';
    const query = 'zq-secret-query-77';

    // When
    const id = await createViaApi(lib, title, 'editor');
    await callLibrary(lib, 'editor', 'GET', `?q=${query}`);
    await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body: { title: renamed },
      headers: ifMatch(1),
    });
    await callLibrary(lib, 'editor', 'POST', `/${id}/archive`);
    await callLibrary(lib, 'editor', 'POST', `/${id}/restore`);
    await callLibrary(lib, 'editor', 'POST', `/${id}/archive`);
    await callLibrary(lib, 'editor', 'DELETE', `/${id}`);

    // Then
    const events = [
      'presentation_created',
      'presentation_renamed',
      'presentation_archived',
      'presentation_restored',
      'presentation_deleted',
    ];
    for (const event of events) {
      const entries = logEntries(world.h, event).filter((entry) => entry['presentationId'] === id);
      expect(entries.length).toBeGreaterThanOrEqual(1);
      for (const entry of entries) {
        expect(Object.keys(entry).sort()).toEqual(
          ['level', 'msg', 'presentationId', 'requestId', 'time', 'userId', 'workspaceId'].sort(),
        );
        expect(entry).toMatchObject({
          level: 'info',
          userId: world.people.editor.id,
          workspaceId: lib.id,
        });
      }
    }
    expect(
      logEntries(world.h, 'presentation_archived').filter((e) => e['presentationId'] === id),
    ).toHaveLength(2);
    const text = world.h.lines.join('\n').toLowerCase();
    for (const secret of [title, renamed, query]) expect(text).not.toContain(secret.toLowerCase());
  });

  it('writes no success entry for an idempotent refusal or a failed write', async () => {
    // Given
    const lib = await newLibrary(world);
    const id = seedPresentation(lib, { title: 'Live', version: 4 });

    // When
    await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
      body: { title: 'x' },
      headers: ifMatch(1),
    });
    await callLibrary(lib, 'editor', 'DELETE', `/${id}`);

    // Then
    const entries = world.h.lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry['presentationId'] === id);
    expect(entries).toEqual([]);
  });

  it('answers each error with the ApiError body and a fixed message that holds no input', async () => {
    // Given
    const lib = await newLibrary(world);

    // When
    const missing = await callLibrary(lib, 'owner', 'GET', `/${UNKNOWN_ID}`);

    // Then
    expect(await missing.json()).toEqual({
      error: { code: 'presentation_not_found', message: 'Presentation not found.' },
    });
  });
});
