import { randomUUID } from 'node:crypto';
import { copyPresentationResponse, presentationSummaryResponse, type Slide } from '@synapse/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  callLibrary,
  createLibraryWorld,
  errorOf,
  ifMatch,
  librarySnapshot,
  newLibrary,
  presentationRow,
  seedPresentation,
  type Library,
  type Who,
  type World,
} from './presentation-http-test-support.js';
import {
  mutationOf,
  readSlides,
  slideCall,
  slideIdsOf,
  versionOf,
} from './presentation-slide-test-support.js';

/** Story 102 over the API: add, validate, readiness, copy, access and logs of quiz slides. */

let world: World;

beforeAll(async () => {
  world = await createLibraryWorld();
}, 120_000);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const option = (text: string, correct = false) => ({ id: randomUUID(), text, correct });

const validConfig = () => ({
  title: 'Which planet is the largest?',
  options: [option('Jupiter', true), option('Mars'), option('Saturn', true)],
  timeLimitSeconds: 30,
});

/** A presentation with one content slide and a new quiz slide after it, at version 2. */
async function quizSetup() {
  const lib = await newLibrary(world);
  const presentationId = seedPresentation(lib, { title: 'Quiz deck', version: 1 });
  const { slide, version } = await mutationOf(
    await slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
      body: { type: 'quiz' },
      headers: ifMatch(1),
    }),
    201,
  );
  return { lib, presentationId, slide, version };
}

type Setup = Awaited<ReturnType<typeof quizSetup>>;

const save = (s: Setup, config: unknown, version = s.version, notes?: string) =>
  slideCall(s.lib, 'editor', 'PATCH', s.presentationId, `/slides/${s.slide.id}`, {
    body: { config, ...(notes === undefined ? {} : { notes }) },
    headers: ifMatch(version),
  });

const startSession = (lib: Library, presentationId: string) =>
  callLibrary(lib, 'owner', 'POST', `/${presentationId}/sessions`, { body: {} });

/** Everything about a slide that a copy must keep. */
const contentOf = ({ type, configVersion, config, ready, issues, notes }: Slide) => ({
  type,
  configVersion,
  config,
  ready,
  issues,
  notes,
});

describe('adding a quiz slide (story 102 AC-1)', () => {
  it('adds an empty question, two empty options, a 20 second limit and is not ready', async () => {
    // Given
    const lib = await newLibrary(world);
    const presentationId = seedPresentation(lib, { title: 'Deck', version: 1, slides: 2 });
    const before = slideIdsOf(lib, presentationId);

    // When
    const { slide } = await mutationOf(
      await slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
        body: { type: 'quiz', position: 1 },
        headers: ifMatch(1),
      }),
      201,
    );

    // Then
    expect(slide).toMatchObject({ type: 'quiz', configVersion: 1, position: 1, ready: false });
    expect(slide.config).toEqual({
      title: '',
      options: [
        { id: expect.stringMatching(UUID), text: '', correct: false },
        { id: expect.stringMatching(UUID), text: '', correct: false },
      ],
      timeLimitSeconds: 20,
    });
    const { options } = slide.config as { options: { id: string }[] };
    expect(options[0]?.id).not.toBe(options[1]?.id);
    expect(slide.issues.map(({ path, code }) => [path, code])).toEqual([
      ['title', 'question_required'],
      ['options.0.text', 'option_text_required'],
      ['options.1.text', 'option_text_required'],
      ['options', 'correct_option_required'],
    ]);
    expect(slideIdsOf(lib, presentationId)).toEqual([before[0], slide.id, before[1]]);
  });

  it.each<[Who | null, number, string]>([
    ['viewer', 403, 'forbidden'],
    ['outsider', 404, 'workspace_not_found'],
    [null, 401, 'unauthenticated'],
  ])('refuses %s with %i %s and adds nothing', async (who, status, code) => {
    // Given
    const lib = await newLibrary(world);
    const presentationId = seedPresentation(lib, { title: 'Deck', version: 1 });
    const before = librarySnapshot(lib);

    // When
    const response = await slideCall(lib, who, 'POST', presentationId, '/slides', {
      body: { type: 'quiz' },
      headers: ifMatch(1),
    });

    // Then
    expect(response.status).toBe(status);
    expect((await errorOf(response)).code).toBe(code);
    expect(librarySnapshot(lib)).toBe(before);
  });
});

describe('storing a quiz config (story 102 AC-2)', () => {
  const sixOptions = () =>
    Array.from({ length: 6 }, (_, index) => option(`Option ${index}`, index === 5));

  it.each([
    ['option order, ids and marks', validConfig()],
    ['a question of 200 code points', { ...validConfig(), title: '😀'.repeat(200) }],
    [
      'an option of 100 code points',
      { ...validConfig(), options: [option('😀'.repeat(100), true), option('b')] },
    ],
    ['6 options', { ...validConfig(), options: sixOptions() }],
    ['a limit of 5', { ...validConfig(), timeLimitSeconds: 5 }],
    ['a limit of 120', { ...validConfig(), timeLimitSeconds: 120 }],
  ])('stores and returns %s unchanged', async (_name, config) => {
    // Given
    const s = await quizSetup();

    // When
    const { slide } = await mutationOf(await save(s, config), 200);

    // Then
    expect(slide.config).toEqual(config);
    expect((await readSlides(s.lib, s.presentationId))[1]?.config).toEqual(config);
  });

  it.each([
    ['title', ''],
    ['options', []],
    ['timeLimitSeconds', 20],
  ] as const)('stores a missing %s as its default', async (field, value) => {
    // Given
    const s = await quizSetup();
    const config: Record<string, unknown> = validConfig();
    delete config[field];

    // When
    const { slide } = await mutationOf(await save(s, config), 200);

    // Then
    expect(slide.config).toEqual({ ...config, [field]: value });
  });

  const second = (change: Record<string, unknown>, omit?: string) => {
    const config = validConfig();
    const changed: Record<string, unknown> = { ...config.options[1], ...change };
    if (omit) delete changed[omit];
    return { ...config, options: [config.options[0], changed, config.options[2]] };
  };
  const withTop = (change: Record<string, unknown>) => ({ ...validConfig(), ...change });
  const repeated = () => {
    const first = option('a', true);
    return withTop({ options: [first, { ...option('b'), id: first.id }] });
  };

  it.each<[string, unknown, string]>([
    ['a question of 201 code points', withTop({ title: '😀'.repeat(201) }), 'config.title'],
    ['a null question', withTop({ title: null }), 'config.title'],
    [
      '7 options',
      withTop({ options: Array.from({ length: 7 }, () => option('x', true)) }),
      'config.options',
    ],
    ['a repeated option id', repeated(), 'config.options'],
    ['null options', withTop({ options: null }), 'config.options'],
    ['an id that is no UUID', second({ id: 'b' }), 'config.options.1.id'],
    ['an option of 101 code points', second({ text: '😀'.repeat(101) }), 'config.options.1.text'],
    ['a null option text', second({ text: null }), 'config.options.1.text'],
    ['a missing option text', second({}, 'text'), 'config.options.1.text'],
    ['a null correct', second({ correct: null }), 'config.options.1.correct'],
    ['a missing correct', second({}, 'correct'), 'config.options.1.correct'],
    ['a limit of 4', withTop({ timeLimitSeconds: 4 }), 'config.timeLimitSeconds'],
    ['a limit of 121', withTop({ timeLimitSeconds: 121 }), 'config.timeLimitSeconds'],
    ['a limit of 12.5', withTop({ timeLimitSeconds: 12.5 }), 'config.timeLimitSeconds'],
    ['a null limit', withTop({ timeLimitSeconds: null }), 'config.timeLimitSeconds'],
    ['an unknown key in an option', second({ extra: 1 }), 'config.options.1'],
    ['an unknown key at the top', withTop({ extra: 1 }), 'config'],
  ])('refuses %s at its path and changes nothing', async (_name, config, path) => {
    // Given
    const s = await quizSetup();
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

describe('readiness (story 102 AC-4)', () => {
  const ready = () => ({
    title: 'Question?',
    options: [option('Yes', true), option('No')],
    timeLimitSeconds: 20,
  });
  type Config = ReturnType<typeof ready>;

  it.each<[string, (config: Config) => Config]>([
    ['a complete question', (c) => c],
    [
      'two options with the same text',
      (c) => ({ ...c, options: c.options.map((o) => ({ ...o, text: 'Same' })) }),
    ],
  ])('is ready without issues for %s', async (_name, change) => {
    // Given
    const s = await quizSetup();

    // When
    const { slide } = await mutationOf(await save(s, change(ready())), 200);

    // Then
    expect(slide).toMatchObject({ ready: true, issues: [] });
  });

  it.each<[string, (config: Config) => Config, [string, string][]]>([
    ['a blank question', (c) => ({ ...c, title: '   ' }), [['title', 'question_required']]],
    [
      'a blank second option',
      (c) => ({ ...c, options: [c.options[0]!, { ...c.options[1]!, text: '  ' }] }),
      [['options.1.text', 'option_text_required']],
    ],
    [
      'no correct option',
      (c) => ({ ...c, options: c.options.map((o) => ({ ...o, correct: false })) }),
      [['options', 'correct_option_required']],
    ],
    ['one option', (c) => ({ ...c, options: [c.options[0]!] }), [['options', 'too_few_options']]],
    ['no options', (c) => ({ ...c, options: [] }), [['options', 'too_few_options']]],
  ])('is not ready with exactly the issues for %s', async (_name, change, issues) => {
    // Given
    const s = await quizSetup();

    // When
    const { slide } = await mutationOf(await save(s, change(ready())), 200);

    // Then
    expect(slide.ready).toBe(false);
    expect(slide.issues.map(({ path, code }) => [path, code])).toEqual(issues);
  });

  it('refuses to present a quiz slide without a correct option', async () => {
    // Given
    const s = await quizSetup();
    const config = ready();
    config.options[0]!.correct = false;
    await mutationOf(await save(s, config), 200);

    // When
    const response = await startSession(s.lib, s.presentationId);

    // Then
    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('presentation_not_ready');
    expect(error.details?.map((detail) => detail.meta)).toEqual([
      { slideId: s.slide.id, position: 1 },
    ]);
  });

  it('presents a ready quiz slide', async () => {
    // Given
    const s = await quizSetup();
    await mutationOf(await save(s, ready()), 200);

    // When
    const response = await startSession(s.lib, s.presentationId);

    // Then
    expect(response.status).toBe(201);
  });
});

describe('keeping quiz content (story 102 AC-5)', () => {
  /** A saved, ready quiz slide with notes. */
  async function saved() {
    const s = await quizSetup();
    const { slide, version } = await mutationOf(
      await save(s, validConfig(), s.version, 'Speaker notes'),
      200,
    );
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
    expect(contentOf(slide)).toEqual(contentOf(s.slide));
  });

  it('leaves the original alone when the duplicate is edited', async () => {
    // Given
    const s = await saved();
    const copy = await mutationOf(await duplicateSlide(s), 201);
    const config = structuredClone(copy.slide.config) as ReturnType<typeof validConfig>;
    config.options[0]!.text = 'Changed';

    // When
    await mutationOf(await save({ ...s, slide: copy.slide }, config, copy.version), 200);

    // Then
    const slides = await readSlides(s.lib, s.presentationId);
    expect(slides.find(({ id }) => id === s.slide.id)?.config).toEqual(s.slide.config);
    expect(slides.find(({ id }) => id === copy.slide.id)?.config).toEqual(config);
  });

  it('keeps it when the slides are reordered', async () => {
    // Given
    const s = await saved();

    // When
    await versionOf(await reorder(s));

    // Then
    const [first] = await readSlides(s.lib, s.presentationId);
    expect(first?.id).toBe(s.slide.id);
    expect(contentOf(first!)).toEqual(contentOf(s.slide));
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
    expect(contentOf(slides[1]!)).toEqual(contentOf(s.slide));
  });

  it('keeps it when the presentation is copied to another workspace', async () => {
    // Given
    const s = await saved();
    const target = await newLibrary(world);

    // When
    const response = await callLibrary(s.lib, 'editor', 'POST', `/${s.presentationId}/copy`, {
      body: { targetWorkspaceId: target.id },
    });

    // Then
    expect(response.status).toBe(201);
    const { presentation, workspaceId } = copyPresentationResponse.parse(await response.json());
    expect(workspaceId).toBe(target.id);
    const slides = await readSlides(target, presentation.id);
    expect(contentOf(slides[1]!)).toEqual(contentOf(s.slide));
  });

  it.each([
    ['duplicate a quiz slide', duplicateSlide],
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

describe('quiz text in the logs (story 102 AC-11)', () => {
  it('writes no question or option text for saved, refused and presented slides', async () => {
    // Given
    const s = await quizSetup();
    const config = {
      title: 'zq-question-71',
      options: [option('zq-option-72', true), option('zq-option-73')],
      timeLimitSeconds: 20,
    };

    // When
    const { version } = await mutationOf(await save(s, config), 200);
    const refused = await save(s, { ...config, extra: 'zq-extra-74' }, version);
    const started = await startSession(s.lib, s.presentationId);

    // Then
    expect([refused.status, started.status]).toEqual([400, 201]);
    const text = world.h.lines.join('\n');
    expect(text).toContain('slide_updated');
    expect(text).not.toMatch(/zq-(question|option|extra)-7/);
  });
});
