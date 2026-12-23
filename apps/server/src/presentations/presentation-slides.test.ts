import {
  MAX_SLIDES_PER_PRESENTATION,
  UnknownSlideTypeError,
  createSlideRegistry,
  defineSlideType,
  slideMutationResponse,
  updateSlideRequest,
  versionResponse,
} from '@synapse/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ImageNotFoundError,
  PresentationNotFoundError,
  SlideLimitReachedError,
  SlideNotFoundError,
  UnknownSlideTypeRequestError,
  ValidationError,
  VersionConflictError,
} from '../errors.js';
import {
  ADA,
  GRACE,
  OTHER_WORKSPACE_ID,
  WORKSPACE_ID,
  countOf,
  createPresentationFixture,
  rowOf,
  type PresentationFixture,
} from './presentation-test-support.js';
import { PresentationService } from './presentation-service.js';

let fixture: PresentationFixture;
let presentationId: string;
let firstSlideId: string;

const IMAGE_ID = '3000000a-0000-4000-8000-00000000000a';
const LETTER_SLIDE_ID = '4000000a-0000-4000-8000-00000000000b';
const OTHER_IMAGE_ID = '30000000-0000-4000-8000-000000000002';

const ada = { id: ADA };
const grace = { id: GRACE };

function versionOf(): number {
  return rowOf<{ version: number }>(
    fixture.sqlite,
    'SELECT version FROM presentations WHERE id = ?',
    presentationId,
  ).version;
}

function order(): string[] {
  return (
    fixture.sqlite
      .prepare('SELECT id FROM slides WHERE presentation_id = ? ORDER BY position')
      .all(presentationId) as { id: string }[]
  ).map((row) => row.id);
}

function positions(): number[] {
  return (
    fixture.sqlite
      .prepare('SELECT position FROM slides WHERE presentation_id = ? ORDER BY position')
      .all(presentationId) as { position: number }[]
  ).map((row) => row.position);
}

function storedSlide(id: string) {
  return rowOf<{
    config: string;
    config_version: number;
    ready: number;
    notes: string;
    image_id: string | null;
    image_alt: string;
    image_decorative: number;
    updated_at: number;
  }>(fixture.sqlite, 'SELECT * FROM slides WHERE id = ?', id);
}

/** Adds a slide at the end with the current version; returns its id. */
function add(position?: number): string {
  const { slide } = fixture.service.addSlide(
    WORKSPACE_ID,
    ada,
    presentationId,
    versionOf(),
    position === undefined ? { type: 'content' } : { type: 'content', position },
  );
  return slide.id;
}

function seedImage(id: string, workspaceId = WORKSPACE_ID, width = 640, height = 480): void {
  fixture.sqlite
    .prepare(
      'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, ?, ?, 10, NULL, 1)',
    )
    .run(id, workspaceId, `sha-${id}`, width, height);
}

/** Gives a slide an id with hex letters, so that upper-casing it changes it. */
function withLetterId(id: string): string {
  fixture.sqlite.prepare('UPDATE slides SET id = ? WHERE id = ?').run(LETTER_SLIDE_ID, id);
  return LETTER_SLIDE_ID;
}

function failure(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

beforeEach(() => {
  fixture = createPresentationFixture();
  const created = fixture.service.create(WORKSPACE_ID, ada, 'Deck');
  presentationId = created.id;
  firstSlideId = created.slides[0]?.id ?? '';
});

describe('addSlide', () => {
  it('adds at the end with the default config, not ready, and bumps the version', () => {
    const result = fixture.service.addSlide(WORKSPACE_ID, grace, presentationId, 1, {
      type: 'content',
    });

    expect(slideMutationResponse.safeParse(result).success).toBe(true);
    expect(result.version).toBe(2);
    expect(result.slide).toMatchObject({
      position: 1,
      type: 'content',
      configVersion: 1,
      config: { title: '', body: '' },
      ready: false,
      issues: [{ path: 'title', code: 'title_or_body_required' }],
      notes: '',
      image: null,
    });
    expect(
      rowOf<{ updated_by: string }>(
        fixture.sqlite,
        'SELECT updated_by FROM presentations WHERE id = ?',
        presentationId,
      ).updated_by,
    ).toBe(GRACE);
  });

  it('stores config, config_version and ready as the response says', () => {
    const { slide } = fixture.service.addSlide(WORKSPACE_ID, ada, presentationId, 1, {
      type: 'content',
    });

    const stored = storedSlide(slide.id);
    expect({
      config: JSON.parse(stored.config),
      configVersion: stored.config_version,
      ready: stored.ready === 1,
    }).toEqual({ config: slide.config, configVersion: slide.configVersion, ready: slide.ready });
  });

  it('inserts in the middle and shifts later slides without gap or repeat', () => {
    const second = add();
    const third = add();

    const inserted = add(1);

    expect(order()).toEqual([firstSlideId, inserted, second, third]);
    expect(positions()).toEqual([0, 1, 2, 3]);
  });

  it('accepts a position equal to the slide count as the end', () => {
    const inserted = add(1);

    expect(order()).toEqual([firstSlideId, inserted]);
  });

  it('adds at position 0 to a presentation without slides', () => {
    fixture.service.deleteSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId);

    const result = fixture.service.addSlide(WORKSPACE_ID, ada, presentationId, 2, {
      type: 'content',
    });

    expect(result.slide.position).toBe(0);
  });

  it('refuses a position past the end with the position path and changes nothing', () => {
    const error = failure(() =>
      fixture.service.addSlide(WORKSPACE_ID, ada, presentationId, 1, {
        type: 'content',
        position: 2,
      }),
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).details).toEqual([
      { path: 'position', message: 'Position is past the end.' },
    ]);
    expect(versionOf()).toBe(1);
    expect(order()).toEqual([firstSlideId]);
  });

  it('refuses an unregistered type without naming it', () => {
    const error = failure(() =>
      fixture.service.addSlide(WORKSPACE_ID, ada, presentationId, 1, { type: 'quiz-choice' }),
    );

    expect(error).toBeInstanceOf(UnknownSlideTypeRequestError);
    expect((error as Error).message).toBe('Unknown slide type.');
    expect(versionOf()).toBe(1);
  });

  it('allows the 100th slide and refuses the 101st with nothing changed', () => {
    for (let i = 1; i < MAX_SLIDES_PER_PRESENTATION; i += 1) add();
    expect(positions()).toHaveLength(MAX_SLIDES_PER_PRESENTATION);
    const version = versionOf();

    const error = failure(() =>
      fixture.service.addSlide(WORKSPACE_ID, ada, presentationId, version, { type: 'content' }),
    );

    expect(error).toBeInstanceOf(SlideLimitReachedError);
    expect(versionOf()).toBe(version);
    expect(positions()).toHaveLength(MAX_SLIDES_PER_PRESENTATION);
  });

  it('refuses a stale version with the conflict meta and writes no slide', () => {
    const error = failure(() =>
      fixture.service.addSlide(WORKSPACE_ID, ada, presentationId, 7, { type: 'content' }),
    );

    expect(error).toBeInstanceOf(VersionConflictError);
    expect((error as VersionConflictError).details[0]?.meta).toMatchObject({ currentVersion: 1 });
    expect(order()).toEqual([firstSlideId]);
  });

  it('answers presentation_not_found for another workspace', () => {
    const error = failure(() =>
      fixture.service.addSlide(OTHER_WORKSPACE_ID, ada, presentationId, 1, { type: 'content' }),
    );

    expect(error).toBeInstanceOf(PresentationNotFoundError);
  });

  it('keeps an archived presentation archived', () => {
    fixture.service.archive(WORKSPACE_ID, ada, presentationId);

    fixture.service.addSlide(WORKSPACE_ID, ada, presentationId, versionOf(), { type: 'content' });

    expect(fixture.service.get(WORKSPACE_ID, presentationId).archivedAt).not.toBeNull();
  });
});

describe('assertSlideType', () => {
  it('passes a registered type', () => {
    expect(() => fixture.service.assertSlideType('content')).not.toThrow();
  });

  it('throws unknown_slide_type for an unregistered type', () => {
    expect(() => fixture.service.assertSlideType('quiz-choice')).toThrow(
      UnknownSlideTypeRequestError,
    );
  });
});

describe('updateSlide', () => {
  it('replaces the config as a whole, reports ready and leaves notes and image alone', () => {
    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      notes: 'keep',
    });

    const result = fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 2, firstSlideId, {
      config: { title: 'Hi', body: '' },
    });

    expect(slideMutationResponse.safeParse(result).success).toBe(true);
    expect(result.version).toBe(3);
    expect(result.slide).toMatchObject({
      config: { title: 'Hi', body: '' },
      ready: true,
      issues: [],
      notes: 'keep',
      image: null,
    });
    const stored = storedSlide(firstSlideId);
    expect(stored.ready).toBe(1);
    expect(JSON.parse(stored.config)).toEqual({ title: 'Hi', body: '' });
  });

  it('saves an incomplete config as not ready', () => {
    const result = fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      config: { title: '', body: '' },
    });

    expect(result.slide.ready).toBe(false);
    expect(storedSlide(firstSlideId).ready).toBe(0);
  });

  it('sets slides.updated_at to the request time', () => {
    const before = storedSlide(firstSlideId).updated_at;

    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, { notes: 'n' });

    expect(storedSlide(firstSlideId).updated_at).toBeGreaterThan(before);
  });

  it.each([
    ['a title over 150 code points', { title: 'a'.repeat(151), body: '' }, 'config.title'],
    ['a number title', { title: 5, body: '' }, 'config.title'],
    ['an unknown key', { title: '', body: '', extra: 'secret' }, 'config'],
    ['null', null, 'config'],
  ])('refuses %s with the prefixed path and changes nothing', (_name, config, path) => {
    const error = failure(() =>
      fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, { config }),
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).details.map((detail) => detail.path)).toEqual([path]);
    expect(JSON.stringify((error as ValidationError).details)).not.toContain('secret');
    expect(versionOf()).toBe(1);
  });

  it('answers slide_not_found for unknown, malformed and foreign slide ids', () => {
    const other = fixture.service.create(WORKSPACE_ID, ada, 'Other').slides[0]?.id ?? '';

    const errors = ['20000000-0000-4000-8000-000000000009', 'abc', other].map((id) =>
      failure(() =>
        fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, id, { notes: 'x' }),
      ),
    );

    expect(errors.every((error) => error instanceof SlideNotFoundError)).toBe(true);
    expect(versionOf()).toBe(1);
  });

  it('finds a slide whatever the casing of its id', () => {
    const id = withLetterId(firstSlideId);

    const result = fixture.service.updateSlide(
      WORKSPACE_ID,
      ada,
      presentationId,
      1,
      id.toUpperCase(),
      { notes: 'x' },
    );

    expect(result.slide.id).toBe(id);
  });

  it('sets an image of the workspace and needs alt text until it is given', () => {
    seedImage(IMAGE_ID);

    const result = fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      imageId: IMAGE_ID,
    });

    expect(result.slide.image).toEqual({
      id: IMAGE_ID,
      url: `/api/workspaces/${WORKSPACE_ID}/images/${IMAGE_ID}`,
      width: 640,
      height: 480,
      alt: '',
      decorative: false,
    });
    expect(result.slide.issues).toContainEqual({ path: 'imageAlt', code: 'image_alt_required' });
    expect(result.slide.ready).toBe(false);
    expect(storedSlide(firstSlideId).ready).toBe(0);
  });

  it('stores ready true when the content is complete and the alt text is set', () => {
    seedImage(IMAGE_ID);

    const request = updateSlideRequest.parse({
      config: { title: 'Hi', body: '' },
      imageId: IMAGE_ID,
      imageAlt: '  A cat  ',
    });

    const result = fixture.service.updateSlide(
      WORKSPACE_ID,
      ada,
      presentationId,
      1,
      firstSlideId,
      request,
    );

    expect(result.slide.ready).toBe(true);
    expect(result.slide.image?.alt).toBe('A cat');
    expect(storedSlide(firstSlideId).ready).toBe(1);
  });

  it('removes the alt issue for a decorative image', () => {
    seedImage(IMAGE_ID);

    const result = fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      config: { title: 'Hi', body: '' },
      imageId: IMAGE_ID,
      imageDecorative: true,
    });

    expect(result.slide.issues).toEqual([]);
  });

  it('refuses an image of another workspace or an unknown one', () => {
    seedImage(OTHER_IMAGE_ID, OTHER_WORKSPACE_ID);

    const errors = [OTHER_IMAGE_ID, IMAGE_ID].map((imageId) =>
      failure(() =>
        fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
          imageId,
        }),
      ),
    );

    expect(errors.every((error) => error instanceof ImageNotFoundError)).toBe(true);
    expect(versionOf()).toBe(1);
  });

  it('resets alt and decorative when the image id changes to null', () => {
    seedImage(IMAGE_ID);
    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      imageId: IMAGE_ID,
      imageAlt: 'Cat',
      imageDecorative: true,
    });

    const result = fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 2, firstSlideId, {
      imageId: null,
    });

    const stored = storedSlide(firstSlideId);
    expect(result.slide.image).toBeNull();
    expect([stored.image_id, stored.image_alt, stored.image_decorative]).toEqual([null, '', 0]);
    expect(countOf(fixture.sqlite, 'images', 'id = ?', IMAGE_ID)).toBe(1);
  });

  it('resets alt and decorative when the image changes to another, independently', () => {
    seedImage(IMAGE_ID);
    seedImage(OTHER_IMAGE_ID);
    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      imageId: IMAGE_ID,
      imageAlt: 'Cat',
      imageDecorative: true,
    });

    const result = fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 2, firstSlideId, {
      imageId: OTHER_IMAGE_ID,
      imageAlt: 'Dog',
    });

    expect(result.slide.image).toMatchObject({ id: OTHER_IMAGE_ID, alt: 'Dog', decorative: false });
  });

  it('keeps alt and decorative when the same image id is sent again, whatever its casing', () => {
    seedImage(IMAGE_ID);
    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      imageId: IMAGE_ID,
      imageAlt: 'Cat',
      imageDecorative: true,
    });

    const result = fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 2, firstSlideId, {
      imageId: IMAGE_ID.toUpperCase(),
    });

    expect(result.slide.image).toMatchObject({ alt: 'Cat', decorative: true });
  });

  it('stores alt and decorative without an image and keeps image null', () => {
    const result = fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      imageAlt: 'Orphan',
      imageDecorative: true,
    });

    const stored = storedSlide(firstSlideId);
    expect(result.slide.image).toBeNull();
    expect([stored.image_alt, stored.image_decorative]).toEqual(['Orphan', 1]);
  });

  it('re-parses the stored config when the body has none and migrates an older version', () => {
    const registry = createSlideRegistry([
      defineSlideType({
        type: 'note',
        configVersion: 2,
        draftConfig: z.strictObject({ text: z.string() }),
        config: z.strictObject({ text: z.string() }),
        defaultConfig: () => ({ text: '' }),
        migrateConfig: (_from, config) => ({ text: (config as { old: string }).old }),
        response: null,
      }),
    ]);
    const service = new PresentationService(fixture.repository, { registry });
    fixture.sqlite
      .prepare('UPDATE slides SET type = \'note\', config = \'{"old":"hello"}\' WHERE id = ?')
      .run(firstSlideId);

    const result = service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      notes: 'n',
    });

    const stored = storedSlide(firstSlideId);
    expect(result.slide).toMatchObject({ configVersion: 2, config: { text: 'hello' } });
    expect([stored.config_version, JSON.parse(stored.config)]).toEqual([2, { text: 'hello' }]);
  });

  it('answers a stale version with a conflict', () => {
    const error = failure(() =>
      fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 3, firstSlideId, {
        notes: 'x',
      }),
    );

    expect(error).toBeInstanceOf(VersionConflictError);
  });
});

describe('deleteSlide', () => {
  it('removes the slide and closes the gap', () => {
    const second = add();
    const third = add();

    const result = fixture.service.deleteSlide(WORKSPACE_ID, ada, presentationId, 3, second);

    expect(versionResponse.safeParse(result).success).toBe(true);
    expect(result).toEqual({ version: 4 });
    expect(order()).toEqual([firstSlideId, third]);
    expect(positions()).toEqual([0, 1]);
  });

  it('deletes the last slide of a presentation', () => {
    fixture.service.deleteSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId);

    expect(fixture.service.get(WORKSPACE_ID, presentationId).slideCount).toBe(0);
  });

  it('leaves the images row untouched', () => {
    seedImage(IMAGE_ID);
    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      imageId: IMAGE_ID,
    });

    fixture.service.deleteSlide(WORKSPACE_ID, ada, presentationId, 2, firstSlideId);

    expect(countOf(fixture.sqlite, 'images', 'id = ?', IMAGE_ID)).toBe(1);
  });

  it('answers slide_not_found when deleted twice and keeps the version', () => {
    fixture.service.deleteSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId);

    const error = failure(() =>
      fixture.service.deleteSlide(WORKSPACE_ID, ada, presentationId, 2, firstSlideId),
    );

    expect(error).toBeInstanceOf(SlideNotFoundError);
    expect(versionOf()).toBe(2);
  });
});

describe('duplicateSlide', () => {
  it('places the copy after the source, shifts later slides and shares the image', () => {
    seedImage(IMAGE_ID);
    const second = add();
    const third = add();
    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 3, second, {
      config: { title: 'B', body: '' },
      notes: 'note',
      imageId: IMAGE_ID,
      imageAlt: 'Cat',
    });

    const result = fixture.service.duplicateSlide(WORKSPACE_ID, ada, presentationId, 4, second);

    expect(slideMutationResponse.safeParse(result).success).toBe(true);
    expect(result.version).toBe(5);
    expect(order()).toEqual([firstSlideId, second, result.slide.id, third]);
    expect(positions()).toEqual([0, 1, 2, 3]);
    const original = fixture.service.get(WORKSPACE_ID, presentationId).slides[1];
    expect(result.slide).toEqual({ ...original, id: result.slide.id, position: 2 });
    expect(result.slide.image?.id).toBe(IMAGE_ID);
  });

  it('stores the copy as its own row and leaves the original unchanged', () => {
    const before = storedSlide(firstSlideId);

    const result = fixture.service.duplicateSlide(
      WORKSPACE_ID,
      ada,
      presentationId,
      1,
      firstSlideId,
    );

    expect(result.slide.id).not.toBe(firstSlideId);
    expect(storedSlide(firstSlideId)).toEqual(before);
    expect(storedSlide(result.slide.id).updated_at).toBeGreaterThan(before.updated_at);
  });

  it('refuses at 100 slides and changes nothing', () => {
    for (let i = 1; i < MAX_SLIDES_PER_PRESENTATION; i += 1) add();
    const version = versionOf();

    const error = failure(() =>
      fixture.service.duplicateSlide(WORKSPACE_ID, ada, presentationId, version, firstSlideId),
    );

    expect(error).toBeInstanceOf(SlideLimitReachedError);
    expect(versionOf()).toBe(version);
    expect(positions()).toHaveLength(MAX_SLIDES_PER_PRESENTATION);
  });

  it('answers slide_not_found before the limit check', () => {
    const error = failure(() =>
      fixture.service.duplicateSlide(WORKSPACE_ID, ada, presentationId, 1, 'abc'),
    );

    expect(error).toBeInstanceOf(SlideNotFoundError);
  });
});

describe('reorderSlides', () => {
  it('applies the new order and bumps the version', () => {
    const b = add();
    const c = add();

    const result = fixture.service.reorderSlides(WORKSPACE_ID, ada, presentationId, 3, [
      c,
      firstSlideId,
      b,
    ]);

    expect(versionResponse.safeParse(result).success).toBe(true);
    expect(result).toEqual({ version: 4 });
    expect(order()).toEqual([c, firstSlideId, b]);
    expect(positions()).toEqual([0, 1, 2]);
  });

  it('bumps the version for the current order', () => {
    const b = add();

    fixture.service.reorderSlides(WORKSPACE_ID, ada, presentationId, 2, [firstSlideId, b]);

    expect(versionOf()).toBe(3);
  });

  it('matches ids case-insensitively', () => {
    const b = withLetterId(add());

    fixture.service.reorderSlides(WORKSPACE_ID, ada, presentationId, 2, [
      b.toUpperCase(),
      firstSlideId,
    ]);

    expect(order()).toEqual([b, firstSlideId]);
  });

  it.each([
    ['a missing id', (ids: string[]) => ids.slice(0, 1)],
    ['an unknown id', (ids: string[]) => [...ids, '20000000-0000-4000-8000-000000000009']],
    [
      'a same-length list with an unknown id',
      (ids: string[]) => [ids[0] ?? '', '20000000-0000-4000-8000-000000000009'],
    ],
  ])('refuses %s with the slideIds path and no id in the details', (_name, change) => {
    const b = add();
    const error = failure(() =>
      fixture.service.reorderSlides(
        WORKSPACE_ID,
        ada,
        presentationId,
        2,
        change([firstSlideId, b]),
      ),
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).details.map((detail) => detail.path)).toEqual(['slideIds']);
    expect(JSON.stringify((error as ValidationError).details)).not.toContain('2000000');
    expect(versionOf()).toBe(2);
    expect(order()).toEqual([firstSlideId, b]);
  });

  it('refuses a slide of another presentation', () => {
    const other = fixture.service.create(WORKSPACE_ID, ada, 'Other').slides[0]?.id ?? '';

    const error = failure(() =>
      fixture.service.reorderSlides(WORKSPACE_ID, ada, presentationId, 1, [other]),
    );

    expect(error).toBeInstanceOf(ValidationError);
  });
});

describe('position sequences', () => {
  it('keeps positions 0 to n-1 across adds, duplicate, delete, reorder and a refused add', () => {
    const b = add();
    const mid = add(1);
    const copy = fixture.service.duplicateSlide(WORKSPACE_ID, ada, presentationId, versionOf(), b);
    fixture.service.deleteSlide(WORKSPACE_ID, ada, presentationId, versionOf(), mid);
    failure(() =>
      fixture.service.addSlide(WORKSPACE_ID, ada, presentationId, 1, { type: 'content' }),
    );
    const ids = order();
    fixture.service.reorderSlides(
      WORKSPACE_ID,
      ada,
      presentationId,
      versionOf(),
      [...ids].reverse(),
    );

    expect(order()).toEqual([...ids].reverse());
    expect(ids).toEqual([firstSlideId, b, copy.slide.id]);
    expect(positions()).toEqual([0, 1, 2]);
  });
});

describe('snapshot', () => {
  it('returns ordered plain data with the image without a url', () => {
    seedImage(IMAGE_ID);
    const b = add();
    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 2, b, {
      imageId: IMAGE_ID,
      imageAlt: 'Cat',
    });

    const snapshot = fixture.service.snapshot(WORKSPACE_ID, presentationId);

    expect(snapshot).toMatchObject({
      presentationId,
      title: 'Deck',
      version: 3,
      archivedAt: null,
    });
    expect(snapshot.slides.map((slide) => slide.id)).toEqual([firstSlideId, b]);
    expect(snapshot.slides[1]?.image).toEqual({
      id: IMAGE_ID,
      width: 640,
      height: 480,
      alt: 'Cat',
      decorative: false,
    });
    expect(Object.keys(snapshot.slides[0] ?? {}).sort()).toEqual(
      [
        'id',
        'position',
        'type',
        'configVersion',
        'config',
        'ready',
        'issues',
        'notes',
        'image',
      ].sort(),
    );
  });

  it('is unchanged by later edits', () => {
    const snapshot = fixture.service.snapshot(WORKSPACE_ID, presentationId);
    const copy = structuredClone(snapshot);

    fixture.service.updateSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId, {
      config: { title: 'Changed', body: '' },
    });

    expect(snapshot).toEqual(copy);
  });

  it('does not share the config or issues objects between two snapshots', () => {
    const first = fixture.service.snapshot(WORKSPACE_ID, presentationId);
    const second = fixture.service.snapshot(WORKSPACE_ID, presentationId);

    expect(first.slides[0]?.config).not.toBe(second.slides[0]?.config);
    expect(first.slides[0]?.issues).not.toBe(second.slides[0]?.issues);
  });

  it('returns no slides for an empty presentation', () => {
    fixture.service.deleteSlide(WORKSPACE_ID, ada, presentationId, 1, firstSlideId);

    expect(fixture.service.snapshot(WORKSPACE_ID, presentationId).slides).toEqual([]);
  });

  it('returns an archived presentation with its archivedAt', () => {
    fixture.service.archive(WORKSPACE_ID, ada, presentationId);

    expect(fixture.service.snapshot(WORKSPACE_ID, presentationId).archivedAt).toEqual(
      expect.any(String),
    );
  });

  it('throws PresentationNotFoundError for an unknown id or another workspace', () => {
    expect(() => fixture.service.snapshot(OTHER_WORKSPACE_ID, presentationId)).toThrow(
      PresentationNotFoundError,
    );
    expect(() => fixture.service.snapshot(WORKSPACE_ID, 'nope')).toThrow(PresentationNotFoundError);
  });

  it('throws the parseDraft error unchanged for an unreadable stored slide', () => {
    add();
    fixture.sqlite.prepare("UPDATE slides SET type = 'quiz-choice' WHERE id = ?").run(firstSlideId);

    expect(() => fixture.service.snapshot(WORKSPACE_ID, presentationId)).toThrow(
      UnknownSlideTypeError,
    );
  });
});
