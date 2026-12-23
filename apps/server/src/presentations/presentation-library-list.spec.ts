import { presentationListResponse, type PresentationListResponse } from '@synapse/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  callLibrary,
  createLibraryWorld,
  errorOf,
  newLibrary,
  presentationRow,
  seedMany,
  seedPresentation,
  type Library,
  type World,
} from './presentation-http-test-support.js';

const BASE_TIME = 1_700_000_000_000;
const ARCHIVED_AT = 1_700_100_000_000;

let world: World;

beforeAll(async () => {
  world = await createLibraryWorld();
}, 120_000);

async function page(lib: Library, query = ''): Promise<PresentationListResponse> {
  const response = await callLibrary(lib, 'owner', 'GET', query === '' ? '' : `?${query}`);
  expect(response.status).toBe(200);
  return presentationListResponse.parse(await response.json());
}

/** Follows `nextCursor` to the end; returns every page. */
async function allPages(lib: Library, query = ''): Promise<PresentationListResponse[]> {
  const pages: PresentationListResponse[] = [];
  let cursor: string | null = null;
  do {
    const joined: string = [query, cursor === null ? '' : `cursor=${cursor}`]
      .filter((part) => part !== '')
      .join('&');
    const next: PresentationListResponse = await page(lib, joined);
    pages.push(next);
    cursor = next.nextCursor;
  } while (cursor !== null);
  return pages;
}

const titlesOf = (result: PresentationListResponse): string[] =>
  result.presentations.map((p) => p.title);

/** `count` active presentations whose titles sort in index order: "p00", "p01", ... */
function seedOrdered(lib: Library, count: number, extra: (index: number) => object = () => ({})) {
  seedMany(lib, count, (index) => ({
    id: lib.idOf(index + 1),
    title: `p${String(index).padStart(2, '0')}`,
    updatedAt: BASE_TIME + index * 1000,
    createdAt: BASE_TIME + (count - index) * 1000,
    ...extra(index),
  }));
}

describe('GET /presentations paging', () => {
  it('with 60 active presentations returns 50 and a cursor, then the other 10 with no cursor', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 60);

    // When
    const first = await page(lib);
    const second = await page(lib, `cursor=${first.nextCursor}`);

    // Then
    expect(first.presentations).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    expect(second.presentations).toHaveLength(10);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.presentations, ...second.presentations].map((p) => p.id);
    expect(new Set(ids).size).toBe(60);
  });

  it('with exactly 50 active presentations returns 50 and no cursor', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 50);

    // When
    const result = await page(lib);

    // Then
    expect(result.presentations).toHaveLength(50);
    expect(result.nextCursor).toBeNull();
  });

  it('with no presentations returns an empty list and no cursor', async () => {
    // Given
    const lib = await newLibrary(world);

    // When
    const response = await callLibrary(lib, 'owner', 'GET');

    // Then
    expect(await response.json()).toEqual({ presentations: [], nextCursor: null });
  });

  it('sends Cache-Control no-store', async () => {
    // Given
    const lib = await newLibrary(world);

    // When
    const response = await callLibrary(lib, 'viewer', 'GET');

    // Then
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /presentations sort', () => {
  it('without sort orders by updatedAt newest first', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 5);

    // When
    const result = await page(lib);

    // Then
    expect(titlesOf(result)).toEqual(['p04', 'p03', 'p02', 'p01', 'p00']);
  });

  it('with sort=updated orders like the default', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 5);

    // When
    const result = await page(lib, 'sort=updated');

    // Then
    expect(titlesOf(result)).toEqual(['p04', 'p03', 'p02', 'p01', 'p00']);
  });

  it('with sort=created orders by createdAt newest first', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 5);

    // When
    const result = await page(lib, 'sort=created');

    // Then
    expect(titlesOf(result)).toEqual(['p00', 'p01', 'p02', 'p03', 'p04']);
  });

  it('with sort=title orders A to Z on the search text, so "Éclair" sorts with "eclair"', async () => {
    // Given
    const lib = await newLibrary(world);
    seedPresentation(lib, { id: lib.idOf(1), title: 'Zebra' });
    seedPresentation(lib, { id: lib.idOf(5), title: 'Éclair' });
    seedPresentation(lib, { id: lib.idOf(2), title: 'eclair' });
    seedPresentation(lib, { id: lib.idOf(3), title: 'Banana' });
    seedPresentation(lib, { id: lib.idOf(4), title: 'apple' });

    // When
    const result = await page(lib, 'sort=title');

    // Then
    expect(titlesOf(result)).toEqual(['apple', 'Banana', 'eclair', 'Éclair', 'Zebra']);
  });

  it.each(['updated', 'created'])(
    'with sort=%s breaks equal timestamps by id, newest id first, across pages',
    async (sort) => {
      // Given
      const lib = await newLibrary(world);
      seedMany(lib, 55, (index) => ({
        id: lib.idOf(index + 1),
        title: `t${index}`,
        updatedAt: BASE_TIME,
        createdAt: BASE_TIME,
      }));

      // When
      const pages = await allPages(lib, `sort=${sort}`);

      // Then
      const ids = pages.flatMap((p) => p.presentations.map((item) => item.id));
      expect(ids).toEqual(Array.from({ length: 55 }, (_, index) => lib.idOf(55 - index)));
    },
  );

  it('with sort=title breaks equal titles by id, oldest id first, across pages', async () => {
    // Given
    const lib = await newLibrary(world);
    seedMany(lib, 55, (index) => ({ id: lib.idOf(index + 1), title: 'Same title' }));

    // When
    const pages = await allPages(lib, 'sort=title');

    // Then
    const ids = pages.flatMap((p) => p.presentations.map((item) => item.id));
    expect(ids).toEqual(Array.from({ length: 55 }, (_, index) => lib.idOf(index + 1)));
  });

  it('pages the same set whatever the sort', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 60);

    // When
    const byTitle = await allPages(lib, 'sort=title');
    const byCreated = await allPages(lib, 'sort=created');

    // Then
    const titles = (pages: PresentationListResponse[]) => pages.flatMap(titlesOf);
    expect(titles(byTitle)).toHaveLength(60);
    expect(new Set(titles(byCreated)).size).toBe(60);
  });
});

describe('GET /presentations archived filter', () => {
  it.each(['', 'archived=false'])('with "%s" lists only active presentations', async (query) => {
    // Given
    const lib = await newLibrary(world);
    seedPresentation(lib, { title: 'Active' });
    seedPresentation(lib, { title: 'Archived', archivedAt: ARCHIVED_AT });

    // When
    const result = await page(lib, query);

    // Then
    expect(titlesOf(result)).toEqual(['Active']);
  });

  it('with archived=true lists only archived presentations, with sorts and paging', async () => {
    // Given
    const lib = await newLibrary(world);
    seedPresentation(lib, { title: 'Active' });
    seedOrdered(lib, 55, () => ({ archivedAt: ARCHIVED_AT }));

    // When
    const pages = await allPages(lib, 'archived=true&sort=title');

    // Then
    expect(pages.map((p) => p.presentations.length)).toEqual([50, 5]);
    expect(pages.flatMap(titlesOf)).not.toContain('Active');
  });
});

describe('GET /presentations summaries', () => {
  it('returns slideCount and updatedBy, and null updatedBy when the editor was deleted', async () => {
    // Given
    const lib = await newLibrary(world);
    seedPresentation(lib, {
      id: lib.idOf(1),
      title: 'Edited by Zoe',
      slides: 3,
      updatedBy: world.people.admin.id,
      updatedAt: BASE_TIME + 1000,
    });
    seedPresentation(lib, { id: lib.idOf(2), title: 'Editor gone', slides: 3, updatedBy: null });

    // When
    const result = await page(lib);

    // Then
    expect(result.presentations).toMatchObject([
      {
        title: 'Edited by Zoe',
        slideCount: 3,
        updatedBy: { id: world.people.admin.id, displayName: 'Zoe Admin' },
      },
      { title: 'Editor gone', slideCount: 3, updatedBy: null },
    ]);
  });
});

describe('GET /presentations cursor', () => {
  it.each(['updated', 'created', 'title'])(
    'with sort=%s returns a cursor of at most 80 characters that holds no title',
    async (sort) => {
      // Given
      const lib = await newLibrary(world);
      seedMany(lib, 51, (index) => ({
        id: lib.idOf(index + 1),
        title: `Quarterly review of everything ${index}`.padEnd(120, 'x'),
        updatedAt: BASE_TIME + index,
      }));

      // When
      const first = await page(lib, `sort=${sort}`);

      // Then
      expect(first.nextCursor).not.toBeNull();
      expect(first.nextCursor?.length).toBeLessThanOrEqual(80);
      expect(first.nextCursor).not.toMatch(/quarterly/i);
      const decoded = Buffer.from(first.nextCursor ?? '', 'base64url').toString('utf8');
      expect(decoded).not.toMatch(/quarterly/i);
    },
  );

  it('pages 51 long ligature titles by title with an accepted cursor', async () => {
    // Given
    const lib = await newLibrary(world);
    // 117 ligatures (each lengthens under NFKD) and 3 digits: 120 code points, different at the end.
    seedMany(lib, 51, (index) => ({
      id: lib.idOf(index + 1),
      title: `${'\uFB01'.repeat(117)}${String(index).padStart(3, '0')}`,
    }));

    // When
    const first = await page(lib, 'sort=title');
    const second = await page(lib, `sort=title&cursor=${first.nextCursor}`);

    // Then
    expect(first.presentations).toHaveLength(50);
    expect(first.nextCursor?.length).toBeLessThanOrEqual(80);
    expect(first.presentations.map((p) => p.title.slice(-3))).toEqual(
      Array.from({ length: 50 }, (_, index) => String(index).padStart(3, '0')),
    );
    expect(second.presentations.map((p) => p.title.slice(-3))).toEqual(['050']);
    expect(second.nextCursor).toBeNull();
  });

  async function titleCursorOfFirstPage(lib: Library): Promise<{ cursor: string; lastId: string }> {
    const first = await page(lib, 'sort=title');
    const lastId = first.presentations.at(-1)?.id;
    if (!first.nextCursor || !lastId) throw new Error('expected a second page');
    return { cursor: first.nextCursor, lastId };
  }

  it('with a sort=title cursor whose row was permanently deleted answers 400 with path cursor', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 51);
    const { cursor, lastId } = await titleCursorOfFirstPage(lib);
    world.h.sqlite.prepare('DELETE FROM presentations WHERE id = ?').run(lastId);

    // When
    const response = await callLibrary(lib, 'owner', 'GET', `?sort=title&cursor=${cursor}`);

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('validation_failed');
    expect(error.details?.map((d) => d.path)).toEqual(['cursor']);
  });

  it('with a sort=title cursor of another workspace answers 400 with path cursor', async () => {
    // Given
    const lib = await newLibrary(world);
    const other = await newLibrary(world);
    seedOrdered(lib, 51);
    const { cursor } = await titleCursorOfFirstPage(lib);

    // When
    const response = await callLibrary(other, 'owner', 'GET', `?sort=title&cursor=${cursor}`);

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details?.[0]?.path).toBe('cursor');
  });

  it('with a sort=title cursor whose row was renamed pages from its current search text', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 51);
    const { cursor, lastId } = await titleCursorOfFirstPage(lib);
    world.h.sqlite
      .prepare("UPDATE presentations SET title = 'p10x', title_search = 'p10x' WHERE id = ?")
      .run(lastId);

    // When
    const result = await page(lib, `sort=title&cursor=${cursor}`);

    // Then
    const expected = Array.from(
      { length: 51 },
      (_, index) => `p${String(index).padStart(2, '0')}`,
    ).filter((title) => title > 'p10x' && title !== 'p49');
    expect(titlesOf(result)).toEqual(expected);
  });

  it('with a sort=title cursor whose row was archived and restored still pages after it', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 51);
    const { cursor, lastId } = await titleCursorOfFirstPage(lib);

    // When
    const archive = await callLibrary(lib, 'owner', 'POST', `/${lastId}/archive`);
    const whileArchived = await page(lib, `sort=title&cursor=${cursor}`);
    const restore = await callLibrary(lib, 'owner', 'POST', `/${lastId}/restore`);
    const afterRestore = await page(lib, `sort=title&cursor=${cursor}`);

    // Then
    expect([archive.status, restore.status]).toEqual([200, 200]);
    expect(titlesOf(whileArchived)).toEqual(['p50']);
    expect(titlesOf(afterRestore)).toEqual(['p50']);
    expect(presentationRow(lib, lastId)?.archived_at).toBeNull();
  });

  it('with a sort=updated cursor returns the last row on the second page', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 51);
    const first = await page(lib);

    // When
    const second = await page(lib, `cursor=${first.nextCursor}`);

    // Then
    expect(titlesOf(second)).toEqual(['p00']);
  });
});

describe('GET /presentations invalid query', () => {
  const longQuery = 'a'.repeat(121);
  const cases: { label: string; query: string; leak?: string }[] = [
    { label: 'an unknown parameter', query: 'foo=1', leak: 'foo' },
    { label: 'sort=size', query: 'sort=size', leak: 'size' },
    { label: 'archived=yes', query: 'archived=yes', leak: 'yes' },
    { label: 'a q of 121 code points', query: `q=${longQuery}`, leak: longQuery },
    { label: 'a malformed cursor', query: 'cursor=%21%21%21', leak: '!!!' },
    { label: 'a cursor of 201 characters', query: `cursor=${'b'.repeat(201)}`, leak: 'bbbbbbbbbb' },
    {
      label: 'a cursor with an id that is not a uuid',
      query: `cursor=${Buffer.from('u.1700000000000.not-a-uuid').toString('base64url')}`,
      leak: 'not-a-uuid',
    },
  ];

  it.each(cases)(
    '$label answers 400 validation_failed without echoing the input',
    async ({ query, leak }) => {
      // Given
      const lib = await newLibrary(world);

      // When
      const response = await callLibrary(lib, 'owner', 'GET', `?${query}`);

      // Then
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('validation_failed');
      expect(JSON.stringify(error)).not.toContain(leak ?? '\u0000');
    },
  );

  it('a cursor issued for another sort answers 400 with path cursor', async () => {
    // Given
    const lib = await newLibrary(world);
    seedOrdered(lib, 51);
    const updated = await page(lib, 'sort=updated');

    // When
    const response = await callLibrary(
      lib,
      'owner',
      'GET',
      `?sort=title&cursor=${updated.nextCursor}`,
    );

    // Then
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details?.[0]?.path).toBe('cursor');
  });
});

describe('GET /presentations search', () => {
  const titles = ['Café quiz', '100% fun', '1000 fun', 'a_b', 'axb'];

  it.each([
    ['cafe', 'Café quiz'],
    ['CAFÉ', 'Café quiz'],
    ['afé q', 'Café quiz'],
    ['100%', '100% fun'],
    ['a_b', 'a_b'],
  ])('q=%s returns only "%s"', async (q, expected) => {
    // Given
    const lib = await newLibrary(world);
    titles.forEach((title, index) => seedPresentation(lib, { id: lib.idOf(index + 1), title }));

    // When
    const result = await page(lib, `q=${encodeURIComponent(q)}`);

    // Then
    expect(titlesOf(result)).toEqual([expected]);
  });

  it('matches anywhere in the title', async () => {
    // Given
    const lib = await newLibrary(world);
    seedPresentation(lib, { title: 'The Grand Finale' });
    seedPresentation(lib, { title: 'Other' });

    // When
    const result = await page(lib, 'q=nd%20fin');

    // Then
    expect(titlesOf(result)).toEqual(['The Grand Finale']);
  });

  it('escapes a backslash', async () => {
    // Given
    const lib = await newLibrary(world);
    seedPresentation(lib, { id: lib.idOf(1), title: 'a\\b' });
    seedPresentation(lib, { id: lib.idOf(2), title: 'ab' });

    // When
    const result = await page(lib, `q=${encodeURIComponent('a\\b')}`);

    // Then
    expect(titlesOf(result)).toEqual(['a\\b']);
  });

  it.each(['q=', 'q=%20%20%20'])('with "%s" does not filter', async (query) => {
    // Given
    const lib = await newLibrary(world);
    titles.forEach((title, index) => seedPresentation(lib, { id: lib.idOf(index + 1), title }));

    // When
    const result = await page(lib, query);

    // Then
    expect(result.presentations).toHaveLength(5);
  });

  it.each(['', 'sort=title'])('pages within the filtered results (%s)', async (sort) => {
    // Given
    const lib = await newLibrary(world);
    seedMany(lib, 65, (index) => ({
      id: lib.idOf(index + 1),
      title: index < 55 ? `Quiz night ${index}` : `Other ${index}`,
    }));

    // When
    const pages = await allPages(lib, ['q=quiz', sort].filter(Boolean).join('&'));

    // Then
    expect(pages.map((p) => p.presentations.length)).toEqual([50, 5]);
    expect(pages.flatMap(titlesOf).every((title) => title.startsWith('Quiz'))).toBe(true);
    expect(new Set(pages.flatMap((p) => p.presentations.map((item) => item.id))).size).toBe(55);
  });

  it('only searches the active presentations of the workspace', async () => {
    // Given
    const lib = await newLibrary(world);
    const other = await newLibrary(world);
    seedPresentation(lib, { title: 'Quiz active' });
    seedPresentation(lib, { title: 'Quiz archived', archivedAt: ARCHIVED_AT });
    seedPresentation(other, { title: 'Quiz elsewhere' });

    // When
    const result = await page(lib, 'q=quiz');

    // Then
    expect(titlesOf(result)).toEqual(['Quiz active']);
  });
});
