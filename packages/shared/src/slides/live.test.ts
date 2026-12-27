import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { content } from './content.js';
import { resolveSlideLive, type SlideLiveDefinition } from './live.js';
import {
  createSlideRegistry,
  defineSlideType,
  UnknownSlideTypeError,
  type AnySlideTypeDefinition,
} from './registry.js';

const config = z.strictObject({ label: z.string().default('') });
const response = z.object({ choice: z.number().int() });

const aggregator = () => ({
  add: () => undefined,
  remove: () => undefined,
  results: () => [],
});

/** A live definition with every member. */
const full: SlideLiveDefinition<{ label: string }, { choice: number }, number[], string> = {
  acceptsResponses: true,
  allowAnswerChange: true,
  timeLimitMs: () => 5000,
  audienceConfig: (value, phase) => ({ audience: value.label, phase }),
  displayConfig: (value) => ({ display: value.label }),
  createAggregator: aggregator,
  shareResultsWithAudience: true,
  acceptsResponse: (_value, answer) => answer.choice > 0,
  score: (_value, _answer, { elapsedMs }) => elapsedMs,
  feedback: (_value, answer, { score }) => `chose ${answer.choice} for ${score}`,
};

function fixture(live?: AnySlideTypeDefinition['live'], overrides = {}): AnySlideTypeDefinition {
  return defineSlideType({
    type: 'fixture',
    configVersion: 1,
    draftConfig: config,
    config,
    defaultConfig: () => ({ label: '' }),
    response,
    ...(live ? { live } : {}),
    ...overrides,
  });
}

describe('registry.live', () => {
  it('keeps every member of a full live definition', () => {
    const registry = createSlideRegistry([fixture(full)]);

    const live = registry.live('fixture');

    expect(live).toEqual(full);
  });

  it('gives a type without a live part the safe default', () => {
    const live = createSlideRegistry([fixture()]).live('fixture');

    expect([
      live.acceptsResponses,
      live.allowAnswerChange,
      live.timeLimitMs,
      live.createAggregator,
      live.feedback,
      live.acceptsResponse,
      live.score,
    ]).toEqual([false, false, undefined, undefined, undefined, undefined, undefined]);
  });

  it('leaks no config through the default audience and display configs', () => {
    const live = createSlideRegistry([fixture()]).live('fixture');

    const secret = { label: 'secret' };

    expect([live.audienceConfig(secret, 'open'), live.displayConfig(secret, 'open')]).toEqual([
      {},
      {},
    ]);
  });

  it('uses audienceConfig for the big screen when there is no displayConfig', () => {
    const live = resolveSlideLive({
      acceptsResponses: false,
      allowAnswerChange: false,
      audienceConfig: (value, phase) => ({ value, phase }),
    });

    expect(live.displayConfig('v', 'closed')).toEqual({ value: 'v', phase: 'closed' });
  });

  it('throws UnknownSlideTypeError for an unknown type', () => {
    const registry = createSlideRegistry([fixture()]);

    expect(() => registry.live('missing')).toThrow(UnknownSlideTypeError);
  });
});

describe('createSlideRegistry live checks', () => {
  const answering: AnySlideTypeDefinition['live'] = {
    acceptsResponses: true,
    allowAnswerChange: false,
    audienceConfig: () => ({}),
    createAggregator: aggregator,
  };

  it('refuses a type that accepts responses without a response schema', () => {
    expect(() => createSlideRegistry([fixture(answering, { response: null })])).toThrow(/fixture/);
  });

  it('refuses a type that accepts responses without createAggregator', () => {
    const live = {
      acceptsResponses: true,
      allowAnswerChange: false,
      audienceConfig: () => ({}),
    };

    expect(() => createSlideRegistry([fixture(live)])).toThrow(/fixture/);
  });

  it('allows a type without responses that accepts none', () => {
    const live = {
      acceptsResponses: false,
      allowAnswerChange: false,
      audienceConfig: () => ({}),
    };

    expect(() => createSlideRegistry([fixture(live, { response: null })])).not.toThrow();
  });
});

describe('content live definition', () => {
  const live = createSlideRegistry([content]).live('content');
  const slideConfig = { title: ' Hello ', body: 'Text' };

  it('takes no answers and has no time limit, aggregator or feedback', () => {
    expect([live.acceptsResponses, live.timeLimitMs, live.createAggregator, live.feedback]).toEqual(
      [false, undefined, undefined, undefined],
    );
  });

  it.each(['idle', 'open', 'closed', 'results'] as const)(
    'gives phones only the trimmed title in phase %s',
    (phase) => {
      expect(live.audienceConfig(slideConfig, phase)).toStrictEqual({ title: 'Hello' });
    },
  );

  it.each(['idle', 'open', 'closed', 'results'] as const)(
    'gives the big screen the title and the body in phase %s',
    (phase) => {
      expect(live.displayConfig(slideConfig, phase)).toStrictEqual({
        title: 'Hello',
        body: 'Text',
      });
    },
  );

  it('trims the body for the big screen', () => {
    expect(live.displayConfig({ title: 'Hello', body: ' Text \n' }, 'idle')).toStrictEqual({
      title: 'Hello',
      body: 'Text',
    });
  });

  it('never gives phones the body, also with an empty title', () => {
    expect(live.audienceConfig({ title: '', body: 'Text' }, 'idle')).toStrictEqual({ title: '' });
  });
});
