import {
  createSlideRegistry,
  defineSlideType,
  slideTypeDefinitions,
  type AnySlideTypeDefinition,
  type SlideAggregator,
} from '@synapse/shared';
import { z } from 'zod';

/** Slide types for the server tests only; the build and the running server never load this. */
export const fixtureConfig = z.looseObject({
  title: z.unknown().optional(),
  limitMs: z.number().optional(),
  correct: z.number().optional(),
});

/** `text` is trimmed, so the stored answer can differ from what was sent. */
export const fixtureResponse = z.strictObject({
  choice: z.number().int(),
  text: z.string().trim().optional(),
});
export type FixtureResponse = z.output<typeof fixtureResponse>;

export interface FixtureResults {
  /** Number of answers per choice. */
  votes: Record<string, number>;
  total: number;
}

export function countingAggregator(): SlideAggregator<FixtureResponse, FixtureResults> {
  const answers = new Map<string, FixtureResponse>();
  return {
    add: (participantId, response) => void answers.set(participantId, response),
    remove: (participantId) => void answers.delete(participantId),
    results: () => {
      const votes: Record<string, number> = {};
      for (const { choice } of answers.values()) votes[choice] = (votes[choice] ?? 0) + 1;
      return { votes, total: answers.size };
    },
  };
}

export interface AnsweringOptions {
  response?: z.ZodType<FixtureResponse>;
  allowAnswerChange?: boolean;
  shareResultsWithAudience?: boolean;
  feedback?: (
    config: z.output<typeof fixtureConfig>,
    response: FixtureResponse,
  ) => { correct: boolean; choice: number };
  createAggregator?: () => SlideAggregator<FixtureResponse, unknown>;
}

const gradeChoice: NonNullable<AnsweringOptions['feedback']> = ({ correct }, { choice }) => ({
  correct: choice === correct,
  choice,
});

/** An answering type; `limitMs` in its config is the time limit, and `secret` never leaves. */
export function answeringType(
  type: string,
  {
    response = fixtureResponse,
    allowAnswerChange = false,
    shareResultsWithAudience,
    feedback,
    createAggregator = countingAggregator,
  }: AnsweringOptions = {},
): AnySlideTypeDefinition {
  return defineSlideType({
    type,
    configVersion: 1,
    draftConfig: fixtureConfig,
    config: fixtureConfig,
    defaultConfig: () => ({}),
    response,
    live: {
      acceptsResponses: true,
      allowAnswerChange,
      ...(shareResultsWithAudience === undefined ? {} : { shareResultsWithAudience }),
      ...(feedback ? { feedback } : {}),
      timeLimitMs: ({ limitMs }) => limitMs ?? null,
      // The secret of the config never appears in either copy.
      audienceConfig: ({ title }, phase) => ({ title, phase }),
      displayConfig: ({ title }, phase) => ({ title, phase, big: true }),
      createAggregator,
    },
  });
}

/** Cannot build its audience view. */
const broken = defineSlideType({
  type: 'broken',
  configVersion: 1,
  draftConfig: fixtureConfig,
  config: fixtureConfig,
  defaultConfig: () => ({}),
  response: null,
  live: {
    acceptsResponses: false,
    allowAnswerChange: false,
    audienceConfig: () => {
      throw new Error('marker-slide-text');
    },
  },
});

/**
 * `answering`: one answer, not shared, no feedback. `changeable`: change allowed, otherwise the
 * same. `quiz`: one answer, shared, feedback. `poll`: change allowed, shared, feedback.
 */
export const fixtureDefinitions: readonly AnySlideTypeDefinition[] = [
  ...slideTypeDefinitions,
  answeringType('answering'),
  answeringType('changeable', { allowAnswerChange: true }),
  answeringType('quiz', { shareResultsWithAudience: true, feedback: gradeChoice }),
  answeringType('poll', {
    allowAnswerChange: true,
    shareResultsWithAudience: true,
    feedback: gradeChoice,
  }),
  broken,
];

export const fixtureRegistry = createSlideRegistry(fixtureDefinitions);

export type FixtureType = 'content' | 'answering' | 'changeable' | 'quiz' | 'poll' | 'broken';
