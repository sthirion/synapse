import { z } from 'zod';
import {
  POLL_MAX_OPTIONS,
  POLL_MIN_OPTIONS,
  POLL_OPTION_MAX_LENGTH,
  POLL_QUESTION_MAX_LENGTH,
} from '../limits.js';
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
import { OPTION_TEXT_REQUIRED, QUESTION_REQUIRED, TOO_FEW_OPTIONS } from './quiz.js';
import { createRandomId } from './random-id.js';
import { defineSlideType } from './registry.js';

const option = z.strictObject({
  id: z.uuid(),
  text: cleanedTextSchema(POLL_OPTION_MAX_LENGTH),
});
export type PollOption = z.output<typeof option>;

const draftConfig = z.strictObject({
  title: cleanedTextSchema(POLL_QUESTION_MAX_LENGTH).default(''),
  options: optionList(option, POLL_MAX_OPTIONS),
  multiple: z.boolean().default(false),
  hideResults: z.boolean().default(false),
});
export type PollConfig = z.output<typeof draftConfig>;

/** Ready with a question, at least two options and no blank option. */
const config = draftConfig.superRefine(({ title, options }, context) => {
  const issue = (path: (string | number)[], message: string): void =>
    context.addIssue({ code: 'custom', path, message });
  if (title.trim() === '') issue(['title'], QUESTION_REQUIRED);
  options.forEach(({ text }, index) => {
    if (text.trim() === '') issue(['options', index, 'text'], OPTION_TEXT_REQUIRED);
  });
  if (options.length < POLL_MIN_OPTIONS) issue(['options'], TOO_FEW_OPTIONS);
});

const response = choiceResponse(POLL_MAX_OPTIONS);
export type PollResponse = ChoiceResponse;
export type PollResults = ChoiceResults;

/** What phones get, in every phase. */
export interface PollAudienceConfig {
  title: string;
  multiple: boolean;
  options: PollOption[];
}

/** What displays get. */
export interface PollDisplayConfig extends PollAudienceConfig {
  hideResults: boolean;
}

/** A new empty option. */
export const createPollOption = (): PollOption => ({ id: createRandomId(), text: '' });

const audienceConfig = ({ title, multiple, options }: PollConfig): PollAudienceConfig => ({
  title: trimmed(title),
  multiple: multiple === true,
  options: objectEntries(options).map(({ id, text }) => ({
    id: trimmed(id),
    text: trimmed(text),
  })),
});

export const poll = defineSlideType({
  type: 'poll',
  configVersion: 1,
  draftConfig,
  config,
  defaultConfig: () => ({
    title: '',
    options: [createPollOption(), createPollOption()],
    multiple: false,
    hideResults: false,
  }),
  response,
  live: {
    acceptsResponses: true,
    allowAnswerChange: true,
    shareResultsWithAudience: true,
    audienceConfig,
    displayConfig: (pollConfig: PollConfig): PollDisplayConfig => ({
      ...audienceConfig(pollConfig),
      // A value that cannot be read hides the results; a saved draft defaults to `false`.
      hideResults: pollConfig.hideResults !== false,
    }),
    createAggregator: ({ options }) => createChoiceAggregator(options),
    acceptsResponse: ({ options, multiple }, { optionIds }) => {
      const known = new Set(options.map(({ id }) => id));
      return (multiple || optionIds.length === 1) && optionIds.every((id) => known.has(id));
    },
  },
});
