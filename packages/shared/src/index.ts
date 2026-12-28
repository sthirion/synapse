export { ApiError, ApiErrorCode, ApiErrorDetail } from './api-error.js';
export * from './auth/index.js';
export { HealthResponse } from './health.js';
export * from './limits.js';
export * from './live/index.js';
export type {
  AnswerTiming,
  ResolvedSlideLiveDefinition,
  ScoredAnswer,
  SlideAggregator,
  SlideLiveDefinition,
} from './slides/live.js';
export * from './presentations/index.js';
export * from './workspaces/index.js';
export { cleanText, cleanedTextSchema, codePointLength } from './text.js';
export { ConfigIssue } from './slides/config-issue.js';
export { content } from './slides/content.js';
export { slideTypeDefinitions } from './slides/definitions.js';
export { createPollOption, poll } from './slides/poll.js';
export type {
  PollAudienceConfig,
  PollConfig,
  PollDisplayConfig,
  PollOption,
  PollResponse,
  PollResults,
} from './slides/poll.js';
export {
  CORRECT_OPTION_REQUIRED,
  OPTION_TEXT_REQUIRED,
  QUESTION_REQUIRED,
  TOO_FEW_OPTIONS,
  createQuizOption,
  quiz,
} from './slides/quiz.js';
export type {
  QuizConfig,
  QuizFeedback,
  QuizOption,
  QuizResponse,
  QuizResults,
  QuizRoleConfig,
} from './slides/quiz.js';
export { createRandomId } from './slides/random-id.js';
export { UnknownSlideTypeError, createSlideRegistry, defineSlideType } from './slides/registry.js';
export type {
  AnySlideTypeDefinition,
  ParsedDraft,
  SlideRegistry,
  SlideTypeDefinition,
} from './slides/registry.js';
