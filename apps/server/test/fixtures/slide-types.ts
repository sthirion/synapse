import {
  createSlideRegistry,
  defineSlideType,
  slideTypeDefinitions,
  type AnswerTiming,
  type AnySlideTypeDefinition,
  type ScoredAnswer,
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
    answer: ScoredAnswer,
  ) => { correct: boolean; choice: number; score?: number | null };
  createAggregator?: () => SlideAggregator<FixtureResponse, unknown>;
  acceptsResponse?: (config: z.output<typeof fixtureConfig>, response: FixtureResponse) => boolean;
  score?: (
    config: z.output<typeof fixtureConfig>,
    response: FixtureResponse,
    timing: AnswerTiming,
  ) => number;
  /** Replaces the limit read from the config; `null` leaves the member out. */
  timeLimitMs?: ((config: z.output<typeof fixtureConfig>) => number | null) | null;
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
    acceptsResponse,
    score,
    timeLimitMs = ({ limitMs }) => limitMs ?? null,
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
      ...(acceptsResponse ? { acceptsResponse } : {}),
      ...(score ? { score } : {}),
      ...(timeLimitMs ? { timeLimitMs } : {}),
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
 * same. `graded`: one answer, shared, feedback. `shared`: change allowed, shared, feedback.
 */
export const fixtureDefinitions: readonly AnySlideTypeDefinition[] = [
  ...slideTypeDefinitions,
  answeringType('answering'),
  answeringType('changeable', { allowAnswerChange: true }),
  answeringType('graded', { shareResultsWithAudience: true, feedback: gradeChoice }),
  answeringType('shared', {
    allowAnswerChange: true,
    shareResultsWithAudience: true,
    feedback: gradeChoice,
  }),
  broken,
];

export const fixtureRegistry = createSlideRegistry(fixtureDefinitions);

/**
 * The fixture types and `scored`: one answer of `choice * 100` points, and feedback that echoes the
 * stored score. For the server child process, which a test cannot hand its own slide types.
 */
export const scoredRegistry = createSlideRegistry([
  ...fixtureDefinitions,
  answeringType('scored', {
    score: (_config, { choice }) => choice * 100,
    feedback: ({ correct }, { choice }, { score }) => ({
      correct: choice === correct,
      choice,
      score,
    }),
  }),
]);

export type FixtureType =
  | 'content'
  | 'quiz'
  | 'poll'
  | 'answering'
  | 'changeable'
  | 'graded'
  | 'shared'
  | 'scored'
  | 'broken';
