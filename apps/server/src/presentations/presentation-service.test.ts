import {
  LIBRARY_PAGE_SIZE,
  MAX_PRESENTATIONS_PER_WORKSPACE,
  listPresentationsQuery,
  presentationDetailResponse,
  presentationListResponse,
  presentationSummaryResponse,
  type ListPresentationsQuery,
} from '@synapse/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  NotArchivedError,
  PresentationLimitReachedError,
  PresentationNotFoundError,
  ValidationError,
  VersionConflictError,
} from '../errors.js';
import { decodeCursor, encodeCursor } from './library-cursor.js';
import {
  ADA,
  AT,
  GRACE,
  OTHER_WORKSPACE_ID,
  WORKSPACE_ID,
  countOf,
  createPresentationFixture,
  rowOf,
  seedPresentation,
  type PresentationFixture,
} from './presentation-test-support.js';
import { toTitleSearch } from './presentation-text.js';

let fixture: PresentationFixture;

const idOf = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const query = (raw: Record<string, string> = {}): ListPresentationsQuery =>
  listPresentationsQuery.parse(raw);

const list = (raw: Record<string, string> = {}) => fixture.service.list(WORKSPACE_ID, query(raw));

function seedTitled(
  n: number,
  title: string,
  extra: { updatedAt?: number; createdAt?: number } = {},
) {
  seedPresentation(fixture.sqlite, {
    id: idOf(n),
    title,
    titleSearch: toTitleSearch(title),
    ...extra,
  });
}

const INVALID_CURSOR_DETAILS = [{ path: 'cursor', message: 'Cursor is invalid.' }];

function thrownDetails(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return (error as ValidationError).details;
  }
  return undefined;
}

beforeEach(() => {
  fixture = createPresentationFixture();
});

describe('create', () => {
  it('trims nothing itself but stores the title, one default content slide and the caller', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');

    expect(presentationDetailResponse.safeParse({ presentation: created }).success).toBe(true);
    expect(created).toMatchObject({
      title: 'Quiz',
      version: 1,
      archivedAt: null,
      slideCount: 1,
      updatedBy: { id: ADA, displayName: 'Ada' },
    });
    expect(created.slides).toHaveLength(1);
    expect(created.slides[0]).toMatchObject({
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

  it('uses the default title when none is given', () => {
    expect(fixture.service.create(WORKSPACE_ID, { id: ADA }, undefined).title).toBe(
      'Untitled presentation',
    );
  });

  it('writes the presentation and slide rows as specified', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Café Quiz');

    const presentation = rowOf<Record<string, unknown>>(
      fixture.sqlite,
      'SELECT * FROM presentations WHERE id = ?',
      created.id,
    );
    const slide = rowOf<Record<string, unknown>>(
      fixture.sqlite,
      'SELECT * FROM slides WHERE presentation_id = ?',
      created.id,
    );
    expect(presentation).toMatchObject({
      workspace_id: WORKSPACE_ID,
      title: 'Café Quiz',
      title_search: 'cafe quiz',
      settings: '{}',
      version: 1,
      created_by: ADA,
      updated_by: ADA,
      archived_at: null,
    });
    expect(presentation['created_at']).toBe(presentation['updated_at']);
    expect(slide).toMatchObject({
      position: 0,
      type: 'content',
      config: '{"title":"","body":""}',
      config_version: 1,
      ready: 0,
      notes: '',
      image_id: null,
      image_alt: '',
      image_decorative: 0,
      created_at: presentation['created_at'],
      updated_at: presentation['created_at'],
    });
  });

  it('stores a ready flag that equals the ready in the response', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');

    const stored = rowOf<{ ready: number }>(fixture.sqlite, 'SELECT ready FROM slides');
    expect(Boolean(stored.ready)).toBe(created.slides[0]?.ready);
  });

  it('creates the 1,000th presentation, counting archived ones', () => {
    for (let n = 1; n < MAX_PRESENTATIONS_PER_WORKSPACE; n += 1) {
      seedPresentation(fixture.sqlite, {
        id: idOf(n),
        title: `P${n}`,
        titleSearch: `p${n}`,
        archivedAt: n % 2 === 0 ? AT : null,
      });
    }

    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Last');

    expect(created.title).toBe('Last');
    expect(countOf(fixture.sqlite, 'presentations', 'workspace_id = ?', WORKSPACE_ID)).toBe(
      MAX_PRESENTATIONS_PER_WORKSPACE,
    );
  });

  it('refuses the 1,001st presentation and adds no row', () => {
    for (let n = 1; n <= MAX_PRESENTATIONS_PER_WORKSPACE; n += 1) {
      seedPresentation(fixture.sqlite, { id: idOf(n), title: `P${n}`, titleSearch: `p${n}` });
    }

    expect(() => fixture.service.create(WORKSPACE_ID, { id: ADA }, 'One more')).toThrow(
      PresentationLimitReachedError,
    );
    expect(countOf(fixture.sqlite, 'presentations')).toBe(MAX_PRESENTATIONS_PER_WORKSPACE);
    expect(countOf(fixture.sqlite, 'slides')).toBe(0);
  });

  it('does not count the presentations of another workspace', () => {
    for (let n = 1; n <= MAX_PRESENTATIONS_PER_WORKSPACE; n += 1) {
      seedPresentation(fixture.sqlite, {
        id: idOf(n),
        workspaceId: OTHER_WORKSPACE_ID,
        title: `P${n}`,
        titleSearch: `p${n}`,
      });
    }

    expect(fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Mine').title).toBe('Mine');
  });
});

describe('get', () => {
  it('returns slides ordered by position', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    fixture.sqlite
      .prepare(
        `INSERT INTO slides (id, presentation_id, position, type, config, config_version, ready, created_at, updated_at)
         VALUES ('30000000-0000-4000-8000-000000000001', ?, 1, 'content', '{"title":"B","body":""}', 1, 1, ?, ?),
                ('30000000-0000-4000-8000-000000000000', ?, 0, 'content', '{"title":"A","body":""}', 1, 1, ?, ?)`,
      )
      .run(created.id, AT, AT, created.id, AT, AT);
    fixture.sqlite.prepare('DELETE FROM slides WHERE id = ?').run(created.slides[0]?.id);

    const detail = fixture.service.get(WORKSPACE_ID, created.id);

    expect(detail.slides.map((slide) => slide.position)).toEqual([0, 1]);
    expect(detail.slideCount).toBe(2);
  });

  it('migrates nothing into the database when reading', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    const before = rowOf<{ config: string }>(fixture.sqlite, 'SELECT config FROM slides').config;

    fixture.service.get(WORKSPACE_ID, created.id);

    expect(rowOf<{ config: string }>(fixture.sqlite, 'SELECT config FROM slides').config).toBe(
      before,
    );
  });

  it('returns an archived presentation with its archivedAt', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    fixture.service.archive(WORKSPACE_ID, { id: ADA }, created.id);

    expect(fixture.service.get(WORKSPACE_ID, created.id).archivedAt).not.toBeNull();
  });

  it.each(['unknown', 'abc', '20000000-0000-4000-8000-0000000000ff'])(
    'answers presentation_not_found for the id %s',
    (id) => {
      expect(() => fixture.service.get(WORKSPACE_ID, id)).toThrow(PresentationNotFoundError);
    },
  );

  it('answers presentation_not_found for a presentation of another workspace', () => {
    const created = fixture.service.create(OTHER_WORKSPACE_ID, { id: ADA }, 'Theirs');

    expect(() => fixture.service.get(WORKSPACE_ID, created.id)).toThrow(PresentationNotFoundError);
  });
});

describe('list', () => {
  it('returns an empty library as no presentations and no cursor', () => {
    expect(list()).toEqual({ presentations: [], nextCursor: null });
  });

  it('pages 60 presentations as 50 and 10 without repeats or gaps', () => {
    for (let n = 1; n <= 60; n += 1) seedTitled(n, `Title ${n}`, { updatedAt: AT + n });

    const first = list();
    const second = list({ cursor: first.nextCursor ?? '' });

    expect(first.presentations).toHaveLength(LIBRARY_PAGE_SIZE);
    expect(first.nextCursor).not.toBeNull();
    expect(second.presentations).toHaveLength(10);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.presentations, ...second.presentations].map((item) => item.id);
    expect(new Set(ids).size).toBe(60);
    expect(ids[0]).toBe(idOf(60));
    expect(ids.at(-1)).toBe(idOf(1));
    expect(presentationListResponse.safeParse(first).success).toBe(true);
  });

  it('gives no cursor for exactly one page', () => {
    for (let n = 1; n <= LIBRARY_PAGE_SIZE; n += 1) seedTitled(n, `T${n}`);

    const page = list();

    expect(page.presentations).toHaveLength(LIBRARY_PAGE_SIZE);
    expect(page.nextCursor).toBeNull();
  });

  it('orders by updatedAt newest first with ties broken by id', () => {
    seedTitled(1, 'A', { updatedAt: AT });
    seedTitled(2, 'B', { updatedAt: AT });
    seedTitled(3, 'C', { updatedAt: AT + 5 });

    expect(list().presentations.map((item) => item.id)).toEqual([idOf(3), idOf(2), idOf(1)]);
  });

  it('orders by createdAt newest first when sort is created', () => {
    seedTitled(1, 'A', { createdAt: AT + 3 });
    seedTitled(2, 'B', { createdAt: AT + 9 });
    seedTitled(3, 'C', { createdAt: AT + 3 });

    expect(list({ sort: 'created' }).presentations.map((item) => item.id)).toEqual([
      idOf(2),
      idOf(3),
      idOf(1),
    ]);
  });

  it('orders by title search so an accented title sorts with its plain form', () => {
    seedTitled(1, 'Zebra');
    seedTitled(2, 'Éclair');
    seedTitled(3, 'eclair');
    seedTitled(4, 'Apple');

    expect(list({ sort: 'title' }).presentations.map((item) => item.id)).toEqual([
      idOf(4),
      idOf(2),
      idOf(3),
      idOf(1),
    ]);
  });

  it.each(['updated', 'created', 'title'])(
    'pages stably with equal keys when sort is %s',
    (sort) => {
      for (let n = 1; n <= 60; n += 1) seedTitled(n, 'Same');

      const first = list({ sort });
      const second = list({ sort, cursor: first.nextCursor ?? '' });

      const ids = [...first.presentations, ...second.presentations].map((item) => item.id);
      expect(new Set(ids).size).toBe(60);
      expect(second.presentations).toHaveLength(10);
    },
  );

  it('lists only active presentations by default and only archived ones with archived=true', () => {
    seedTitled(1, 'Active');
    seedPresentation(fixture.sqlite, {
      id: idOf(2),
      title: 'Old',
      titleSearch: 'old',
      archivedAt: AT,
    });

    expect(list().presentations.map((item) => item.id)).toEqual([idOf(1)]);
    expect(list({ archived: 'false' }).presentations.map((item) => item.id)).toEqual([idOf(1)]);
    const archived = list({ archived: 'true' }).presentations;
    expect(archived.map((item) => item.id)).toEqual([idOf(2)]);
    expect(archived[0]?.archivedAt).toBe(new Date(AT).toISOString());
  });

  it('does not list the presentations of another workspace', () => {
    seedPresentation(fixture.sqlite, {
      id: idOf(1),
      workspaceId: OTHER_WORKSPACE_ID,
      title: 'Theirs',
      titleSearch: 'theirs',
    });

    expect(list().presentations).toEqual([]);
  });

  it('summarises slide count and a null editor when the user was deleted', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: GRACE }, 'Quiz');
    fixture.sqlite.prepare('UPDATE presentations SET updated_by = NULL').run();

    const [summary] = list().presentations;

    expect(summary).toMatchObject({ id: created.id, slideCount: 1, updatedBy: null });
  });

  it('summarises the last editor as id and display name', () => {
    fixture.service.create(WORKSPACE_ID, { id: GRACE }, 'Quiz');

    expect(list().presentations[0]?.updatedBy).toEqual({ id: GRACE, displayName: 'Grace' });
  });

  it('keeps a cursor at most 80 characters for 120 code point titles with ligatures', () => {
    for (let n = 1; n <= 51; n += 1) {
      seedTitled(n, `${'ﬁ'.repeat(115)}${String(n).padStart(5, '0')}`);
    }

    const first = list({ sort: 'title' });
    const second = list({ sort: 'title', cursor: first.nextCursor ?? '' });

    expect(first.presentations).toHaveLength(50);
    expect((first.nextCursor ?? '').length).toBeLessThanOrEqual(80);
    expect(second.presentations).toHaveLength(1);
  });

  it('refuses a title cursor whose row was deleted, with the cursor path', () => {
    const cursor = encodeCursor({ sort: 'title', id: idOf(99) });

    expect(() => list({ sort: 'title', cursor })).toThrow(ValidationError);
    expect(thrownDetails(() => list({ sort: 'title', cursor }))).toEqual(INVALID_CURSOR_DETAILS);
  });

  it('refuses a title cursor whose row belongs to another workspace', () => {
    seedPresentation(fixture.sqlite, {
      id: idOf(5),
      workspaceId: OTHER_WORKSPACE_ID,
      title: 'Theirs',
      titleSearch: 'theirs',
    });
    const cursor = encodeCursor({ sort: 'title', id: idOf(5) });

    expect(() => list({ sort: 'title', cursor })).toThrow(ValidationError);
    expect(thrownDetails(() => list({ sort: 'title', cursor }))).toEqual(INVALID_CURSOR_DETAILS);
  });

  it('pages by createdAt, not updatedAt, when sort is created', () => {
    for (let n = 1; n <= 60; n += 1) {
      seedTitled(n, `T${n}`, { createdAt: AT + n, updatedAt: AT + 100 - n });
    }

    const first = list({ sort: 'created' });
    const second = list({ sort: 'created', cursor: first.nextCursor ?? '' });

    expect(decodeCursor(first.nextCursor ?? '', 'created')).toEqual({
      sort: 'created',
      at: AT + 11,
      id: idOf(11),
    });
    const expectedSecond = Array.from({ length: 10 }, (_, i) => idOf(10 - i));
    expect(second.presentations.map((item) => item.id)).toEqual(expectedSecond);
    const ids = [...first.presentations, ...second.presentations].map((item) => item.id);
    expect(new Set(ids).size).toBe(60);
  });

  it('pages from the current title search of a renamed or archived cursor row', () => {
    seedTitled(1, 'Apple');
    seedTitled(2, 'Banana');
    seedTitled(3, 'Cherry');
    const cursor = encodeCursor({ sort: 'title', id: idOf(1) });
    fixture.sqlite
      .prepare("UPDATE presentations SET title_search = 'banana2', archived_at = ? WHERE id = ?")
      .run(AT, idOf(1));

    const page = list({ sort: 'title', cursor });

    expect(page.presentations.map((item) => item.id)).toEqual([idOf(3)]);
  });

  it('refuses a cursor issued for another sort', () => {
    const cursor = list().nextCursor ?? encodeCursor({ sort: 'updated', at: AT, id: idOf(1) });

    expect(() => list({ sort: 'title', cursor })).toThrow(ValidationError);
  });

  it('puts only the sort, timestamp and id into the cursor, never a title', () => {
    for (let n = 1; n <= 51; n += 1) seedTitled(n, `Secret title ${n}`, { updatedAt: AT + n });

    const cursor = list().nextCursor ?? '';

    expect(decodeCursor(cursor, 'updated')).toEqual({ sort: 'updated', at: AT + 2, id: idOf(2) });
    expect(Buffer.from(cursor, 'base64url').toString()).not.toContain('Secret');
  });
});

describe('list search', () => {
  beforeEach(() => {
    seedTitled(1, 'Café quiz');
    seedTitled(2, '100% fun');
    seedTitled(3, '1000 fun');
    seedTitled(4, 'a_b');
    seedTitled(5, 'axb');
    seedTitled(6, 'back\\slash');
  });

  const found = (q: string) =>
    list({ q, sort: 'title' })
      .presentations.map((item) => item.title)
      .sort();

  it.each(['cafe', 'CAFÉ', 'afé q'])('finds only Café quiz for %s', (q) => {
    expect(found(q)).toEqual(['Café quiz']);
  });

  it('treats a percent sign literally', () => {
    expect(found('100%')).toEqual(['100% fun']);
  });

  it('treats an underscore literally', () => {
    expect(found('a_b')).toEqual(['a_b']);
  });

  it('treats a backslash literally', () => {
    expect(found('k\\s')).toEqual(['back\\slash']);
  });

  it('matches anywhere in the title', () => {
    expect(found('uiz')).toEqual(['Café quiz']);
  });

  it('does not filter for a blank query', () => {
    expect(list({ q: '   ' }).presentations).toHaveLength(6);
  });

  it('pages within the filtered results', () => {
    for (let n = 10; n < 65; n += 1) seedTitled(n, `Quiz ${n}`, { updatedAt: AT + n });

    const first = list({ q: 'quiz' });
    const second = list({ q: 'quiz', cursor: first.nextCursor ?? '' });

    expect(first.presentations).toHaveLength(50);
    expect(second.presentations).toHaveLength(6);
    expect(second.nextCursor).toBeNull();
  });
});

describe('rename', () => {
  it('renames with the current version and bumps it', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');

    const renamed = fixture.service.rename(WORKSPACE_ID, { id: GRACE }, created.id, 1, 'New');

    expect(presentationSummaryResponse.safeParse({ presentation: renamed }).success).toBe(true);
    expect(renamed).toMatchObject({
      title: 'New',
      version: 2,
      updatedBy: { id: GRACE, displayName: 'Grace' },
    });
    expect(renamed.updatedAt > created.updatedAt).toBe(true);
    expect(list({ q: 'new' }).presentations.map((item) => item.id)).toEqual([created.id]);
  });

  it('answers version_conflict for a stale version and changes nothing', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    fixture.service.rename(WORKSPACE_ID, { id: ADA }, created.id, 1, 'Two');

    expect(() =>
      fixture.service.rename(WORKSPACE_ID, { id: GRACE }, created.id, 1, 'Three'),
    ).toThrow(VersionConflictError);
    expect(fixture.service.get(WORKSPACE_ID, created.id)).toMatchObject({
      title: 'Two',
      version: 2,
    });
  });

  it('lets only one of two renames with the same version win', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    const attempt = (title: string) => {
      try {
        fixture.service.rename(WORKSPACE_ID, { id: ADA }, created.id, 1, title);
        return 'ok';
      } catch (error) {
        return error instanceof VersionConflictError ? 'conflict' : 'other';
      }
    };

    expect([attempt('A'), attempt('B')]).toEqual(['ok', 'conflict']);
  });

  it('answers presentation_not_found for an unknown or foreign presentation', () => {
    const foreign = fixture.service.create(OTHER_WORKSPACE_ID, { id: ADA }, 'Theirs');

    expect(() => fixture.service.rename(WORKSPACE_ID, { id: ADA }, 'nope', 1, 'X')).toThrow(
      PresentationNotFoundError,
    );
    expect(() => fixture.service.rename(WORKSPACE_ID, { id: ADA }, foreign.id, 1, 'X')).toThrow(
      PresentationNotFoundError,
    );
    expect(fixture.service.get(OTHER_WORKSPACE_ID, foreign.id).title).toBe('Theirs');
  });
});

describe('archive and restore', () => {
  it('archives an active presentation and bumps the version', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');

    const archived = fixture.service.archive(WORKSPACE_ID, { id: GRACE }, created.id);

    expect(archived.version).toBe(2);
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.updatedBy?.id).toBe(GRACE);
    expect(archived.updatedAt > created.updatedAt).toBe(true);
    expect(list().presentations).toEqual([]);
    expect(list({ archived: 'true' }).presentations).toHaveLength(1);
  });

  it('restores an archived presentation with a null archivedAt and the version up by one', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    fixture.service.archive(WORKSPACE_ID, { id: ADA }, created.id);

    const restored = fixture.service.restore(WORKSPACE_ID, { id: ADA }, created.id);

    expect(restored).toMatchObject({ archivedAt: null, version: 3 });
  });

  it('returns the unchanged summary when archiving an archived presentation', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    const first = fixture.service.archive(WORKSPACE_ID, { id: ADA }, created.id);

    const second = fixture.service.archive(WORKSPACE_ID, { id: GRACE }, created.id);

    expect(second).toEqual(first);
  });

  it('returns the unchanged summary when restoring an active presentation', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');

    const restored = fixture.service.restore(WORKSPACE_ID, { id: GRACE }, created.id);

    expect(restored).toEqual(list().presentations[0]);
    expect(restored).toMatchObject({
      version: 1,
      updatedAt: created.updatedAt,
      archivedAt: null,
      updatedBy: { id: ADA, displayName: 'Ada' },
    });
  });

  it('answers presentation_not_found for a foreign presentation and leaves it unchanged', () => {
    const foreign = fixture.service.create(OTHER_WORKSPACE_ID, { id: ADA }, 'Theirs');
    const archivedForeign = fixture.service.create(OTHER_WORKSPACE_ID, { id: ADA }, 'Gone');
    fixture.service.archive(OTHER_WORKSPACE_ID, { id: ADA }, archivedForeign.id);
    const before = fixture.service.get(OTHER_WORKSPACE_ID, foreign.id);
    const beforeArchived = fixture.service.get(OTHER_WORKSPACE_ID, archivedForeign.id);

    expect(() => fixture.service.archive(WORKSPACE_ID, { id: GRACE }, foreign.id)).toThrow(
      PresentationNotFoundError,
    );
    expect(() => fixture.service.restore(WORKSPACE_ID, { id: GRACE }, archivedForeign.id)).toThrow(
      PresentationNotFoundError,
    );
    expect(fixture.service.get(OTHER_WORKSPACE_ID, foreign.id)).toEqual(before);
    expect(fixture.service.get(OTHER_WORKSPACE_ID, archivedForeign.id)).toEqual(beforeArchived);
  });

  it('makes a held version stale', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    fixture.service.archive(WORKSPACE_ID, { id: GRACE }, created.id);

    expect(() => fixture.service.rename(WORKSPACE_ID, { id: ADA }, created.id, 1, 'X')).toThrow(
      VersionConflictError,
    );
  });

  it('answers presentation_not_found for an unknown id', () => {
    expect(() => fixture.service.archive(WORKSPACE_ID, { id: ADA }, 'nope')).toThrow(
      PresentationNotFoundError,
    );
    expect(() => fixture.service.restore(WORKSPACE_ID, { id: ADA }, 'nope')).toThrow(
      PresentationNotFoundError,
    );
  });
});

describe('remove', () => {
  it('refuses to delete an active presentation', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');

    expect(() => fixture.service.remove(WORKSPACE_ID, created.id)).toThrow(NotArchivedError);
    expect(countOf(fixture.sqlite, 'presentations')).toBe(1);
  });

  it('deletes an archived presentation and its slides only', () => {
    const doomed = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Doomed');
    const kept = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Kept');
    fixture.service.archive(WORKSPACE_ID, { id: ADA }, doomed.id);

    fixture.service.remove(WORKSPACE_ID, doomed.id);

    expect(countOf(fixture.sqlite, 'presentations')).toBe(1);
    expect(countOf(fixture.sqlite, 'slides')).toBe(1);
    expect(fixture.service.get(WORKSPACE_ID, kept.id).title).toBe('Kept');
    expect(() => fixture.service.get(WORKSPACE_ID, doomed.id)).toThrow(PresentationNotFoundError);
  });

  it('answers presentation_not_found, not not_archived, for an unknown id and for a repeat', () => {
    const created = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    fixture.service.archive(WORKSPACE_ID, { id: ADA }, created.id);
    fixture.service.remove(WORKSPACE_ID, created.id);

    expect(() => fixture.service.remove(WORKSPACE_ID, created.id)).toThrow(
      PresentationNotFoundError,
    );
    expect(() => fixture.service.remove(WORKSPACE_ID, 'nope')).toThrow(PresentationNotFoundError);
  });

  it('does not delete a presentation of another workspace', () => {
    const foreign = fixture.service.create(OTHER_WORKSPACE_ID, { id: ADA }, 'Theirs');
    fixture.service.archive(OTHER_WORKSPACE_ID, { id: ADA }, foreign.id);

    expect(() => fixture.service.remove(WORKSPACE_ID, foreign.id)).toThrow(
      PresentationNotFoundError,
    );
    expect(countOf(fixture.sqlite, 'presentations')).toBe(1);
  });
});
