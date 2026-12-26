/** A slide type that takes one answer, known only to the load test's own server. */
import { defineSlideType } from '@synapse/shared';
import { z } from 'zod';
import { LOAD_SLIDE_TYPE } from './load-report.mjs';

export const OPTION_COUNT = 4;

const config = z.strictObject({});
const response = z.strictObject({
  option: z
    .number()
    .int()
    .min(0)
    .max(OPTION_COUNT - 1),
});

function createAggregator() {
  const answers = new Map();
  return {
    add: (participantId, { option }) => void answers.set(participantId, option),
    remove: (participantId) => void answers.delete(participantId),
    results() {
      const counts = new Array(OPTION_COUNT).fill(0);
      for (const option of answers.values()) counts[option] += 1;
      return { counts };
    },
  };
}

export const loadSlideType = defineSlideType({
  type: LOAD_SLIDE_TYPE,
  configVersion: 1,
  draftConfig: config,
  config,
  defaultConfig: () => ({}),
  response,
  live: {
    acceptsResponses: true,
    allowAnswerChange: false,
    audienceConfig: () => ({}),
    createAggregator,
  },
});
