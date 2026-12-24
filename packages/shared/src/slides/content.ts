import { z } from 'zod';
import { CONTENT_BODY_MAX_LENGTH, CONTENT_TITLE_MAX_LENGTH } from '../limits.js';
import { cleanedTextSchema } from '../text.js';
import { defineSlideType } from './registry.js';

export const TITLE_OR_BODY_REQUIRED = 'title_or_body_required';

const draftConfig = z.strictObject({
  title: cleanedTextSchema(CONTENT_TITLE_MAX_LENGTH).default(''),
  body: cleanedTextSchema(CONTENT_BODY_MAX_LENGTH).default(''),
});

/** Ready when the title or the body holds something besides white space. */
const config = draftConfig.refine(
  (value) => value.title.trim() !== '' || value.body.trim() !== '',
  { path: ['title'], message: TITLE_OR_BODY_REQUIRED },
);

export const content = defineSlideType({
  type: 'content',
  configVersion: 1,
  draftConfig,
  config,
  defaultConfig: () => ({ title: '', body: '' }),
  response: null,
  live: {
    acceptsResponses: false,
    allowAnswerChange: false,
    // The body is for the big screen only; phones get the title.
    audienceConfig: ({ title }) => ({ title: title.trim() }),
    displayConfig: ({ title, body }) => ({ title: title.trim(), body: body.trim() }),
  },
});
