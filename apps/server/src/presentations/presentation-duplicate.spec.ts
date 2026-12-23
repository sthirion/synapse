import { presentationDetailResponse } from '@synapse/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HOUR, createImageWorld, type ImageWorld } from '../images/image-spec-support.js';
import {
  call,
  callLibrary,
  ifMatch,
  newLibrary,
  presentationCount,
  presentationRow,
  seedMany,
  seedPresentation,
  slideRows,
  type Library,
} from './presentation-http-test-support.js';
import {
  duplicate,
  duplicated,
  seedSource,
  slideShape,
  stateOf,
  type Source,
} from './presentation-copy-spec-support.js';
import { toTitleSearch } from './presentation-text.js';

let iw: ImageWorld;

beforeAll(async () => {
  iw = await createImageWorld();
}, 120_000);

afterAll(() => iw.dispose());

beforeEach(() => {
  iw.clock.now += 2 * HOUR;
});

const codePoints = (value: string): number => Array.from(value).length;

describe.each([
  ['an active', false],
  ['an archived', true],
])(
  'POST duplicate of %s presentation with slides, notes, settings and images (AC-5)',
  (_label, archived) => {
    let lib: Library;
    let source: Source;
    let sourceBefore: string;
    let imagesBefore: string;
    let summary: Awaited<ReturnType<typeof duplicated>>;

    beforeAll(async () => {
      lib = await newLibrary(iw.w);
      source = await seedSource(iw, lib, { title: 'Quiz', archived, version: 4 });
      sourceBefore = JSON.stringify([presentationRow(lib, source.id), slideRows(lib, source.id)]);
      imagesBefore = iw.snapshot(lib.id);
      summary = await duplicated(await duplicate(lib, 'editor', source.id));
    });

    it('returns a summary with a new id, the copy title, the slide count, version 1 and the caller', () => {
      // Then
      expect(summary).toMatchObject({
        title: 'Copy of Quiz',
        slideCount: 3,
        version: 1,
        archivedAt: null,
        updatedBy: { id: iw.w.people.editor.id, displayName: iw.w.people.editor.name },
      });
      expect(summary.id).not.toBe(source.id);
      expect(summary.createdAt).toBe(summary.updatedAt);
    });

    it('stores a row in the same workspace with the search title, the settings and the caller', () => {
      // When
      const row = presentationRow(lib, summary.id);
      const original = presentationRow(lib, source.id);

      // Then
      expect(row).toMatchObject({
        workspace_id: lib.id,
        title: 'Copy of Quiz',
        title_search: toTitleSearch('Copy of Quiz'),
        settings: original?.settings,
        version: 1,
        created_by: iw.w.people.editor.id,
        updated_by: iw.w.people.editor.id,
        archived_at: null,
      });
      expect(row?.created_at).toBe(row?.updated_at);
    });

    it('copies each slide with a new id and the same position, type, config, ready, notes and image', () => {
      // When
      const copies = slideRows(lib, summary.id);
      const originals = slideRows(lib, source.id);

      // Then
      expect(slideShape(copies)).toEqual(slideShape(originals));
      expect(copies.map((row) => row.image_id)).toEqual([...source.imageIds, null]);
      const ids = new Set([...source.slideIds, ...copies.map((row) => row.id)]);
      expect(ids.size).toBe(6);
      expect(copies.every((row) => row.created_at === row.updated_at)).toBe(true);
    });

    it('adds no image row or file and leaves the source row and slides unchanged', () => {
      // Then
      expect(iw.snapshot(lib.id)).toBe(imagesBefore);
      expect(JSON.stringify([presentationRow(lib, source.id), slideRows(lib, source.id)])).toBe(
        sourceBefore,
      );
    });

    it('is active and listed in the library of the workspace', async () => {
      // When
      const response = await callLibrary(lib, 'owner', 'GET', '');

      // Then
      const titles = ((await response.json()) as { presentations: { id: string }[] }).presentations;
      expect(titles.map((entry) => entry.id)).toContain(summary.id);
    });
  },
);

describe('POST duplicate of a presentation without slides (AC-5)', () => {
  it('returns 201 with slideCount 0', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title: 'Empty', slides: 0 });

    // When
    const summary = await duplicated(await duplicate(lib, 'editor', id));

    // Then
    expect([summary.title, summary.slideCount]).toEqual(['Copy of Empty', 0]);
    expect(slideRows(lib, summary.id)).toEqual([]);
  });
});

describe('POST duplicate title (AC-6)', () => {
  const cases: [string, string, (title: string, result: string) => void][] = [
    ['a short title', 'Quiz', (_title, result) => expect(result).toBe('Copy of Quiz')],
    [
      'a title that is already a copy',
      'Copy of Quiz',
      (_title, result) => expect(result).toBe('Copy of Copy of Quiz'),
    ],
    [
      '112 code points keeps the last code point',
      `${'a'.repeat(111)}Z`,
      (_title, result) => {
        expect(codePoints(result)).toBe(120);
        expect(result.endsWith('Z')).toBe(true);
      },
    ],
    [
      '113 code points drops the last code point',
      `${'a'.repeat(111)}YZ`,
      (_title, result) => {
        expect(codePoints(result)).toBe(120);
        expect(result.endsWith('Y')).toBe(true);
      },
    ],
    [
      'a cut that ends on a space loses the trailing space',
      `${'a'.repeat(111)} bcd`,
      (_title, result) => {
        expect(codePoints(result)).toBe(119);
        expect(result.endsWith(' ')).toBe(false);
      },
    ],
    [
      '120 emoji, with no broken surrogate',
      '😀'.repeat(120),
      (_title, result) => {
        expect(codePoints(result)).toBe(120);
        expect(result).toBe(`Copy of ${'😀'.repeat(112)}`);
        expect(Buffer.from(result).toString()).toBe(result);
      },
    ],
    [
      '120 code points answers 201, never 400',
      'b'.repeat(120),
      (_title, result) => expect(result).toBe(`Copy of ${'b'.repeat(112)}`),
    ],
  ];

  it.each(cases)('of %s', async (_label, title, check) => {
    // Given
    const lib = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title });

    // When
    const response = await duplicate(lib, 'editor', id);

    // Then
    const summary = await duplicated(response);
    check(title, summary.title);
    expect(presentationRow(lib, summary.id)?.title_search).toBe(toTitleSearch(summary.title));
  });
});

describe('POST duplicate and the presentation limit (AC-5, AC-9)', () => {
  it.each([
    ['999 presentations, archived ones counted, returns 201', 999, 201],
    ['1,000 presentations returns 409 and adds no row', 1000, 409],
  ])('in a workspace with %s', async (_label, total, status) => {
    // Given
    const lib = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title: 'Quiz' });
    seedMany(lib, total - 1, (index) => ({
      title: `Filler ${index}`,
      slides: 0,
      archivedAt: index % 2 ? 1 : null,
    }));
    const before = stateOf(iw, lib);

    // When
    const response = await duplicate(lib, 'editor', id);

    // Then
    expect(response.status).toBe(status);
    if (status === 409) {
      expect(await response.json()).toMatchObject({
        error: { code: 'presentation_limit_reached' },
      });
      expect(stateOf(iw, lib)).toBe(before);
    }
    expect(presentationCount(lib)).toBe(1000);
  });
});

describe('independence of a duplicate (AC-10)', () => {
  const version = (lib: Library, id: string): number => presentationRow(lib, id)?.version ?? 0;
  const dupState = (lib: Library, id: string): string =>
    JSON.stringify([presentationRow(lib, id), slideRows(lib, id)]);

  const changes: [string, (source: Source) => Promise<Response>][] = [
    [
      'has a slide updated',
      (s) =>
        callLibrary(s.lib, 'editor', 'PATCH', `/${s.id}/slides/${s.slideIds[0]}`, {
          body: { notes: 'Changed' },
          headers: ifMatch(version(s.lib, s.id)),
        }),
    ],
    [
      'has a slide deleted',
      (s) =>
        callLibrary(s.lib, 'editor', 'DELETE', `/${s.id}/slides/${s.slideIds[1]}`, {
          headers: ifMatch(version(s.lib, s.id)),
        }),
    ],
    [
      'has its slides reordered',
      (s) =>
        callLibrary(s.lib, 'editor', 'PUT', `/${s.id}/slide-order`, {
          body: { slideIds: [...s.slideIds].reverse() },
          headers: ifMatch(version(s.lib, s.id)),
        }),
    ],
    [
      'has a slide image detached',
      (s) =>
        callLibrary(s.lib, 'editor', 'PATCH', `/${s.id}/slides/${s.slideIds[0]}`, {
          body: { imageId: null },
          headers: ifMatch(version(s.lib, s.id)),
        }),
    ],
    [
      'is renamed',
      (s) =>
        callLibrary(s.lib, 'editor', 'PATCH', `/${s.id}`, {
          body: { title: 'Renamed' },
          headers: ifMatch(version(s.lib, s.id)),
        }),
    ],
    ['is archived', (s) => callLibrary(s.lib, 'editor', 'POST', `/${s.id}/archive`)],
  ];

  async function duplicateOf(): Promise<{ source: Source; copyId: string }> {
    const lib = await newLibrary(iw.w);
    const source = await seedSource(iw, lib, { title: 'Quiz' });
    const summary = await duplicated(await duplicate(lib, 'editor', source.id));
    return { source, copyId: summary.id };
  }

  it.each(changes)(
    'leaves the duplicate unchanged when the original %s',
    async (_label, change) => {
      // Given
      const { source, copyId } = await duplicateOf();
      const before = dupState(source.lib, copyId);

      // When
      const response = await change(source);

      // Then
      expect(response.status).toBeLessThan(300);
      expect(dupState(source.lib, copyId)).toBe(before);
    },
  );

  it('keeps the duplicate readable with its version after the original is deleted permanently', async () => {
    // Given
    const { source, copyId } = await duplicateOf();
    const before = dupState(source.lib, copyId);
    await callLibrary(source.lib, 'editor', 'POST', `/${source.id}/archive`);

    // When
    const removed = await callLibrary(source.lib, 'editor', 'DELETE', `/${source.id}`);
    const read = await callLibrary(source.lib, 'editor', 'GET', `/${copyId}`);

    // Then
    expect(removed.status).toBe(204);
    expect(read.status).toBe(200);
    expect(presentationDetailResponse.parse(await read.json()).presentation.version).toBe(1);
    expect(dupState(source.lib, copyId)).toBe(before);
  });

  it('leaves the original unchanged when the duplicate is renamed and loses a slide', async () => {
    // Given
    const { source, copyId } = await duplicateOf();
    const before = dupState(source.lib, source.id);
    const copySlides = slideRows(source.lib, copyId);

    // When
    const renamed = await callLibrary(source.lib, 'editor', 'PATCH', `/${copyId}`, {
      body: { title: 'Mine' },
      headers: ifMatch(1),
    });
    const deleted = await callLibrary(
      source.lib,
      'editor',
      'DELETE',
      `/${copyId}/slides/${copySlides[0]?.id}`,
      { headers: ifMatch(2) },
    );

    // Then
    expect([renamed.status, deleted.status]).toEqual([200, 200]);
    expect(dupState(source.lib, source.id)).toBe(before);
  });

  it('still shows a shared image on the duplicate after the original detaches it', async () => {
    // Given
    const { source, copyId } = await duplicateOf();
    const shared = source.imageIds[0] ?? '';

    // When
    const detached = await callLibrary(
      source.lib,
      'editor',
      'PATCH',
      `/${source.id}/slides/${source.slideIds[0]}`,
      { body: { imageId: null }, headers: ifMatch(1) },
    );

    // Then
    expect(detached.status).toBe(200);
    const read = await callLibrary(source.lib, 'editor', 'GET', `/${copyId}`);
    const slides = presentationDetailResponse.parse(await read.json()).presentation.slides;
    expect(slides[0]?.image?.id).toBe(shared);
    const image = await call(iw.w, 'editor', 'GET', slides[0]?.image?.url ?? '');
    expect(image.status).toBe(200);
  });
});
