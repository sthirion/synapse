import { randomUUID } from 'node:crypto';
import { copyPresentationResponse, presentationSummaryResponse, type Slide } from '@synapse/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createImageWorld, type ImageWorld } from '../images/image-spec-support.js';
import { uploadImage } from './presentation-copy-spec-support.js';
import {
  callLibrary,
  errorOf,
  ifMatch,
  librarySnapshot,
  newLibrary,
  presentationRow,
  seedPresentation,
  type Library,
  type Who,
} from './presentation-http-test-support.js';
import {
  mutationOf,
  readSlides,
  slideCall,
  slideIdsOf,
  versionOf,
} from './presentation-slide-test-support.js';

/** Story 107 over the API: add, validate, readiness, copy, access and logs of poll slides. */

let images: ImageWorld;

beforeAll(async () => {
  images = await createImageWorld({ limiter: false });
}, 120_000);

afterAll(() => images.dispose());

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const option = (text: string) => ({ id: randomUUID(), text });

const validConfig = () => ({
  title: 'Where should we meet next year?',
  options: [option('By the sea'), option('In the mountains'), option('In a city')],
  multiple: true,
  hideResults: true,
});

/** A presentation with one content slide and a new poll slide after it, at version 2. */
async function pollSetup() {
  const lib = await newLibrary(images.w);
  const presentationId = seedPresentation(lib, { title: 'Poll deck', version: 1 });
  const { slide, version } = await mutationOf(
    await slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
      body: { type: 'poll' },
      headers: ifMatch(1),
    }),
    201,
  );
  return { lib, presentationId, slide, version };
}

type Setup = Awaited<ReturnType<typeof pollSetup>>;

const save = (s: Setup, config: unknown, extra: Record<string, unknown> = {}) =>
  slideCall(s.lib, 'editor', 'PATCH', s.presentationId, `/slides/${s.slide.id}`, {
    body: { config, ...extra },
    headers: ifMatch(s.version),
  });

const startSession = (lib: Library, presentationId: string) =>
  callLibrary(lib, 'owner', 'POST', `/${presentationId}/sessions`, { body: {} });

/** Everything about a slide that a copy must keep; a copied image has its own id and url. */
const contentOf = ({ type, configVersion, config, ready, issues, notes, image }: Slide) => ({
  type,
  configVersion,
  config,
  ready,
  issues,
  notes,
  image: image && {
    width: image.width,
    height: image.height,
    alt: image.alt,
    decorative: image.decorative,
  },
});

describe('adding a poll slide (story 107 AC-1)', () => {
  it('adds an empty question and two empty options with both settings off, not ready', async () => {
    // Given
    const lib = await newLibrary(images.w);
    const presentationId = seedPresentation(lib, { title: 'Deck', version: 1, slides: 2 });
    const before = slideIdsOf(lib, presentationId);

    // When
    const { slide } = await mutationOf(
      await slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
        body: { type: 'poll', position: 1 },
        headers: ifMatch(1),
      }),
      201,
    );

    // Then
    expect(slide).toMatchObject({ type: 'poll', configVersion: 1, position: 1, ready: false });
    expect(slide.config).toStrictEqual({
      title: '',
      options: [
        { id: expect.stringMatching(UUID), text: '' },
        { id: expect.stringMatching(UUID), text: '' },
      ],
      multiple: false,
      hideResults: false,
    });
    const { options } = slide.config as { options: { id: string }[] };
    expect(options[0]?.id).not.toBe(options[1]?.id);
    expect(slideIdsOf(lib, presentationId)).toEqual([before[0], slide.id, before[1]]);
  });

  it.each<[Who | null, number, string]>([
    ['viewer', 403, 'forbidden'],
    ['outsider', 404, 'workspace_not_found'],
    [null, 401, 'unauthenticated'],
  ])('refuses %s with %i %s and adds nothing', async (who, status, code) => {
    // Given
    const lib = await newLibrary(images.w);
    const presentationId = seedPresentation(lib, { title: 'Deck', version: 1 });
    const before = librarySnapshot(lib);

    // When
    const response = await slideCall(lib, who, 'POST', presentationId, '/slides', {
      body: { type: 'poll' },
      headers: ifMatch(1),
    });

    // Then
    expect(response.status).toBe(status);
    expect((await errorOf(response)).code).toBe(code);
    expect(librarySnapshot(lib)).toBe(before);
  });
});

describe('storing a poll config (story 107 AC-2)', () => {
  const eight = () => Array.from({ length: 8 }, (_, index) => option(`Option ${index}`));

  it.each([
    ['option order, ids and settings', validConfig()],
    ['both settings off', { ...validConfig(), multiple: false, hideResults: false }],
    ['a question of 200 code points', { ...validConfig(), title: '😀'.repeat(200) }],
    [
      'an option of 100 code points',
      { ...validConfig(), options: [option('😀'.repeat(100)), option('b')] },
    ],
    ['0 options', { ...validConfig(), options: [] }],
    ['8 options', { ...validConfig(), options: eight() }],
  ])('stores and returns %s unchanged', async (_name, config) => {
    // Given
    const s = await pollSetup();

    // When
    const { slide } = await mutationOf(await save(s, config), 200);

    // Then
    expect(slide.config).toStrictEqual(config);
    expect((await readSlides(s.lib, s.presentationId))[1]?.config).toStrictEqual(config);
  });

  it.each([
    ['title', ''],
    ['options', []],
    ['multiple', false],
    ['hideResults', false],
  ] as const)('stores a missing %s as its default', async (field, value) => {
    // Given
    const s = await pollSetup();
    const config: Record<string, unknown> = validConfig();
    delete config[field];

    // When
    const { slide } = await mutationOf(await save(s, config), 200);

    // Then
    expect(slide.config).toStrictEqual({ ...config, [field]: value });
  });

  const second = (change: Record<string, unknown>, omit?: string) => {
    const config = validConfig();
    const changed: Record<string, unknown> = { ...config.options[1], ...change };
    if (omit) delete changed[omit];
    return { ...config, options: [config.options[0], changed, config.options[2]] };
  };
  const withTop = (change: Record<string, unknown>) => ({ ...validConfig(), ...change });
  const repeated = () => {
    const first = option('a');
    return withTop({ options: [first, { ...option('b'), id: first.id }] });
  };

  it.each<[string, unknown, string]>([
    ['a question of 201 code points', withTop({ title: '😀'.repeat(201) }), 'config.title'],
    ['a null question', withTop({ title: null }), 'config.title'],
    [
      '9 options',
      withTop({ options: Array.from({ length: 9 }, () => option('x')) }),
      'config.options',
    ],
    ['a repeated option id', repeated(), 'config.options'],
    ['null options', withTop({ options: null }), 'config.options'],
    ['an id that is no UUID', second({ id: 'b' }), 'config.options.1.id'],
    ['a missing option id', second({}, 'id'), 'config.options.1.id'],
    ['an option of 101 code points', second({ text: '😀'.repeat(101) }), 'config.options.1.text'],
    ['a null option text', second({ text: null }), 'config.options.1.text'],
    ['a missing option text', second({}, 'text'), 'config.options.1.text'],
    ['a null multiple', withTop({ multiple: null }), 'config.multiple'],
    ['a text as multiple', withTop({ multiple: 'true' }), 'config.multiple'],
    ['a null hideResults', withTop({ hideResults: null }), 'config.hideResults'],
    ['a text as hideResults', withTop({ hideResults: 'false' }), 'config.hideResults'],
    ['correct in an option', second({ correct: true }), 'config.options.1'],
    ['an unknown key at the top', withTop({ extra: 1 }), 'config'],
  ])('refuses %s at its path and changes nothing', async (_name, config, path) => {
    // Given
    const s = await pollSetup();
    const before = librarySnapshot(s.lib);

    // When
    const response = await save(s, config);

    // Then
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('validation_failed');
    expect(error.details?.map((detail) => detail.path)).toEqual([path]);
    expect(librarySnapshot(s.lib)).toBe(before);
    expect(presentationRow(s.lib, s.presentationId)?.version).toBe(s.version);
  });
});

describe('presenting a poll slide (story 107 AC-4)', () => {
  const ready = () => ({ ...validConfig(), options: [option('Yes'), option('No')] });
  type Config = ReturnType<typeof ready>;

  it.each<[string, (config: Config) => Config, [string, string][]]>([
    ['a blank question', (c) => ({ ...c, title: '   ' }), [['title', 'question_required']]],
    [
      'a blank second option',
      (c) => ({ ...c, options: [c.options[0]!, { ...c.options[1]!, text: '  ' }] }),
      [['options.1.text', 'option_text_required']],
    ],
    ['one option', (c) => ({ ...c, options: [c.options[0]!] }), [['options', 'too_few_options']]],
    [
      'a blank question and one blank option',
      (c) => ({ ...c, title: '', options: [{ ...c.options[0]!, text: '' }] }),
      [
        ['title', 'question_required'],
        ['options.0.text', 'option_text_required'],
        ['options', 'too_few_options'],
      ],
    ],
  ])('refuses to present %s and lists the slide', async (_name, change, issues) => {
    // Given
    const s = await pollSetup();
    const { slide } = await mutationOf(await save(s, change(ready())), 200);

    // When
    const response = await startSession(s.lib, s.presentationId);

    // Then
    expect(slide.ready).toBe(false);
    expect(slide.issues.map(({ path, code }) => [path, code])).toEqual(issues);
    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('presentation_not_ready');
    expect(error.details?.map((detail) => detail.meta)).toEqual([
      { slideId: s.slide.id, position: 1 },
    ]);
  });

  it('presents a ready poll slide with two options of the same text', async () => {
    // Given
    const s = await pollSetup();
    const config = { ...ready(), options: [option('Same'), option('Same')] };
    const { slide } = await mutationOf(await save(s, config), 200);

    // When
    const response = await startSession(s.lib, s.presentationId);

    // Then
    expect(slide).toMatchObject({ ready: true, issues: [] });
    expect(response.status).toBe(201);
  });
});

describe('keeping poll content (story 107 AC-5)', () => {
  /** A saved, ready poll slide with both settings on, an image and notes. */
  async function saved() {
    const s = await pollSetup();
    const imageId = await uploadImage(images, s.lib, 'editor');
    const { slide, version } = await mutationOf(
      await save(s, validConfig(), { notes: 'Speaker notes', imageId, imageAlt: 'A map' }),
      200,
    );
    expect(slide).toMatchObject({ ready: true, image: { alt: 'A map' } });
    return { ...s, slide, version };
  }

  const duplicateSlide = (s: Setup, who: Who = 'editor') =>
    slideCall(s.lib, who, 'POST', s.presentationId, `/slides/${s.slide.id}/duplicate`, {
      headers: ifMatch(s.version),
    });

  const reorder = (s: Setup, who: Who = 'editor') =>
    slideCall(s.lib, who, 'PUT', s.presentationId, '/slide-order', {
      body: { slideIds: [...slideIdsOf(s.lib, s.presentationId)].reverse() },
      headers: ifMatch(s.version),
    });

  it('keeps it when the slide is duplicated', async () => {
    // Given
    const s = await saved();

    // When
    const { slide } = await mutationOf(await duplicateSlide(s), 201);

    // Then
    expect(slide.id).not.toBe(s.slide.id);
    expect(contentOf(slide)).toStrictEqual(contentOf(s.slide));
  });

  it('leaves the original alone when the duplicate is edited', async () => {
    // Given
    const s = await saved();
    const copy = await mutationOf(await duplicateSlide(s), 201);
    const config = structuredClone(copy.slide.config) as ReturnType<typeof validConfig>;
    config.options[0]!.text = 'Changed';

    // When
    await mutationOf(await save({ ...s, slide: copy.slide, version: copy.version }, config), 200);

    // Then
    const slides = await readSlides(s.lib, s.presentationId);
    expect(slides.find(({ id }) => id === s.slide.id)?.config).toStrictEqual(s.slide.config);
    expect(slides.find(({ id }) => id === copy.slide.id)?.config).toStrictEqual(config);
  });

  it('keeps it when the slides are reordered', async () => {
    // Given
    const s = await saved();

    // When
    await versionOf(await reorder(s));

    // Then
    const [first] = await readSlides(s.lib, s.presentationId);
    expect(first?.id).toBe(s.slide.id);
    expect(contentOf(first!)).toStrictEqual(contentOf(s.slide));
  });

  it('keeps it when the presentation is duplicated', async () => {
    // Given
    const s = await saved();

    // When
    const response = await callLibrary(
      s.lib,
      'editor',
      'POST',
      `/${s.presentationId}/duplicate`,
      {},
    );

    // Then
    expect(response.status).toBe(201);
    const { presentation } = presentationSummaryResponse.parse(await response.json());
    const slides = await readSlides(s.lib, presentation.id);
    expect(contentOf(slides[1]!)).toStrictEqual(contentOf(s.slide));
  });

  it('keeps it when the presentation is copied to another workspace', async () => {
    // Given
    const s = await saved();
    const target = await newLibrary(images.w);

    // When
    const response = await callLibrary(s.lib, 'editor', 'POST', `/${s.presentationId}/copy`, {
      body: { targetWorkspaceId: target.id },
    });

    // Then
    expect(response.status).toBe(201);
    const { presentation } = copyPresentationResponse.parse(await response.json());
    const slides = await readSlides(target, presentation.id);
    expect(contentOf(slides[1]!)).toStrictEqual(contentOf(s.slide));
  });

  it.each([
    ['duplicate a poll slide', duplicateSlide],
    ['reorder the slides', reorder],
  ])('does not let a viewer %s', async (_name, act) => {
    // Given
    const s = await saved();
    const before = librarySnapshot(s.lib);

    // When
    const response = await act(s, 'viewer');

    // Then
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('forbidden');
    expect(librarySnapshot(s.lib)).toBe(before);
  });
});

describe('poll text in the logs (story 107 AC-9)', () => {
  it('writes no question or option text for saved, refused and presented slides', async () => {
    // Given
    const s = await pollSetup();
    const config = {
      title: 'zq-question-91',
      options: [option('zq-option-92'), option('zq-option-93')],
      multiple: false,
      hideResults: false,
    };

    // When
    const { version } = await mutationOf(await save(s, config), 200);
    const refused = await save({ ...s, version }, { ...config, extra: 'zq-extra-94' });
    const started = await startSession(s.lib, s.presentationId);

    // Then
    expect([refused.status, started.status]).toEqual([400, 201]);
    const text = images.w.h.lines.join('\n');
    expect(text).toContain('slide_updated');
    expect(text).not.toMatch(/zq-(question|option|extra)-9/);
  });
});
