import { imageUrl, presentationDetailResponse, presentationListResponse } from '@synapse/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  HOUR,
  createImageWorld,
  expectError,
  type ImageWorld,
} from '../images/image-spec-support.js';
import {
  call,
  callLibrary,
  ifMatch,
  newLibrary,
  presentationRow,
  slideRows,
  type Library,
} from './presentation-http-test-support.js';
import {
  copied,
  copyTo,
  expectFilesMatchRows,
  insertTwin,
  onCopy,
  seedSource,
  slideShape,
  stateOf,
  type Source,
} from './presentation-copy-spec-support.js';
import { toTitleSearch } from './presentation-text.js';

let iw: ImageWorld;

beforeAll(async () => {
  iw = await createImageWorld({ copyLimiter: 'on' });
}, 120_000);

afterAll(() => iw.dispose());

beforeEach(() => {
  iw.clock.now += 2 * HOUR;
  iw.store.reset();
});

const idsOf = async (lib: Library): Promise<string[]> => {
  const response = await callLibrary(lib, 'owner', 'GET', '?archived=false');
  return presentationListResponse.parse(await response.json()).presentations.map((p) => p.id);
};

describe('POST copy of a presentation with images to another workspace (AC-7)', () => {
  let w1: Library;
  let w2: Library;
  let source: Source;
  let w1Before: string;
  let body: Awaited<ReturnType<typeof copied>>;
  let copyCalls: number;

  beforeAll(async () => {
    w1 = await newLibrary(iw.w);
    w2 = await newLibrary(iw.w);
    source = await seedSource(iw, w1, { title: 'Quiz', version: 5 });
    w1Before = stateOf(iw, w1);
    const spy = onCopy(iw);
    body = await copied(await copyTo(w1, 'editor', source.id, w2.id));
    copyCalls = spy.calls();
  });

  it('returns the target workspace and a summary of the copy with the source title', () => {
    // Then
    expect(body.workspaceId).toBe(w2.id);
    expect(body.presentation).toMatchObject({
      title: 'Quiz',
      slideCount: 3,
      version: 1,
      archivedAt: null,
      updatedBy: { id: iw.w.people.editor.id, displayName: iw.w.people.editor.name },
    });
    expect(body.presentation.id).not.toBe(source.id);
    expect(body.presentation.createdAt).toBe(body.presentation.updatedAt);
  });

  it('lists the copy in the library of the target and not in the source library', async () => {
    // When
    const target = await idsOf(w2);
    const origin = await idsOf(w1);

    // Then
    expect(target).toEqual([body.presentation.id]);
    expect(origin).toEqual([source.id]);
  });

  it('stores the row in the target with the search title, the settings and the caller', () => {
    // When
    const row = presentationRow(w2, body.presentation.id);

    // Then
    expect(row).toMatchObject({
      workspace_id: w2.id,
      title_search: toTitleSearch('Quiz'),
      settings: presentationRow(w1, source.id)?.settings,
      created_by: iw.w.people.editor.id,
      updated_by: iw.w.people.editor.id,
    });
  });

  it('copies each image into the target with a new id and its own file', () => {
    // When
    const rows = iw.rowsOf(w2.id);

    // Then
    expect(copyCalls).toBe(2);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.id).some((id) => source.imageIds.includes(id))).toBe(false);
    expect(rows.map((row) => row.sha256).sort()).toEqual(
      iw
        .rowsOf(w1.id)
        .map((row) => row.sha256)
        .sort(),
    );
    expect(iw.filesOf(w2.id)).toEqual(rows.map((row) => `${row.id}.webp`).sort());
  });

  it('points each copied slide at the new image of the target and keeps the slide without an image null', () => {
    // When
    const shaOf = new Map(iw.rowsOf(w1.id).map((row) => [row.id, row.sha256]));
    const targetBySha = new Map(iw.rowsOf(w2.id).map((row) => [row.sha256, row.id]));
    const copies = slideRows(w2, body.presentation.id);

    // Then
    const expected = slideShape(slideRows(w1, source.id), (imageId) =>
      imageId === null ? null : (targetBySha.get(shaOf.get(imageId) ?? '') ?? 'missing'),
    );
    expect(slideShape(copies)).toEqual(expected);
    expect(copies.map((row) => row.image_id).filter((id) => id !== null)).toHaveLength(2);
    expect(copies[2]?.image_id).toBeNull();
  });

  it('reads the copy with image urls built with the target and serves each of them', async () => {
    // When
    const response = await callLibrary(w2, 'editor', 'GET', `/${body.presentation.id}`);
    const slides = presentationDetailResponse.parse(await response.json()).presentation.slides;

    // Then
    const withImage = slides.filter((slide) => slide.image !== null);
    expect(withImage).toHaveLength(2);
    for (const slide of withImage) {
      const id = slide.image?.id ?? '';
      expect(slide.image?.url).toBe(imageUrl(w2.id, id));
      expect((await call(iw.w, 'editor', 'GET', slide.image?.url ?? '')).status).toBe(200);
    }
  });

  it('never points at an image of the source workspace and does not serve one under the target', async () => {
    // When
    const copies = slideRows(w2, body.presentation.id);
    const foreign = await call(
      iw.w,
      'editor',
      'GET',
      `/api/workspaces/${w2.id}/images/${source.imageIds[0]}`,
    );

    // Then
    expect(copies.some((row) => row.image_id && source.imageIds.includes(row.image_id))).toBe(
      false,
    );
    await expectError(foreign, 404, 'image_not_found');
  });

  it('leaves the source workspace, row and slides unchanged', () => {
    // Then
    expect(stateOf(iw, w1)).toBe(w1Before);
    expectFilesMatchRows(iw, w1);
    expectFilesMatchRows(iw, w2);
  });
});

describe('POST copy variants (AC-7)', () => {
  it('uses the target image with the same sha256 and writes no new file for it', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1);
    const twin = await insertTwin(iw, w1, source.imageIds[0] ?? '', w2, true);
    const spy = onCopy(iw);

    // When
    const body = await copied(await copyTo(w1, 'editor', source.id, w2.id));

    // Then
    const copies = slideRows(w2, body.presentation.id);
    expect(copies[0]?.image_id).toBe(twin);
    expect(copies[1]?.image_id).not.toBeNull();
    expect(spy.calls()).toBe(1);
    expect(iw.rowsOf(w2.id)).toHaveLength(2);
    expectFilesMatchRows(iw, w2);
  });

  it('writes no file and adds no image row for a source without images', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1, { images: 0 });
    const spy = onCopy(iw);

    // When
    const body = await copied(await copyTo(w1, 'editor', source.id, w2.id));

    // Then
    expect(spy.calls()).toBe(0);
    expect([iw.rowsOf(w2.id), iw.filesOf(w2.id)]).toEqual([[], []]);
    expect(slideRows(w2, body.presentation.id).map((row) => row.image_id)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('makes an active copy of an archived source and leaves the source unchanged', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1, { archived: true });
    const before = JSON.stringify([presentationRow(w1, source.id), slideRows(w1, source.id)]);

    // When
    const body = await copied(await copyTo(w1, 'editor', source.id, w2.id));

    // Then
    expect(body.presentation.archivedAt).toBeNull();
    expect(presentationRow(w2, body.presentation.id)?.archived_at).toBeNull();
    expect(JSON.stringify([presentationRow(w1, source.id), slideRows(w1, source.id)])).toBe(before);
  });

  it('copies into the source workspace with the same title, the same images and no new file', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1);
    const files = iw.filesOf(w1.id);
    const images = iw.rowsOf(w1.id);

    // When
    const body = await copied(await copyTo(w1, 'editor', source.id, w1.id));

    // Then
    expect(body).toMatchObject({ workspaceId: w1.id, presentation: { title: 'Quiz' } });
    expect(slideShape(slideRows(w1, body.presentation.id))).toEqual(
      slideShape(slideRows(w1, source.id)),
    );
    expect(iw.filesOf(w1.id)).toEqual(files);
    expect(iw.rowsOf(w1.id).map((row) => row.id)).toEqual(images.map((row) => row.id));
  });
});

describe('independence of a copy (AC-10)', () => {
  const version = (lib: Library, id: string): number => presentationRow(lib, id)?.version ?? 0;
  const copyState = (lib: Library, id: string): string =>
    JSON.stringify([presentationRow(lib, id), slideRows(lib, id)]);

  async function copyOf(): Promise<{ source: Source; w2: Library; copyId: string }> {
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1, { title: 'Quiz' });
    const body = await copied(await copyTo(w1, 'editor', source.id, w2.id));
    return { source, w2, copyId: body.presentation.id };
  }

  const changes: [string, (source: Source) => Promise<Response>][] = [
    [
      'is renamed',
      (s) =>
        callLibrary(s.lib, 'editor', 'PATCH', `/${s.id}`, {
          body: { title: 'Renamed' },
          headers: ifMatch(version(s.lib, s.id)),
        }),
    ],
    ['is archived', (s) => callLibrary(s.lib, 'editor', 'POST', `/${s.id}/archive`)],
    [
      'has a slide image detached',
      (s) =>
        callLibrary(s.lib, 'editor', 'PATCH', `/${s.id}/slides/${s.slideIds[0]}`, {
          body: { imageId: null },
          headers: ifMatch(version(s.lib, s.id)),
        }),
    ],
    [
      'has a slide deleted',
      (s) =>
        callLibrary(s.lib, 'editor', 'DELETE', `/${s.id}/slides/${s.slideIds[0]}`, {
          headers: ifMatch(version(s.lib, s.id)),
        }),
    ],
  ];

  it.each(changes)('leaves the copy unchanged when the original %s', async (_label, change) => {
    // Given
    const { source, w2, copyId } = await copyOf();
    const before = copyState(w2, copyId);

    // When
    const response = await change(source);

    // Then
    expect(response.status).toBeLessThan(300);
    expect(copyState(w2, copyId)).toBe(before);
  });

  it('keeps the copy readable with its version after the original is deleted permanently', async () => {
    // Given
    const { source, w2, copyId } = await copyOf();
    await callLibrary(source.lib, 'editor', 'POST', `/${source.id}/archive`);

    // When
    const removed = await callLibrary(source.lib, 'editor', 'DELETE', `/${source.id}`);
    const read = await callLibrary(w2, 'editor', 'GET', `/${copyId}`);

    // Then
    expect(removed.status).toBe(204);
    expect(read.status).toBe(200);
    expect(presentationDetailResponse.parse(await read.json()).presentation.version).toBe(1);
  });

  it('leaves the original unchanged when the copy is renamed', async () => {
    // Given
    const { source, w2, copyId } = await copyOf();
    const before = copyState(source.lib, source.id);

    // When
    const renamed = await callLibrary(w2, 'editor', 'PATCH', `/${copyId}`, {
      body: { title: 'Mine' },
      headers: ifMatch(1),
    });

    // Then
    expect(renamed.status).toBe(200);
    expect(copyState(source.lib, source.id)).toBe(before);
  });

  it('keeps the copy, its slides and its images served after the source workspace is deleted', async () => {
    // Given
    const { source, w2, copyId } = await copyOf();
    const name = iw.w.h.queryAll<{ name: string }>(
      'SELECT name FROM workspaces WHERE id = ?',
      source.lib.id,
    )[0]?.name;
    const before = copyState(w2, copyId);
    const imagesBefore = iw.rowsOf(w2.id).length;

    // When
    const deleted = await call(iw.w, 'owner', 'DELETE', `/api/workspaces/${source.lib.id}`, {
      body: { confirmName: name },
    });
    const read = await callLibrary(w2, 'editor', 'GET', `/${copyId}`);

    // Then
    expect(deleted.status).toBe(204);
    expect(read.status).toBe(200);
    expect(copyState(w2, copyId)).toBe(before);
    expect(iw.rowsOf(w2.id)).toHaveLength(imagesBefore);
    const slides = presentationDetailResponse.parse(await read.json()).presentation.slides;
    for (const slide of slides.filter((entry) => entry.image !== null)) {
      expect((await call(iw.w, 'editor', 'GET', slide.image?.url ?? '')).status).toBe(200);
    }
  });
});
