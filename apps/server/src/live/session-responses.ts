import { isDeepStrictEqual } from 'node:util';
import type {
  CountsEvent,
  LiveAck,
  LiveErrorCode,
  Phase,
  ResolvedSlideLiveDefinition,
  RespondRequest,
  SessionContentSnapshot,
  SlideRegistry,
} from '@synapse/shared';
import { ZodError } from 'zod';
import type { Logger } from '../logger.js';
import { ResponseQueue, type Settled, type WaitingAnswer } from './response-queue.js';
import type { ResponseRepository } from './response-repository.js';
import { errorReason, safeError } from './safe-error.js';
import type { SessionRepository } from './session-repository.js';
import type { LiveClient } from './session-runtime.js';
import { SlideResults } from './slide-results.js';
import { Throttle } from './throttle.js';

export const COUNTS_THROTTLE_MS = 250;
export const RESULTS_THROTTLE_MS = 250;

export type Reply = (ack: LiveAck) => void;

export interface CurrentSlide {
  slide: SessionContentSnapshot['slides'][number];
  phase: Phase;
  deadline: number | null;
}

export interface SessionResponsesOptions {
  sessionId: string;
  repository: SessionRepository;
  responses: ResponseRepository;
  registry: SlideRegistry;
  logger: Logger;
  now: () => number;
  /** `undefined` in the lobby. */
  current: () => CurrentSlide | undefined;
  clients: () => Iterable<LiveClient>;
}

interface AnsweringSlide extends CurrentSlide {
  live: ResolvedSlideLiveDefinition;
}

interface Scoring {
  score: number | null;
  responseMs: number | null;
}

const UNSCORED: Scoring = { score: null, responseMs: null };

/** A `score` that is not an integer; the name is logged, the value is not. */
class InvalidScoreError extends Error {
  override name = 'InvalidScoreError';
}

const OK: LiveAck = { ok: true };
const refusal = (error: LiveErrorCode): LiveAck => ({ ok: false, error });

/** Plain JSON, so an answer compares and aggregates the same before and after it is stored. */
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

/**
 * The score and answer time of an answer received `at` on an open slide; nothing for a type without
 * `score`. Throws when the slide type does, or gives a score that is not an integer.
 */
function scoreAnswer(
  live: ResolvedSlideLiveDefinition,
  { slide, deadline }: CurrentSlide,
  response: unknown,
  at: number,
): Scoring {
  if (!live.score) return UNSCORED;
  const limit = live.timeLimitMs?.(slide.config) ?? null;
  // The deadline counts from the first opening, so `deadline - limit` is when the slide opened.
  const timing =
    limit === null || deadline === null
      ? { elapsedMs: 0, limitMs: null }
      : { elapsedMs: Math.min(Math.max(at - (deadline - limit), 0), limit), limitMs: limit };
  const score = live.score(slide.config, response, timing);
  if (!Number.isInteger(score)) throw new InvalidScoreError();
  return { score, responseMs: timing.limitMs === null ? null : timing.elapsedMs };
}

/**
 * The answers of one active session: intake, batched writes, the aggregate of the current slide,
 * and the `counts`, `results` and `feedback` events. Only `respond` throws; every other method
 * logs a failure, because what calls it has already happened.
 */
export class SessionResponses {
  private readonly queue: ResponseQueue;
  private readonly countsThrottle: Throttle;
  private readonly resultsThrottle: Throttle;
  private board: SlideResults | undefined;
  /** What every host holds; `undefined` when the next `counts` has to be sent anyway. */
  private sentCounts: CountsEvent | undefined;
  private disposed = false;
  /** While set, a log line holds only the event, the session id, counts and a reason. */
  private strict = false;

  constructor(private readonly options: SessionResponsesOptions) {
    const { sessionId, responses, logger, now } = options;
    this.queue = new ResponseQueue({
      write: (rows) => {
        responses.save(rows);
        logger.info('live_responses_stored', {
          sessionId,
          size: rows.length,
          ...(this.strict ? {} : { result: 'ok' }),
        });
      },
      onStored: (answers) => this.stored(answers),
      onBatchFailed: (size, error) =>
        logger.error('live_responses_batch_failed', {
          sessionId,
          size,
          ...this.describe(error),
        }),
      onAnswerFailed: ({ slideId, participantId }, error) =>
        this.failed('live_response_failed', error, { slideId, participantId }),
      onSettleFailed: (error) => this.failed('live_response_ack_failed', error),
    });
    this.countsThrottle = new Throttle(COUNTS_THROTTLE_MS, now, () => this.sendCounts());
    this.resultsThrottle = new Throttle(RESULTS_THROTTLE_MS, now, () => this.sendResults());
  }

  /**
   * The checks that depend on the slide, in their order, with no await anywhere: what is true at a
   * check is still true when the answer is accepted.
   */
  respond(participantId: string, { slideId, payload }: RespondRequest, reply: Reply): void {
    const { sessionId, registry, responses, now } = this.options;
    const current = this.options.current();
    if (current?.slide.id !== slideId) return reply(refusal('not_current_slide'));
    const { type } = current.slide;
    const live = registry.live(type);
    if (!live.acceptsResponses) return reply(refusal('answers_closed'));

    let parsed: unknown;
    try {
      parsed = asJson(registry.parseResponse(type, payload));
    } catch (error) {
      // A payload that does not fit is expected; anything else is the slide type failing.
      if (!(error instanceof ZodError)) {
        this.failed('live_response_schema_failed', error, { slideId, participantId });
      }
      return reply(refusal('invalid_response'));
    }

    // Not in the schema's `try`: every throw of the slide check is logged.
    try {
      if (live.acceptsResponse && !live.acceptsResponse(current.slide.config, parsed)) {
        return reply(refusal('invalid_response'));
      }
    } catch (error) {
      this.failed('live_response_check_failed', error, { slideId, participantId });
      return reply(refusal('invalid_response'));
    }

    const waiting = this.queue.find(participantId, slideId);
    const previous = waiting ?? responses.find(participantId, slideId);
    if (previous) {
      // An ack that depends on a waiting answer is sent once that one is stored, or never.
      const afterStored = (ack: LiveAck): void => {
        if (!waiting) return reply(ack);
        waiting.waiting.push((stored) => {
          if (stored) reply(ack);
        });
      };
      if (!live.allowAnswerChange) return afterStored(refusal('already_answered'));
      if (isDeepStrictEqual(previous.payload, parsed)) return afterStored(OK);
    }

    const at = now();
    const open = current.phase === 'open' && (current.deadline === null || at < current.deadline);
    if (!open) return reply(refusal('answers_closed'));

    let scoring: Scoring;
    try {
      scoring = scoreAnswer(live, current, parsed, at);
    } catch (error) {
      this.failed('live_response_score_failed', error, { slideId, participantId });
      return reply(refusal('invalid_response'));
    }

    const settled: Settled = (stored) => {
      if (stored) reply(OK);
    };
    this.queue.accept(
      {
        sessionId,
        slideId,
        participantId,
        payload: parsed,
        ...scoring,
        submittedAt: at,
        updatedAt: at,
      },
      !previous,
      settled,
    );
  }

  /** Stores the waiting answers, before anything that depends on them. */
  flush(): void {
    this.queue.flush();
  }

  /** Runs a step of a stop, a restore or an automatic ending with the short log lines. */
  strictly(step: () => void): void {
    const before = this.strict;
    this.strict = true;
    try {
      step();
    } finally {
      this.strict = before;
    }
  }

  /** Builds the results of the current slide from the stored answers, ahead of the first client. */
  restore(): void {
    this.guard('live_results_failed', () => void this.resultsBoard());
  }

  failed(event: string, error: unknown, ids: Record<string, string> = {}): void {
    this.options.logger.error(event, {
      sessionId: this.options.sessionId,
      ...(this.strict ? {} : ids),
      ...this.describe(error),
    });
  }

  /** The stored answers of the current slide or a slide about to be entered, by participant. */
  answersOf(slideId: string): Map<string, unknown> {
    const { sessionId, responses } = this.options;
    return new Map(
      responses
        .listForSlide(sessionId, slideId)
        .map(({ participantId, payload }) => [participantId, payload]),
    );
  }

  answerOf(participantId: string, slideId: string): unknown {
    return this.options.responses.find(participantId, slideId)?.payload ?? null;
  }

  /** After the `state` of a change is sent. */
  changed({ slideChanged, revealed }: { slideChanged: boolean; revealed: boolean }): void {
    if (!slideChanged && !revealed) return;
    this.guard('live_results_failed', () => {
      if (slideChanged) {
        this.board = undefined;
        // A new slide sends its counts even when the numbers are the same.
        this.sentCounts = undefined;
        this.countsThrottle.request();
      }
      const board = this.resultsBoard();
      if (revealed) {
        this.sendFeedback();
        if (board) board.sentToAudience = undefined;
      }
      this.resultsThrottle.request();
    });
  }

  /** Brings one socket up to date, outside the throttles. */
  connected(client: LiveClient): void {
    const { identity } = client;
    if (identity.role === 'host') {
      this.guard('live_counts_failed', () => {
        const counts = this.counts();
        client.send('counts', counts);
        // This host differs from the others, so the next broadcast may not be skipped.
        if (!isDeepStrictEqual(counts, this.sentCounts)) this.sentCounts = undefined;
      });
    }
    const current = this.options.current();
    if (identity.role === 'participant') {
      if (current?.phase !== 'results') return;
      this.guard('live_feedback_failed', () => this.sendFeedback(client));
    }
    this.guard('live_results_failed', () => {
      const slide = this.answeringSlide();
      if (!slide) return;
      if (identity.role === 'participant' && !slide.live.shareResultsWithAudience) return;
      const board = this.resultsBoard();
      if (!board) return;
      if (board.broken) board.rebuild();
      const json = board.read();
      if (json === undefined) return;
      this.sendResultsTo(client, board.slideId, json);
      // As for counts: this socket differs from its group, so the next broadcast may not be skipped.
      if (identity.role === 'participant') {
        if (json !== board.sentToAudience) board.sentToAudience = undefined;
      } else if (json !== board.sentToStaff) {
        board.sentToStaff = undefined;
      }
    });
  }

  countsChanged(): void {
    if (!this.disposed) this.countsThrottle.request();
  }

  /** After a participant was removed or restored: their answers leave or join the results. */
  statusChanged(participantId: string, status: 'active' | 'removed'): void {
    this.guard('live_results_failed', () => {
      const current = this.options.current();
      if (!current) return;
      const answer = this.options.responses
        .listForParticipant(participantId)
        .find(({ slideId }) => slideId === current.slide.id);
      const board = answer && this.resultsBoard();
      if (!board) return;
      if (status === 'removed') board.remove(participantId);
      else board.add(participantId, answer?.payload);
      this.resultsThrottle.request();
    });
  }

  /** Stops the timers and drops the waiting answers. */
  dispose(): void {
    this.disposed = true;
    this.queue.clear();
    this.countsThrottle.cancel();
    this.resultsThrottle.cancel();
  }

  private stored(answers: readonly WaitingAnswer[]): void {
    const slideId = this.options.current()?.slide.id;
    const onSlide = answers.filter((answer) => answer.slideId === slideId);
    if (answers.some((answer) => answer.isNew)) this.countsThrottle.request();
    const board = onSlide.length > 0 ? this.resultsBoard() : undefined;
    if (!board) return;
    for (const { participantId, payload } of onSlide) board.add(participantId, payload);
    this.resultsThrottle.request();
  }

  private answeringSlide(): AnsweringSlide | undefined {
    const current = this.options.current();
    if (!current) return undefined;
    const live = this.options.registry.live(current.slide.type);
    return live.acceptsResponses ? { ...current, live } : undefined;
  }

  private resultsBoard(): SlideResults | undefined {
    const current = this.answeringSlide();
    if (!current) return undefined;
    const { slide, live } = current;
    if (this.board?.slideId !== slide.id) {
      this.board = new SlideResults(slide.id, {
        create: () => {
          if (!live.createAggregator) throw new Error('The slide type has no aggregator.');
          return live.createAggregator(slide.config);
        },
        answers: () => this.options.responses.listForSlide(this.options.sessionId, slide.id),
        failed: (error) => this.failed('live_aggregator_failed', error, { slideId: slide.id }),
      });
    }
    return this.board;
  }

  private counts(): { participants: number; responses: number } {
    const { sessionId, repository, responses } = this.options;
    const slideId = this.options.current()?.slide.id;
    return {
      participants: repository.countActiveParticipants(sessionId),
      responses: slideId === undefined ? 0 : responses.countForSlide(sessionId, slideId),
    };
  }

  private sendCounts(): void {
    this.guard('live_counts_failed', () => {
      const counts = this.counts();
      // A removal and a restore within one window change nothing.
      if (isDeepStrictEqual(counts, this.sentCounts)) return;
      this.sentCounts = counts;
      for (const client of this.options.clients()) {
        if (client.identity.role === 'host') client.send('counts', counts);
      }
    });
  }

  private sendResults(): void {
    this.guard('live_results_failed', () => {
      const current = this.answeringSlide();
      const board = this.resultsBoard();
      const json = board?.read();
      if (!current || !board || json === undefined) return;
      const toStaff = json !== board.sentToStaff;
      const toAudience =
        current.phase === 'results' &&
        current.live.shareResultsWithAudience === true &&
        json !== board.sentToAudience;
      if (toStaff) board.sentToStaff = json;
      if (toAudience) board.sentToAudience = json;
      for (const client of this.options.clients()) {
        const wanted = client.identity.role === 'participant' ? toAudience : toStaff;
        if (wanted) this.sendResultsTo(client, board.slideId, json);
      }
    });
  }

  private sendResultsTo(client: LiveClient, slideId: string, json: string): void {
    client.send('results', { slideId, results: JSON.parse(json) as unknown });
  }

  /** Each participant's own feedback, to one socket or to all participant sockets. */
  private sendFeedback(only?: LiveClient): void {
    const current = this.answeringSlide();
    const feedback = current?.live.feedback;
    if (!current || !feedback) return;
    const { id: slideId, config } = current.slide;
    const { sessionId, responses } = this.options;
    const answers = new Map(
      responses.listForSlide(sessionId, slideId).map((row) => [row.participantId, row]),
    );
    for (const client of only ? [only] : this.options.clients()) {
      const { identity } = client;
      if (identity.role !== 'participant') continue;
      const { participantId } = identity;
      const answer = answers.get(participantId);
      if (!answer) continue;
      // One failure costs that participant their feedback, and nobody else.
      try {
        const { payload, score } = answer;
        const own = feedback.call(current.live, config, payload, { score });
        client.send('feedback', { slideId, feedback: own });
      } catch (error) {
        this.failed('live_feedback_failed', error, { slideId, participantId });
      }
    }
  }

  private guard(event: string, action: () => void): void {
    if (this.disposed) return;
    try {
      action();
    } catch (error) {
      this.failed(event, error);
    }
  }

  private describe(error: unknown): Record<string, unknown> {
    return this.strict ? { reason: errorReason(error) } : { error: safeError(error) };
  }
}
