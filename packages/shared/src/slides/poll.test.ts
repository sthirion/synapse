import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import type { Phase } from '../live/phase.js';
import { createPollOption, poll, type PollConfig, type PollOption } from './poll.js';
import { createSlideRegistry } from './registry.js';

const registry = createSlideRegistry([poll]);
const parse = (config: unknown) => registry.parseDraft('poll', 1, config);

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, UNKNOWN] = [uuid(1), uuid(2), uuid(99)];
const ids = (count: number): string[] => Array.from({ length: count }, (_, n) => uuid(n + 1));

const option = (id: string, text = 'Text'): PollOption => ({ id, text });
const pollConfig = (overrides: Partial<PollConfig> = {}): PollConfig => ({
  title: 'Where next?',
  options: [option(A, 'Sea'), option(B, 'Mountains')],
  multiple: false,
  hideResults: false,
  ...overrides,
});
const eightOptions = ids(8).map((id) => option(id));

/** The paths a refused draft names, joined as the registry and the API do. */
function refusedPaths(config: unknown): string[] {
  try {
    parse(config);
  } catch (error) {
    return (error as ZodError).issues.map((issue) => issue.path.join('.'));
  }
  return [];
}

const live = registry.live('poll');
const accepts = (config: PollConfig, ...optionIds: string[]): boolean | undefined =>
  live.acceptsResponse?.(config, { optionIds });
const aggregator = (config: PollConfig) => {
  const created = live.createAggregator?.(config);
  if (!created) throw new Error('no aggregator');
  return created;
};

describe('poll default config', () => {
  it('has an empty question, two empty options and both settings off', () => {
    const empty = { id: expect.any(String) as string, text: '' };

    expect(poll.defaultConfig()).toStrictEqual({
      title: '',
      options: [empty, empty],
      multiple: false,
      hideResults: false,
    });
  });

  it('gives every option a new id', () => {
    const created = [...poll.defaultConfig().options, createPollOption()].map(({ id }) => id);

    expect(new Set(created).size).toBe(3);
  });

  it('is not ready, with one issue per blank text', () => {
    expect(parse(poll.defaultConfig()).issues).toEqual([
      { path: 'title', code: 'question_required' },
      { path: 'options.0.text', code: 'option_text_required' },
      { path: 'options.1.text', code: 'option_text_required' },
    ]);
  });
});

describe('poll draft config', () => {
  it('keeps option order, ids and settings', () => {
    const config = pollConfig({
      options: [option(B), option(A)],
      multiple: true,
      hideResults: true,
    });

    expect(parse(config).config).toStrictEqual(config);
  });

  it('defaults the missing fields', () => {
    expect(parse({}).config).toStrictEqual({
      title: '',
      options: [],
      multiple: false,
      hideResults: false,
    });
  });

  it.each([
    ['a question of 200 code points', { title: '😀'.repeat(200) }],
    ['an option of 100 code points', { options: [option(A, '😀'.repeat(100))] }],
    ['no options', { options: [] }],
    ['8 options', { options: eightOptions }],
  ])('accepts %s', (_name, config) => {
    expect(refusedPaths(config)).toEqual([]);
  });

  const second = (change: Record<string, unknown>) => ({
    options: [option(A), { ...option(B), ...change }],
  });

  it.each([
    ['a question of 201 code points', { title: '😀'.repeat(201) }, 'title'],
    ['a null question', { title: null }, 'title'],
    ['9 options', { options: ids(9).map((id) => option(id)) }, 'options'],
    ['a repeated option id', { options: [option(A), option(A)] }, 'options'],
    ['null options', { options: null }, 'options'],
    ['an option id that is not a UUID', second({ id: 'b' }), 'options.1.id'],
    ['a missing option id', second({ id: undefined }), 'options.1.id'],
    ['an option of 101 code points', second({ text: '😀'.repeat(101) }), 'options.1.text'],
    ['a null option text', second({ text: null }), 'options.1.text'],
    ['a missing option text', second({ text: undefined }), 'options.1.text'],
    ['a null multiple', { multiple: null }, 'multiple'],
    ['a text as multiple', { multiple: 'true' }, 'multiple'],
    ['a null hideResults', { hideResults: null }, 'hideResults'],
    ['a text as hideResults', { hideResults: 'false' }, 'hideResults'],
    ['a correct mark in an option', second({ correct: true }), 'options.1'],
    ['an unknown key', { timeLimitSeconds: 20 }, ''],
  ])('refuses %s', (_name, config, path) => {
    expect(refusedPaths(config)).toEqual([path]);
  });

  it('cleans control characters out of the question and option texts', () => {
    const config = pollConfig({ title: 'A\u0000B', options: [option(A, 'C\u0007D')] });

    expect(parse(config).config).toMatchObject({ title: 'AB', options: [{ text: 'CD' }] });
  });
});

describe('poll readiness', () => {
  it.each([
    ['2 options', pollConfig()],
    [
      '8 options and both settings on',
      pollConfig({ options: eightOptions, multiple: true, hideResults: true }),
    ],
    ['two equal texts', pollConfig({ options: [option(A, 'Same'), option(B, 'Same')] })],
  ])('is ready with %s', (_name, config) => {
    expect(parse(config)).toMatchObject({ ready: true, issues: [] });
  });

  it.each([
    ['a blank question', { title: ' \n ' }, 'title', 'question_required'],
    [
      'a blank second option',
      { options: [option(A), option(B, '  ')] },
      'options.1.text',
      'option_text_required',
    ],
    ['one option', { options: [option(A)] }, 'options', 'too_few_options'],
    ['no options', { options: [] }, 'options', 'too_few_options'],
  ])('is not ready with %s', (_name, change, path, code) => {
    expect(parse(pollConfig(change))).toMatchObject({ ready: false, issues: [{ path, code }] });
  });

  it('names both a blank only option and too few options', () => {
    expect(parse(pollConfig({ options: [option(A, '')] })).issues).toEqual([
      { path: 'options.0.text', code: 'option_text_required' },
      { path: 'options', code: 'too_few_options' },
    ]);
  });
});

describe('poll role configs', () => {
  const config = pollConfig({
    title: '  Where next?  ',
    options: [option(A, ' Sea '), option(B, 'Mountains')],
    multiple: true,
    hideResults: true,
  });
  const audience = {
    title: 'Where next?',
    multiple: true,
    options: [
      { id: A, text: 'Sea' },
      { id: B, text: 'Mountains' },
    ],
  };

  describe.each(['open', 'closed', 'results'] satisfies Phase[])('in phase %s', (phase) => {
    it('gives phones the question, the setting and the options', () => {
      expect(live.audienceConfig(config, phase)).toStrictEqual(audience);
    });

    it('gives displays also hideResults', () => {
      expect(live.displayConfig(config, phase)).toStrictEqual({ ...audience, hideResults: true });
    });
  });

  it.each([
    ['a missing question and options that are not a list', { options: 'x' }],
    ['options that are not objects', { options: [null, 'x'] }],
  ])('leaves out %s', (_name, damaged) => {
    expect(live.displayConfig(damaged, 'open')).toStrictEqual({
      title: '',
      multiple: false,
      options: [],
      hideResults: true,
    });
  });

  it.each([
    ['missing', undefined, true],
    ['null', null, true],
    ['a text', 'false', true],
    ['on', true, true],
    ['off', false, false],
  ])('hides results on displays when hideResults is %s: %s', (_name, hideResults, hidden) => {
    const stored = { ...pollConfig(), hideResults } as unknown as PollConfig;

    expect(live.displayConfig(stored, 'open')).toMatchObject({ hideResults: hidden });
  });
});

describe('poll live behaviour', () => {
  it('takes a changeable answer whose results phones share', () => {
    expect(live).toMatchObject({
      acceptsResponses: true,
      allowAnswerChange: true,
      shareResultsWithAudience: true,
    });
  });

  it.each(['timeLimitMs', 'score', 'feedback'])('has no %s', (member) => {
    expect(live).not.toHaveProperty(member);
  });

  it.each([
    ['one id', { optionIds: [A] }, true],
    ['8 ids', { optionIds: ids(8) }, true],
    ['no ids', { optionIds: [] }, false],
    ['9 ids', { optionIds: ids(9) }, false],
    ['a repeated id', { optionIds: [A, A] }, false],
    ['an id that is not a UUID', { optionIds: ['a'] }, false],
    ['an extra key', { optionIds: [A], extra: 1 }, false],
  ])('parses a response with %s: %s', (_name, payload, fits) => {
    expect(poll.response.safeParse(payload).success).toBe(fits);
  });

  it.each([false, true])('accepts one known id with multiple %s', (multiple) => {
    expect(accepts(pollConfig({ multiple }), B)).toBe(true);
  });

  it.each([false, true])('refuses an unknown id with multiple %s', (multiple) => {
    expect(accepts(pollConfig({ multiple }), UNKNOWN)).toBe(false);
  });

  it('refuses a known and an unknown id with multiple on', () => {
    expect(accepts(pollConfig({ multiple: true }), A, UNKNOWN)).toBe(false);
  });

  it('refuses several ids with multiple off', () => {
    expect(accepts(pollConfig(), A, B)).toBe(false);
  });

  it('accepts several known ids with multiple on', () => {
    expect(accepts(pollConfig({ multiple: true }), A, B)).toBe(true);
  });
});

describe('poll results', () => {
  it('counts 0 for every option without votes', () => {
    expect(aggregator(pollConfig()).results()).toStrictEqual({
      answered: 0,
      counts: { [A]: 0, [B]: 0 },
    });
  });

  it('counts the participants and each of 8 chosen options', () => {
    const results = aggregator(pollConfig({ options: eightOptions, multiple: true }));

    results.add('ada', { optionIds: ids(8) });

    expect(results.results()).toEqual({
      answered: 1,
      counts: Object.fromEntries(ids(8).map((id) => [id, 1])),
    });
  });

  it('counts only the new vote of a participant', () => {
    const results = aggregator(pollConfig());

    results.add('ada', { optionIds: [A] });
    results.add('ada', { optionIds: [B] });

    expect(results.results()).toEqual({ answered: 1, counts: { [A]: 0, [B]: 1 } });
  });

  it('takes a removed vote out and ignores an unknown participant', () => {
    const results = aggregator(pollConfig());
    results.add('ada', { optionIds: [A] });
    results.add('grace', { optionIds: [B] });

    results.remove('ada');
    results.remove('nobody');

    expect(results.results()).toEqual({ answered: 1, counts: { [A]: 0, [B]: 1 } });
  });
});
