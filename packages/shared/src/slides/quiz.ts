import { z } from 'zod';
import {
  QUIZ_MAX_OPTIONS,
  QUIZ_MIN_OPTIONS,
  QUIZ_OPTION_MAX_LENGTH,
  QUIZ_QUESTION_MAX_LENGTH,
  QUIZ_TIME_LIMIT_DEFAULT_SECONDS,
  QUIZ_TIME_LIMIT_MAX_SECONDS,
  QUIZ_TIME_LIMIT_MIN_SECONDS,
} from '../limits.js';
import type { Phase } from '../live/phase.js';
import { cleanedTextSchema } from '../text.js';
import {
  choiceResponse,
  createChoiceAggregator,
  objectEntries,
  optionList,
  trimmed,
  type ChoiceResponse,
  type ChoiceResults,
} from './choices.js';
import { createRandomId } from './random-id.js';
import { defineSlideType } from './registry.js';

export const QUESTION_REQUIRED = 'question_required';
export const OPTION_TEXT_REQUIRED = 'option_text_required';
export const TOO_FEW_OPTIONS = 'too_few_options';
export const CORRECT_OPTION_REQUIRED = 'correct_option_required';

const MAX_SCORE = 1000;
/** How much of the score an answer at the very end of the time limit has lost. */
const TIME_PENALTY = 500;

const option = z.strictObject({
  id: z.uuid(),
  text: cleanedTextSchema(QUIZ_OPTION_MAX_LENGTH),
  correct: z.boolean(),
});
export type QuizOption = z.output<typeof option>;

const draftConfig = z.strictObject({
  title: cleanedTextSchema(QUIZ_QUESTION_MAX_LENGTH).default(''),
  options: optionList(option, QUIZ_MAX_OPTIONS),
  timeLimitSeconds: z
    .int()
    .min(QUIZ_TIME_LIMIT_MIN_SECONDS)
    .max(QUIZ_TIME_LIMIT_MAX_SECONDS)
    .default(QUIZ_TIME_LIMIT_DEFAULT_SECONDS),
});
export type QuizConfig = z.output<typeof draftConfig>;

/** Ready with a question, at least two options, no blank option and a correct one. */
const config = draftConfig.superRefine(({ title, options }, context) => {
  const issue = (path: (string | number)[], message: string): void =>
    context.addIssue({ code: 'custom', path, message });
  if (title.trim() === '') issue(['title'], QUESTION_REQUIRED);
  options.forEach(({ text }, index) => {
    if (text.trim() === '') issue(['options', index, 'text'], OPTION_TEXT_REQUIRED);
  });
  if (options.length < QUIZ_MIN_OPTIONS) issue(['options'], TOO_FEW_OPTIONS);
  else if (!options.some(({ correct }) => correct)) issue(['options'], CORRECT_OPTION_REQUIRED);
});

const response = choiceResponse(QUIZ_MAX_OPTIONS);
export type QuizResponse = ChoiceResponse;

/** What phones and displays get; `correct` is there in phase `results` only. */
export interface QuizRoleConfig {
  title: string;
  /** More than one option is correct, so several may be chosen. */
  multiple: boolean;
  options: { id: string; text: string; correct?: boolean }[];
}

export type QuizResults = ChoiceResults;

export interface QuizFeedback {
  correct: boolean;
  points: number;
}

/** A new empty option. */
export const createQuizOption = (): QuizOption => ({
  id: createRandomId(),
  text: '',
  correct: false,
});

const correctIds = ({ options }: QuizConfig): string[] =>
  options.filter(({ correct }) => correct).map(({ id }) => id);

/** The chosen ids are the correct set, in any order. */
function isExact(quiz: QuizConfig, { optionIds }: QuizResponse): boolean {
  const correct = new Set(correctIds(quiz));
  return optionIds.length === correct.size && optionIds.every((id) => correct.has(id));
}

/**
 * The copy of the config for phones and displays. A host's big screen runs this in the browser on
 * the config as received, so a missing question or a non-list of options is left empty.
 */
function roleConfig({ title, options }: QuizConfig, phase: Phase): QuizRoleConfig {
  const list = objectEntries(options);
  return {
    title: trimmed(title),
    multiple: list.filter(({ correct }) => correct === true).length > 1,
    options: list.map(({ id, text, correct }) => ({
      id: trimmed(id),
      text: trimmed(text),
      ...(phase === 'results' ? { correct: correct === true } : {}),
    })),
  };
}

export const quiz = defineSlideType({
  type: 'quiz',
  configVersion: 1,
  draftConfig,
  config,
  defaultConfig: () => ({
    title: '',
    options: [createQuizOption(), createQuizOption()],
    timeLimitSeconds: QUIZ_TIME_LIMIT_DEFAULT_SECONDS,
  }),
  response,
  live: {
    acceptsResponses: true,
    allowAnswerChange: false,
    shareResultsWithAudience: false,
    timeLimitMs: ({ timeLimitSeconds }) => timeLimitSeconds * 1000,
    audienceConfig: roleConfig,
    displayConfig: roleConfig,
    createAggregator: ({ options }) => createChoiceAggregator(options),
    acceptsResponse: (quizConfig, { optionIds }) => {
      const known = new Set(quizConfig.options.map(({ id }) => id));
      const oneAnswerOnly = correctIds(quizConfig).length === 1;
      return (!oneAnswerOnly || optionIds.length === 1) && optionIds.every((id) => known.has(id));
    },
    score: (quizConfig, answer, { elapsedMs, limitMs }) => {
      if (!isExact(quizConfig, answer)) return 0;
      const used = limitMs === null ? 0 : elapsedMs / limitMs;
      return Math.round(MAX_SCORE - TIME_PENALTY * used);
    },
    feedback: (quizConfig, answer, { score }): QuizFeedback => ({
      correct: isExact(quizConfig, answer),
      points: score ?? 0,
    }),
  },
});
