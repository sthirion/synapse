import type { Phase } from '../live/phase.js';

export interface SlideAggregator<TResponse, TResults> {
  /** Also replaces a changed answer. */
  add(participantId: string, response: TResponse): void;
  /** Must accept an unknown participant: it is also called to take back an `add` that threw. */
  remove(participantId: string): void;
  results(): TResults;
}

/** The answer time as the server measured it; without a time limit `elapsedMs` is 0. */
export interface AnswerTiming {
  readonly elapsedMs: number;
  readonly limitMs: number | null;
}

/** What is stored with an answer; `score` is `null` when none was given. */
export interface ScoredAnswer {
  readonly score: number | null;
}

/**
 * How a slide type behaves in a live session; pure functions, no I/O. The members use method
 * syntax so that a definition with a narrow config type still fits the registry's list.
 */
export interface SlideLiveDefinition<TConfig, TResponse, TResults, TFeedback> {
  acceptsResponses: boolean;
  /** Whether an answer may change while the phase is `open`. */
  allowAnswerChange: boolean;
  /** `null` means no timer. */
  timeLimitMs?(config: TConfig): number | null;
  /** What phones may see. */
  audienceConfig(config: TConfig, phase: Phase): unknown;
  /** What the big screen may see; without it, the same as `audienceConfig`. */
  displayConfig?(config: TConfig, phase: Phase): unknown;
  createAggregator?(config: TConfig): SlideAggregator<TResponse, TResults>;
  /** Phones get the results in phase `results`. */
  shareResultsWithAudience?: boolean;
  /** `false` refuses an answer that fits the schema but not this slide's config. */
  acceptsResponse?(config: TConfig, response: TResponse): boolean;
  /** The points of an accepted answer, as an integer. */
  score?(config: TConfig, response: TResponse, timing: AnswerTiming): number;
  /** A participant's own feedback in phase `results`. */
  feedback?(config: TConfig, response: TResponse, answer: ScoredAnswer): TFeedback;
}

/** A live definition as the engine reads it: `displayConfig` is always there. */
export type ResolvedSlideLiveDefinition = SlideLiveDefinition<
  unknown,
  unknown,
  unknown,
  unknown
> & {
  displayConfig(config: unknown, phase: Phase): unknown;
};

/** For types without a live part: no answers, and no part of the config ever leaves the server. */
const NO_LIVE_PART: SlideLiveDefinition<unknown, unknown, unknown, unknown> = {
  acceptsResponses: false,
  allowAnswerChange: false,
  audienceConfig: () => ({}),
};

export function resolveSlideLive(
  live: SlideLiveDefinition<unknown, unknown, unknown, unknown> = NO_LIVE_PART,
): ResolvedSlideLiveDefinition {
  return {
    ...live,
    displayConfig:
      live.displayConfig ?? ((config, phase): unknown => live.audienceConfig(config, phase)),
  };
}
