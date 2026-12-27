import { afterEach, describe, expect, it, vi } from 'vitest';
import { z, ZodError } from 'zod';
import type { Phase } from '../live/phase.js';
import {
  createQuizOption,
  quiz,
  type QuizConfig,
  type QuizOption,
  type QuizResponse,
} from './quiz.js';
import { createRandomId } from './random-id.js';
import { createSlideRegistry } from './registry.js';

const registry = createSlideRegistry([quiz]);
const parse = (config: unknown) => registry.parseDraft('quiz', 1, config);

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C, UNKNOWN] = [uuid(1), uuid(2), uuid(3), uuid(9)];

const option = (id: string, correct = false, text = 'Text'): QuizOption => ({ id, text, correct });
const quizConfig = (overrides: Partial<QuizConfig> = {}): QuizConfig => ({
  title: 'Which planet?',
  options: [option(A, true, 'Jupiter'), option(B, false, 'Mars')],
  timeLimitSeconds: 20,
  ...overrides,
});
const twoCorrect = quizConfig({ options: [option(A, true), option(B, true), option(C)] });

/** The paths a refused draft names, joined as the registry and the API do. */
function refusedPaths(config: unknown): string[] {
  try {
    parse(config);
  } catch (error) {
    return (error as ZodError).issues.map((issue) => issue.path.join('.'));
  }
  return [];
}

const live = registry.live('quiz');
const accepts = (config: QuizConfig, ...optionIds: string[]): boolean | undefined =>
  live.acceptsResponse?.(config, { optionIds });
const score = (config: QuizConfig, optionIds: string[], elapsedMs: number): number | undefined =>
  live.score?.(config, { optionIds }, { elapsedMs, limitMs: 20_000 });
const aggregator = (config: QuizConfig) => {
  const created = live.createAggregator?.(config);
  if (!created) throw new Error('no aggregator');
  return created;
};
const answer = (...optionIds: string[]): QuizResponse => ({ optionIds });

describe('createRandomId', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives distinct version 4 UUIDs without crypto.randomUUID', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => real.getRandomValues(bytes),
    });

    const ids = [createRandomId(), createRandomId()];

    expect(ids.every((id) => z.uuidv4().safeParse(id).success)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it.each([
    [0x00, '00000000-0000-4000-8000-000000000000'],
    [0xff, 'ffffffff-ffff-4fff-bfff-ffffffffffff'],
  ])('sets the version and variant bits over bytes of %s', (byte, expected) => {
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(byte) });

    expect(createRandomId()).toBe(expected);
  });
});

describe('quiz default config', () => {
  it('has an empty question, two empty options that are not correct and 20 seconds', () => {
    const empty = { id: expect.any(String) as string, text: '', correct: false };

    expect(quiz.defaultConfig()).toEqual({
      title: '',
      options: [empty, empty],
      timeLimitSeconds: 20,
    });
  });

  it('gives every option a new id', () => {
    const ids = [...quiz.defaultConfig().options, createQuizOption()].map(({ id }) => id);

    expect(new Set(ids).size).toBe(3);
  });

  it('is not ready, with one issue per blank text and one at the options', () => {
    expect(parse(quiz.defaultConfig()).issues).toEqual([
      { path: 'title', code: 'question_required' },
      { path: 'options.0.text', code: 'option_text_required' },
      { path: 'options.1.text', code: 'option_text_required' },
      { path: 'options', code: 'correct_option_required' },
    ]);
  });
});

describe('quiz draft config', () => {
  it('keeps option order, ids and marks', () => {
    const config = quizConfig({ options: [option(C), option(A, true), option(B, true)] });

    expect(parse(config).config).toEqual(config);
  });

  it('defaults the missing fields', () => {
    expect(parse({}).config).toEqual({ title: '', options: [], timeLimitSeconds: 20 });
  });

  it.each([
    ['a question of 200 code points', { title: '😀'.repeat(200) }],
    ['an option of 100 code points', { options: [option(A, true, '😀'.repeat(100))] }],
    ['6 options', { options: [1, 2, 3, 4, 5, 6].map((n) => option(uuid(n))) }],
    ['a limit of 5 seconds', { timeLimitSeconds: 5 }],
    ['a limit of 120 seconds', { timeLimitSeconds: 120 }],
  ])('accepts %s', (_name, config) => {
    expect(refusedPaths(config)).toEqual([]);
  });

  const second = (change: Record<string, unknown>) => ({
    options: [option(A), { ...option(B), ...change }],
  });

  it.each([
    ['a question of 201 code points', { title: 'a'.repeat(201) }, 'title'],
    ['a null question', { title: null }, 'title'],
    ['7 options', { options: [1, 2, 3, 4, 5, 6, 7].map((n) => option(uuid(n))) }, 'options'],
    ['a repeated option id', { options: [option(A), option(A)] }, 'options'],
    ['null options', { options: null }, 'options'],
    ['an option id that is not a UUID', second({ id: 'b' }), 'options.1.id'],
    ['an option text of 101 code points', second({ text: 'a'.repeat(101) }), 'options.1.text'],
    ['a null option text', second({ text: null }), 'options.1.text'],
    ['a missing option text', second({ text: undefined }), 'options.1.text'],
    ['a null correct', second({ correct: null }), 'options.1.correct'],
    ['a missing correct', second({ correct: undefined }), 'options.1.correct'],
    ['an unknown key in an option', second({ extra: 1 }), 'options.1'],
    ['an unknown key', { extra: 1 }, ''],
    ['a limit of 4', { timeLimitSeconds: 4 }, 'timeLimitSeconds'],
    ['a limit of 121', { timeLimitSeconds: 121 }, 'timeLimitSeconds'],
    ['a limit of 12.5', { timeLimitSeconds: 12.5 }, 'timeLimitSeconds'],
    ['a null limit', { timeLimitSeconds: null }, 'timeLimitSeconds'],
  ])('refuses %s', (_name, config, path) => {
    expect(refusedPaths(config)).toEqual([path]);
  });

  it('cleans control characters out of the question and option texts', () => {
    const config = quizConfig({ title: 'A\u0000B', options: [option(A, true, 'C\u0007D')] });

    expect(parse(config).config).toMatchObject({ title: 'AB', options: [{ text: 'CD' }] });
  });
});

describe('quiz readiness', () => {
  it('is ready with a question, two options and a correct one, also with equal texts', () => {
    const config = quizConfig({ options: [option(A, true, 'Same'), option(B, false, 'Same')] });

    expect(parse(config)).toMatchObject({ ready: true, issues: [] });
  });

  it.each([
    ['a blank question', { title: ' \n ' }, 'title', 'question_required'],
    [
      'a blank option',
      { options: [option(A, true), option(B, false, '  ')] },
      'options.1.text',
      'option_text_required',
    ],
    ['one option', { options: [option(A, true)] }, 'options', 'too_few_options'],
    ['one option, not correct', { options: [option(A)] }, 'options', 'too_few_options'],
    [
      'no correct option',
      { options: [option(A), option(B)] },
      'options',
      'correct_option_required',
    ],
  ])('is not ready with %s', (_name, change, path, code) => {
    expect(parse(quizConfig(change))).toMatchObject({ ready: false, issues: [{ path, code }] });
  });
});

describe('quiz role configs', () => {
  const config = quizConfig({
    title: '  Which planet?  ',
    options: [option(A, true, ' Jupiter '), option(B, false, 'Mars')],
  });
  const hidden = {
    title: 'Which planet?',
    multiple: false,
    options: [
      { id: A, text: 'Jupiter' },
      { id: B, text: 'Mars' },
    ],
  };
  const views = [
    ['audience', (value: unknown, phase: Phase) => live.audienceConfig(value, phase)],
    ['display', (value: unknown, phase: Phase) => live.displayConfig(value, phase)],
  ] as const;

  describe.each(views)('%s', (_role, view) => {
    it.each(['open', 'closed'] as const)('holds no correct mark in phase %s', (phase) => {
      expect(view(config, phase)).toStrictEqual(hidden);
    });

    it('marks every option in phase results', () => {
      expect(view(config, 'results')).toStrictEqual({
        ...hidden,
        options: [
          { id: A, text: 'Jupiter', correct: true },
          { id: B, text: 'Mars', correct: false },
        ],
      });
    });

    it('says when more than one option is correct', () => {
      expect(view(twoCorrect, 'open')).toMatchObject({ multiple: true });
    });

    it('leaves out a missing question and options that are not a list', () => {
      expect(view({ options: 'x' }, 'open')).toStrictEqual({
        title: '',
        multiple: false,
        options: [],
      });
    });

    it('leaves out an option that is not an object', () => {
      expect(view({ title: 'Q', options: [null, 'x'] }, 'open')).toMatchObject({ options: [] });
    });
  });
});

describe('quiz live behaviour', () => {
  it('takes one answer that is not shared with the audience', () => {
    expect(live).toMatchObject({
      acceptsResponses: true,
      allowAnswerChange: false,
      shareResultsWithAudience: false,
    });
  });

  it('has the time limit of the config in milliseconds', () => {
    expect(live.timeLimitMs?.(quizConfig({ timeLimitSeconds: 45 }))).toBe(45_000);
  });

  it.each([
    ['one known id', { optionIds: [A] }, true],
    ['six ids', { optionIds: [1, 2, 3, 4, 5, 6].map(uuid) }, true],
    ['no ids', { optionIds: [] }, false],
    ['seven ids', { optionIds: [1, 2, 3, 4, 5, 6, 7].map(uuid) }, false],
    ['a repeated id', { optionIds: [A, A] }, false],
    ['an id that is not a UUID', { optionIds: ['a'] }, false],
    ['an extra key', { optionIds: [A], extra: 1 }, false],
  ])('parses a response with %s: %s', (_name, payload, fits) => {
    expect(quiz.response.safeParse(payload).success).toBe(fits);
  });

  it('accepts one known id, also a wrong one, when one option is correct', () => {
    expect(accepts(quizConfig(), B)).toBe(true);
  });

  it('refuses an unknown id', () => {
    expect(accepts(twoCorrect, A, UNKNOWN)).toBe(false);
  });

  it('refuses several ids when one option is correct', () => {
    expect(accepts(quizConfig(), A, B)).toBe(false);
  });

  it.each([[[C]], [[A, B, C]]])('accepts %s when several options are correct', (ids) => {
    expect(accepts(twoCorrect, ...ids)).toBe(true);
  });

  it.each([
    [0, 1000],
    [5000, 875],
    [10_000, 750],
    [19_999, 500],
    [20_000, 500],
  ])('scores the exact set after %s ms with %s', (elapsedMs, points) => {
    expect(score(twoCorrect, [B, A], elapsedMs)).toBe(points);
  });

  it.each([
    ['only some of the correct ids', [A]],
    ['the correct set and a wrong id', [A, B, C]],
    ['a wrong id', [C]],
    ['as many ids as correct, one wrong', [A, C]],
  ])('scores %s with 0', (_name, ids) => {
    expect(score(twoCorrect, ids, 0)).toBe(0);
  });

  it('scores the exact set with 1000 without a limit', () => {
    expect(live.score?.(quizConfig(), answer(A), { elapsedMs: 0, limitMs: null })).toBe(1000);
  });

  it.each([
    [[A], 875, { correct: true, points: 875 }],
    [[B], 0, { correct: false, points: 0 }],
    [[A], null, { correct: true, points: 0 }],
  ])('gives feedback for %s with the stored score %s', (ids, stored, expected) => {
    expect(live.feedback?.(quizConfig(), answer(...ids), { score: stored })).toEqual(expected);
  });
});

describe('quiz results', () => {
  it('counts 0 for every option without answers', () => {
    expect(aggregator(twoCorrect).results()).toEqual({
      answered: 0,
      counts: { [A]: 0, [B]: 0, [C]: 0 },
    });
  });

  it('counts the participants and each chosen option', () => {
    const results = aggregator(twoCorrect);

    results.add('ada', answer(A, B));
    results.add('grace', answer(A));

    expect(results.results()).toEqual({ answered: 2, counts: { [A]: 2, [B]: 1, [C]: 0 } });
  });

  it('replaces the answer of a participant', () => {
    const results = aggregator(quizConfig());

    results.add('ada', answer(A));
    results.add('ada', answer(B));

    expect(results.results()).toEqual({ answered: 1, counts: { [A]: 0, [B]: 1 } });
  });

  it('takes a removed answer out and ignores an unknown participant', () => {
    const results = aggregator(quizConfig());
    results.add('ada', answer(A));

    results.remove('ada');
    results.remove('nobody');

    expect(results.results()).toEqual({ answered: 0, counts: { [A]: 0, [B]: 0 } });
  });

  it('adds no count for an id the slide does not have', () => {
    const results = aggregator(quizConfig());

    results.add('ada', answer(UNKNOWN));

    expect(results.results()).toEqual({ answered: 1, counts: { [A]: 0, [B]: 0 } });
  });
});
