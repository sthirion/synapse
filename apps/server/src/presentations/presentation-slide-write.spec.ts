import { imageUrl, presentationDetailResponse } from '@synapse/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { slideRegistry } from '../slides/registry.js';
import {
  UNKNOWN_ID,
  callLibrary,
  createLibraryWorld,
  errorOf,
  ifMatch,
  librarySnapshot,
  newLibrary,
  presentationRow,
  seedPresentation,
  slideRows,
  type Library,
  type World,
} from './presentation-http-test-support.js';
import {
  mutationOf,
  positionsOf,
  readSlides,
  seedImage,
  slideCall,
  slideIdsOf,
  updateSlideRow,
  versionOf,
} from './presentation-slide-test-support.js';

const SEED_AT = 1_700_000_000_000;

let world: World;

beforeAll(async () => {
  world = await createLibraryWorld();
}, 120_000);

async function seed(lib: Library, slides = 3, version = 5) {
  const presentationId = seedPresentation(lib, { title: 'Slides', version, slides });
  return { presentationId, slideIds: slideIdsOf(lib, presentationId) };
}

const add = (lib: Library, presentationId: string, version: number, body: unknown) =>
  slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
    body,
    headers: ifMatch(version),
  });

const patch = (
  lib: Library,
  presentationId: string,
  slideId: string,
  version: number,
  body: unknown,
) =>
  slideCall(lib, 'editor', 'PATCH', presentationId, `/slides/${slideId}`, {
    body,
    headers: ifMatch(version),
  });

describe('POST /slides (AC-5)', () => {
  it('adds a default content slide at the end with version 6 and the ETag', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);

    // When
    const response = await add(lib, presentationId, 5, { type: 'content' });

    // Then
    expect(response.headers.get('etag')).toBe('"6"');
    const { slide, version } = await mutationOf(response, 201);
    expect(version).toBe(6);
    expect(slide).toMatchObject({
      position: 3,
      type: 'content',
      configVersion: 1,
      config: { title: '', body: '' },
      ready: false,
      issues: [{ path: 'title', code: 'title_or_body_required' }],
      notes: '',
      image: null,
    });
    expect(slideIdsOf(lib, presentationId)).toEqual([...slideIds, slide.id]);
    expect(presentationRow(lib, presentationId)).toMatchObject({
      version: 6,
      updated_by: world.people.editor.id,
    });
  });

  it('stores config, config_version and ready as the parseDraft result of the default config', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = await seed(lib);
    const draft = slideRegistry.parseDraft(
      'content',
      1,
      slideRegistry.get('content')?.defaultConfig(),
    );

    // When
    const { slide } = await mutationOf(await add(lib, presentationId, 5, { type: 'content' }), 201);

    // Then
    const row = slideRows(lib, presentationId).find((candidate) => candidate.id === slide.id);
    expect(JSON.parse(row?.config ?? 'null')).toEqual(draft.config);
    expect(row).toMatchObject({
      config_version: draft.configVersion,
      ready: draft.ready ? 1 : 0,
      notes: '',
      image_id: null,
      image_alt: '',
      image_decorative: 0,
    });
    expect(row?.created_at).toBe(row?.updated_at);
    expect(row?.created_at).toBeGreaterThan(SEED_AT);
  });

  it('adds in the middle and shifts the later slides with no gap or repeat', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);

    // When
    const { slide } = await mutationOf(
      await add(lib, presentationId, 5, { type: 'content', position: 1 }),
      201,
    );

    // Then
    expect(slide.position).toBe(1);
    expect(slideIdsOf(lib, presentationId)).toEqual([
      slideIds[0],
      slide.id,
      slideIds[1],
      slideIds[2],
    ]);
    expect(positionsOf(lib, presentationId)).toEqual([0, 1, 2, 3]);
  });

  it('adds at the end when position equals the slide count', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = await seed(lib);

    // When
    const { slide } = await mutationOf(
      await add(lib, presentationId, 5, { type: 'content', position: 3 }),
      201,
    );

    // Then
    expect(slide.position).toBe(3);
  });

  it('adds at position 0 to a presentation with no slides', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = await seed(lib, 0);

    // When
    const { slide } = await mutationOf(await add(lib, presentationId, 5, { type: 'content' }), 201);

    // Then
    expect(slide.position).toBe(0);
    expect(positionsOf(lib, presentationId)).toEqual([0]);
  });

  it('refuses a position past the end with 400 validation_failed on position and changes nothing', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = await seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await add(lib, presentationId, 5, { type: 'content', position: 4 });

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('validation_failed');
    expect(error.details?.map((detail) => detail.path)).toEqual(['position']);
    expect(librarySnapshot(lib)).toBe(before);
  });

  it.each([
    { label: 'position 100', body: { type: 'content', position: 100 } },
    { label: 'position -1', body: { type: 'content', position: -1 } },
    { label: 'position 1.5', body: { type: 'content', position: 1.5 } },
    { label: 'an unknown key', body: { type: 'content', extra: 1 } },
    { label: 'no type', body: {} },
    { label: 'an empty type', body: { type: '' } },
  ])('refuses $label with 400 validation_failed and changes nothing', async ({ body }) => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = await seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await add(lib, presentationId, 5, body);

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation_failed');
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('refuses an unregistered type with a fixed message and changes nothing', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = await seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await add(lib, presentationId, 5, { type: 'quiz-choice' });

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error).toEqual({ code: 'unknown_slide_type', message: 'Unknown slide type.' });
    expect(JSON.stringify(error)).not.toContain('quiz-choice');
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('adds to a presentation of 99 slides and refuses the 101st with 409 slide_limit_reached', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = await seed(lib, 99);

    // When
    const hundredth = await add(lib, presentationId, 5, { type: 'content' });
    const before = librarySnapshot(lib);
    const refused = await add(lib, presentationId, 6, { type: 'content', position: 0 });

    // Then
    expect(hundredth.status).toBe(201);
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toEqual({
      code: 'slide_limit_reached',
      message: 'Slide limit reached.',
    });
    expect(librarySnapshot(lib)).toBe(before);
    expect(positionsOf(lib, presentationId)).toHaveLength(100);
  });
});

describe('PATCH /slides/:slideId (AC-6)', () => {
  it('replaces the config as a whole, is ready and leaves notes and image fields unchanged', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    const imageId = seedImage(lib);
    updateSlideRow(lib, slideIds[0] ?? '', {
      notes: 'Keep me',
      image_id: imageId,
      image_alt: 'Cat',
      image_decorative: 0,
    });

    // When
    const response = await patch(lib, presentationId, slideIds[0] ?? '', 5, {
      config: { title: 'Hi' },
    });

    // Then
    expect(response.headers.get('etag')).toBe('"6"');
    const { slide, version } = await mutationOf(response, 200);
    expect(version).toBe(6);
    expect(slide).toMatchObject({
      config: { title: 'Hi', body: '' },
      ready: true,
      issues: [],
      notes: 'Keep me',
    });
    expect(slide.image).toMatchObject({ id: imageId, alt: 'Cat', decorative: false });
    const row = slideRows(lib, presentationId)[0];
    expect(row).toMatchObject({ ready: 1, notes: 'Keep me', image_id: imageId, image_alt: 'Cat' });
    expect(JSON.parse(row?.config ?? 'null')).toEqual({ title: 'Hi', body: '' });
    expect(row?.updated_at).toBeGreaterThan(SEED_AT);
  });

  it('saves a config that is incomplete with ready false and the type issues', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);

    // When
    const { slide } = await mutationOf(
      await patch(lib, presentationId, slideIds[0] ?? '', 5, { config: { title: '', body: '' } }),
      200,
    );

    // Then
    expect(slide).toMatchObject({
      ready: false,
      issues: [{ path: 'title', code: 'title_or_body_required' }],
    });
    expect(slideRows(lib, presentationId)[0]?.ready).toBe(0);
  });

  it('re-parses the stored config when the body has no config and stores ready as it returns it', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    updateSlideRow(lib, slideIds[0] ?? '', { config: '{"title":"Stored"}', ready: 0 });

    // When
    const { slide } = await mutationOf(
      await patch(lib, presentationId, slideIds[0] ?? '', 5, { notes: 'New notes' }),
      200,
    );

    // Then
    const row = slideRows(lib, presentationId)[0];
    expect(JSON.parse(row?.config ?? 'null')).toEqual({ title: 'Stored', body: '' });
    expect(slide.ready).toBe(true);
    expect(row?.ready === 1).toBe(slide.ready);
    expect(row?.notes).toBe('New notes');
  });

  it('saves notes of 2,000 code points and refuses 2,001 with 400 on notes', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    const emoji = '\u{1F600}';

    // When
    const accepted = await patch(lib, presentationId, slideIds[0] ?? '', 5, {
      notes: emoji.repeat(2000),
    });
    const before = librarySnapshot(lib);
    const refused = await patch(lib, presentationId, slideIds[0] ?? '', 6, {
      notes: emoji.repeat(2001),
    });

    // Then
    expect((await mutationOf(accepted, 200)).slide.notes).toBe(emoji.repeat(2000));
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).details?.map((detail) => detail.path)).toEqual(['notes']);
    expect(librarySnapshot(lib)).toBe(before);
  });

  it('saves imageAlt of 250 code points trimmed and refuses 251 with 400 on imageAlt', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);

    // When
    const accepted = await patch(lib, presentationId, slideIds[0] ?? '', 5, {
      imageAlt: `  ${'a'.repeat(250)}  `,
    });
    const before = librarySnapshot(lib);
    const refused = await patch(lib, presentationId, slideIds[0] ?? '', 6, {
      imageAlt: 'a'.repeat(251),
    });

    // Then
    expect(accepted.status).toBe(200);
    expect(slideRows(lib, presentationId)[0]?.image_alt).toBe('a'.repeat(250));
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).details?.map((detail) => detail.path)).toEqual(['imageAlt']);
    expect(librarySnapshot(lib)).toBe(before);
  });

  it.each([
    {
      label: 'a title of 151 code points',
      config: { title: 'T'.repeat(151) },
      path: 'config.title',
    },
    { label: 'a number for the title', config: { title: 5 }, path: 'config.title' },
    { label: 'an unknown key', config: { title: 'x', leakedKey: 1 }, path: 'config' },
    { label: 'null', config: null, path: 'config' },
  ])(
    'refuses $label with 400 validation_failed under config and changes nothing',
    async ({ config, path }) => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const before = librarySnapshot(lib);

      // When
      const response = await patch(lib, presentationId, slideIds[0] ?? '', 5, { config });

      // Then
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('validation_failed');
      expect(error.details?.every((detail) => detail.path.startsWith('config'))).toBe(true);
      expect(error.details?.[0]?.path).toBe(path);
      const text = JSON.stringify(error);
      expect(text).not.toContain('TTTT');
      expect(text).not.toContain('leakedKey');
      expect(librarySnapshot(lib)).toBe(before);
    },
  );

  it.each([
    { label: '{}', body: {} },
    { label: 'only unknown keys', body: { other: 1, more: 2 } },
  ])('refuses $label with 400 validation_failed', async ({ body }) => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await patch(lib, presentationId, slideIds[0] ?? '', 5, body);

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation_failed');
    expect(librarySnapshot(lib)).toBe(before);
  });

  describe('image reference', () => {
    it('sets an image of the workspace, which then needs alt text', async () => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const imageId = seedImage(lib, 800, 600);

      // When
      const { slide } = await mutationOf(
        await patch(lib, presentationId, slideIds[0] ?? '', 5, { imageId }),
        200,
      );

      // Then
      expect(slide.image).toEqual({
        id: imageId,
        url: imageUrl(lib.id, imageId),
        width: 800,
        height: 600,
        alt: '',
        decorative: false,
      });
      expect(slide.ready).toBe(false);
      expect(slide.issues).toEqual([{ path: 'imageAlt', code: 'image_alt_required' }]);
    });

    it.each([
      { label: 'a non-empty alt', body: { imageAlt: 'A cat' } },
      { label: 'decorative true', body: { imageDecorative: true } },
    ])('removes image_alt_required with $label', async ({ body }) => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const imageId = seedImage(lib);

      // When
      const { slide } = await mutationOf(
        await patch(lib, presentationId, slideIds[0] ?? '', 5, { imageId, ...body }),
        200,
      );

      // Then
      expect(slide).toMatchObject({ ready: true, issues: [] });
      expect(slideRows(lib, presentationId)[0]?.ready).toBe(1);
    });

    it('resets alt and decorative when the image becomes null and keeps the images row', async () => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const imageId = seedImage(lib);
      updateSlideRow(lib, slideIds[0] ?? '', {
        image_id: imageId,
        image_alt: 'Cat',
        image_decorative: 1,
      });

      // When
      const { slide } = await mutationOf(
        await patch(lib, presentationId, slideIds[0] ?? '', 5, { imageId: null }),
        200,
      );

      // Then
      expect(slide.image).toBeNull();
      expect(slideRows(lib, presentationId)[0]).toMatchObject({
        image_id: null,
        image_alt: '',
        image_decorative: 0,
      });
      expect(
        lib.w.h.queryAll<{ n: number }>('SELECT COUNT(*) AS n FROM images WHERE id = ?', imageId)[0]
          ?.n,
      ).toBe(1);
    });

    it('resets alt and decorative when the image changes to another image', async () => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const first = seedImage(lib);
      const second = seedImage(lib);
      updateSlideRow(lib, slideIds[0] ?? '', {
        image_id: first,
        image_alt: 'Cat',
        image_decorative: 1,
      });

      // When
      const { slide } = await mutationOf(
        await patch(lib, presentationId, slideIds[0] ?? '', 5, { imageId: second }),
        200,
      );

      // Then
      expect(slide.image).toMatchObject({ id: second, alt: '', decorative: false });
    });

    it('keeps the alt and decorative flag when the same image id is sent again', async () => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const imageId = seedImage(lib);
      updateSlideRow(lib, slideIds[0] ?? '', {
        image_id: imageId,
        image_alt: 'Cat',
        image_decorative: 1,
      });

      // When
      const { slide } = await mutationOf(
        await patch(lib, presentationId, slideIds[0] ?? '', 5, { imageId }),
        200,
      );

      // Then
      expect(slide.image).toMatchObject({ id: imageId, alt: 'Cat', decorative: true });
    });

    it('keeps alt and decorative sent in the same body as a changed image', async () => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const imageId = seedImage(lib);

      // When
      const { slide } = await mutationOf(
        await patch(lib, presentationId, slideIds[0] ?? '', 5, {
          imageId,
          imageAlt: 'Dog',
          imageDecorative: false,
        }),
        200,
      );

      // Then
      expect(slide.image).toMatchObject({ alt: 'Dog', decorative: false });
    });

    it('stores alt and decorative on a slide without an image and keeps image null', async () => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);

      // When
      const { slide } = await mutationOf(
        await patch(lib, presentationId, slideIds[0] ?? '', 5, {
          imageAlt: 'Orphan alt',
          imageDecorative: true,
        }),
        200,
      );

      // Then
      expect(slide.image).toBeNull();
      expect(slideRows(lib, presentationId)[0]).toMatchObject({
        image_id: null,
        image_alt: 'Orphan alt',
        image_decorative: 1,
      });
    });

    it.each([
      { label: 'an unknown image id', other: false },
      { label: 'an image of another workspace', other: true },
    ])('refuses $label with 404 image_not_found and changes nothing', async ({ other }) => {
      // Given
      const lib = await newLibrary(world);
      const elsewhere = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const imageId = other ? seedImage(elsewhere) : UNKNOWN_ID;
      const before = librarySnapshot(lib);

      // When
      const response = await patch(lib, presentationId, slideIds[0] ?? '', 5, { imageId });

      // Then
      expect(response.status).toBe(404);
      expect(await errorOf(response)).toEqual({
        code: 'image_not_found',
        message: 'Image not found.',
      });
      expect(librarySnapshot(lib)).toBe(before);
    });

    it('refuses an imageId that is not a UUID with 400 validation_failed', async () => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);

      // When
      const response = await patch(lib, presentationId, slideIds[0] ?? '', 5, { imageId: 'abc' });

      // Then
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe('validation_failed');
    });
  });
});

describe('DELETE /slides/:slideId (AC-7)', () => {
  it('removes the slide, closes the gap and returns the new version', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'DELETE',
      presentationId,
      `/slides/${slideIds[1]}`,
      {
        headers: ifMatch(5),
      },
    );

    // Then
    expect(response.headers.get('etag')).toBe('"6"');
    expect(await versionOf(response)).toBe(6);
    expect(slideIdsOf(lib, presentationId)).toEqual([slideIds[0], slideIds[2]]);
    expect(positionsOf(lib, presentationId)).toEqual([0, 1]);
  });

  it('deletes the only slide and leaves slideCount 0', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib, 1);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'DELETE',
      presentationId,
      `/slides/${slideIds[0]}`,
      {
        headers: ifMatch(5),
      },
    );

    // Then
    expect(response.status).toBe(200);
    const read = await callLibrary(lib, 'owner', 'GET', `/${presentationId}`);
    const { presentation } = presentationDetailResponse.parse(await read.json());
    expect(presentation).toMatchObject({ slideCount: 0, slides: [] });
  });

  it('leaves the images row of a deleted slide untouched', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib, 1);
    const imageId = seedImage(lib);
    updateSlideRow(lib, slideIds[0] ?? '', { image_id: imageId });

    // When
    await slideCall(lib, 'editor', 'DELETE', presentationId, `/slides/${slideIds[0]}`, {
      headers: ifMatch(5),
    });

    // Then
    expect(
      lib.w.h.queryAll<{ n: number }>('SELECT COUNT(*) AS n FROM images WHERE id = ?', imageId)[0]
        ?.n,
    ).toBe(1);
  });

  it('answers 404 slide_not_found when the same slide is deleted again with the new version', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    await slideCall(lib, 'editor', 'DELETE', presentationId, `/slides/${slideIds[1]}`, {
      headers: ifMatch(5),
    });
    const before = librarySnapshot(lib);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'DELETE',
      presentationId,
      `/slides/${slideIds[1]}`,
      {
        headers: ifMatch(6),
      },
    );

    // Then
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('slide_not_found');
    expect(librarySnapshot(lib)).toBe(before);
  });
});

describe('POST /slides/:slideId/duplicate (AC-8)', () => {
  it('inserts a copy after the source that shares its image and keeps the original unchanged', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    const imageId = seedImage(lib);
    updateSlideRow(lib, slideIds[1] ?? '', {
      image_id: imageId,
      image_alt: 'Cat',
      image_decorative: 0,
      notes: 'Notes B',
    });
    const original = slideRows(lib, presentationId)[1];

    // When
    const response = await slideCall(
      lib,
      'editor',
      'POST',
      presentationId,
      `/slides/${slideIds[1]}/duplicate`,
      { headers: ifMatch(5) },
    );

    // Then
    expect(response.headers.get('etag')).toBe('"6"');
    const { slide, version } = await mutationOf(response, 201);
    expect(version).toBe(6);
    const source = (await readSlides(lib, presentationId)).find(
      (candidate) => candidate.id === slideIds[1],
    );
    expect(slide.id).not.toBe(slideIds[1]);
    expect(slide).toMatchObject({
      position: 2,
      type: source?.type,
      configVersion: source?.configVersion,
      config: source?.config,
      ready: source?.ready,
      issues: source?.issues,
      notes: 'Notes B',
    });
    expect(slide.image).toEqual(source?.image);
    expect(slide.image?.id).toBe(imageId);
    expect(slideIdsOf(lib, presentationId)).toEqual([
      slideIds[0],
      slideIds[1],
      slide.id,
      slideIds[2],
    ]);
    expect(positionsOf(lib, presentationId)).toEqual([0, 1, 2, 3]);
    expect(slideRows(lib, presentationId)[1]).toEqual(original);
    const copy = slideRows(lib, presentationId)[2];
    expect(copy?.created_at).toBe(copy?.updated_at);
    expect(copy?.created_at).toBeGreaterThan(SEED_AT);
  });

  it('refuses a presentation of 100 slides with 409 slide_limit_reached and changes nothing', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib, 100);
    const before = librarySnapshot(lib);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'POST',
      presentationId,
      `/slides/${slideIds[0]}/duplicate`,
      { headers: ifMatch(5) },
    );

    // Then
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('slide_limit_reached');
    expect(librarySnapshot(lib)).toBe(before);
  });
});

describe('PUT /slide-order (AC-9)', () => {
  const reorder = (lib: Library, presentationId: string, version: number, slideIds: unknown) =>
    slideCall(lib, 'editor', 'PUT', presentationId, '/slide-order', {
      body: { slideIds },
      headers: ifMatch(version),
    });

  it('applies the new order and returns the new version', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    const [a, b, c] = slideIds;

    // When
    const response = await reorder(lib, presentationId, 5, [c, a, b]);

    // Then
    expect(response.headers.get('etag')).toBe('"6"');
    expect(await versionOf(response)).toBe(6);
    expect((await readSlides(lib, presentationId)).map((slide) => slide.id)).toEqual([c, a, b]);
    expect(positionsOf(lib, presentationId)).toEqual([0, 1, 2]);
  });

  it('still increments the version for the current order', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);

    // When
    const response = await reorder(lib, presentationId, 5, slideIds);

    // Then
    expect(await versionOf(response)).toBe(6);
    expect(slideIdsOf(lib, presentationId)).toEqual(slideIds);
  });

  it('accepts upper case ids, which are compared lowercased', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    const [a, b, c] = slideIds;

    // When
    const response = await reorder(
      lib,
      presentationId,
      5,
      [c, a, b].map((id) => (id ?? '').toUpperCase()),
    );

    // Then
    expect(response.status).toBe(200);
    expect(slideIdsOf(lib, presentationId)).toEqual([c, a, b]);
  });

  it.each([
    { label: 'a list missing a slide', build: (ids: string[]) => [ids[0], ids[2]] },
    { label: 'an extra unknown id', build: (ids: string[]) => [...ids, UNKNOWN_ID] },
    {
      label: 'one id too few and one unknown',
      build: (ids: string[]) => [ids[0], ids[1], UNKNOWN_ID],
    },
  ])(
    'refuses $label with 400 on slideIds, no id in the details, and changes nothing',
    async ({ build }) => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = await seed(lib);
      const before = librarySnapshot(lib);

      // When
      const response = await reorder(lib, presentationId, 5, build(slideIds));

      // Then
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('validation_failed');
      expect(error.details?.map((detail) => detail.path)).toEqual(['slideIds']);
      expect(JSON.stringify(error)).not.toContain(UNKNOWN_ID);
      expect(librarySnapshot(lib)).toBe(before);
    },
  );

  it('refuses a slide of another presentation with 400 on slideIds and no id in the details', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    const sibling = await seed(lib);
    const foreign = sibling.slideIds[0] ?? '';
    const before = librarySnapshot(lib);

    // When
    const response = await reorder(lib, presentationId, 5, [slideIds[0], slideIds[1], foreign]);

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.details?.map((detail) => detail.path)).toEqual(['slideIds']);
    expect(JSON.stringify(error)).not.toContain(foreign);
    expect(librarySnapshot(lib)).toBe(before);
  });

  it.each([
    { label: 'a repeated id', build: (ids: string[]) => [ids[0], ids[0], ids[1]] },
    {
      label: 'a repeated id differing in case',
      build: (ids: string[]) => [ids[0], (ids[0] ?? '').toUpperCase(), ids[1]],
    },
    { label: 'an empty list', build: () => [] },
    { label: 'a non-UUID', build: (ids: string[]) => [ids[0], ids[1], 'abc'] },
    { label: 'a list over 100 ids', build: () => Array.from({ length: 101 }, () => UNKNOWN_ID) },
  ])('refuses $label with 400 validation_failed', async ({ build }) => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib);
    const before = librarySnapshot(lib);

    // When
    const response = await reorder(lib, presentationId, 5, build(slideIds));

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation_failed');
    expect(librarySnapshot(lib)).toBe(before);
  });
});

describe('contiguous positions over a sequence (AC-10)', () => {
  it('keeps positions 0 to n-1 in the implied order and unchanged by refused operations', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = await seed(lib, 3, 1);
    const [a, b, c] = slideIds;

    // When
    const x = await mutationOf(await add(lib, presentationId, 1, { type: 'content' }), 201);
    const y = await mutationOf(
      await add(lib, presentationId, 2, { type: 'content', position: 1 }),
      201,
    );
    const z = await mutationOf(
      await slideCall(lib, 'editor', 'POST', presentationId, `/slides/${a}/duplicate`, {
        headers: ifMatch(3),
      }),
      201,
    );
    await versionOf(
      await slideCall(lib, 'editor', 'DELETE', presentationId, `/slides/${b}`, {
        headers: ifMatch(4),
      }),
    );
    const order = [...slideIdsOf(lib, presentationId)].reverse();
    await versionOf(
      await slideCall(lib, 'editor', 'PUT', presentationId, '/slide-order', {
        body: { slideIds: order },
        headers: ifMatch(5),
      }),
    );
    const beforeRefusals = librarySnapshot(lib);
    const stale = await add(lib, presentationId, 2, { type: 'content' });
    const missing = await slideCall(lib, 'editor', 'DELETE', presentationId, `/slides/${b}`, {
      headers: ifMatch(6),
    });

    // Then
    expect(stale.status).toBe(409);
    expect(missing.status).toBe(404);
    expect(librarySnapshot(lib)).toBe(beforeRefusals);
    expect(slideIdsOf(lib, presentationId)).toEqual([x.slide.id, c, y.slide.id, z.slide.id, a]);
    expect(positionsOf(lib, presentationId)).toEqual([0, 1, 2, 3, 4]);
    expect((await readSlides(lib, presentationId)).map((slide) => slide.position)).toEqual([
      0, 1, 2, 3, 4,
    ]);
    expect(presentationRow(lib, presentationId)?.version).toBe(6);
  });

  it('keeps the positions of a presentation at 100 slides after a refused add', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = await seed(lib, 100);
    const before = positionsOf(lib, presentationId);

    // When
    const refused = await add(lib, presentationId, 5, { type: 'content', position: 50 });

    // Then
    expect(refused.status).toBe(409);
    expect(positionsOf(lib, presentationId)).toEqual(before);
  });
});
