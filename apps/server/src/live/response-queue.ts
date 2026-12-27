import type { ResponseWrite } from './response-repository.js';

export const RESPONSE_FLUSH_MS = 25;
export const RESPONSE_BATCH_SIZE = 100;

/** Called once the answer a message waits for is stored, or cannot be. */
export type Settled = (stored: boolean) => void;

export interface WaitingAnswer extends ResponseWrite {
  /** Whether the participant had no stored answer for the slide when the first one was accepted. */
  isNew: boolean;
  waiting: Settled[];
}

export interface ResponseQueueOptions {
  /** Stores all rows or none, and throws then. */
  write: (rows: readonly ResponseWrite[]) => void;
  onStored: (answers: readonly WaitingAnswer[]) => void;
  onBatchFailed: (size: number, error: unknown) => void;
  onAnswerFailed: (answer: WaitingAnswer, error: unknown) => void;
  /** An ack or `onStored` threw; the other messages of the batch still get theirs. */
  onSettleFailed: (error: unknown) => void;
}

const keyOf = (participantId: string, slideId: string): string => `${participantId}:${slideId}`;

/**
 * The accepted answers of one session that are not stored yet, one per participant and slide. A
 * batch is written 25 ms after its first answer, or as soon as 100 are waiting.
 */
export class ResponseQueue {
  private readonly answers = new Map<string, WaitingAnswer>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: ResponseQueueOptions) {}

  find(participantId: string, slideId: string): WaitingAnswer | undefined {
    return this.answers.get(keyOf(participantId, slideId));
  }

  /** A second answer of the same participant and slide replaces the waiting one. */
  accept(answer: ResponseWrite, isNew: boolean, settled: Settled): void {
    const key = keyOf(answer.participantId, answer.slideId);
    const waiting = this.answers.get(key);
    if (waiting) {
      waiting.payload = answer.payload;
      waiting.score = answer.score;
      waiting.responseMs = answer.responseMs;
      waiting.updatedAt = answer.updatedAt;
      waiting.waiting.push(settled);
      return;
    }
    this.answers.set(key, { ...answer, isNew, waiting: [settled] });
    if (this.answers.size >= RESPONSE_BATCH_SIZE) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), RESPONSE_FLUSH_MS);
  }

  /** Stores what is waiting. Never throws. */
  flush(): void {
    this.stopTimer();
    if (this.answers.size === 0) return;
    const batch = [...this.answers.values()];
    this.answers.clear();
    const stored = this.writeBatch(batch);
    for (const answer of batch) {
      for (const settled of answer.waiting) this.guard(() => settled(stored.has(answer)));
    }
    if (stored.size > 0) this.guard(() => this.options.onStored([...stored]));
  }

  /** Drops what is waiting, without a word to anyone. */
  clear(): void {
    this.stopTimer();
    this.answers.clear();
  }

  private writeBatch(batch: WaitingAnswer[]): Set<WaitingAnswer> {
    const row = (answer: WaitingAnswer): ResponseWrite => ({
      sessionId: answer.sessionId,
      slideId: answer.slideId,
      participantId: answer.participantId,
      payload: answer.payload,
      score: answer.score,
      responseMs: answer.responseMs,
      submittedAt: answer.submittedAt,
      updatedAt: answer.updatedAt,
    });
    try {
      this.options.write(batch.map(row));
      return new Set(batch);
    } catch (error) {
      this.guard(() => this.options.onBatchFailed(batch.length, error));
    }
    // Once each on its own, so one bad answer does not lose the others.
    const stored = new Set<WaitingAnswer>();
    for (const answer of batch) {
      try {
        this.options.write([row(answer)]);
        stored.add(answer);
      } catch (error) {
        this.guard(() => this.options.onAnswerFailed(answer, error));
      }
    }
    return stored;
  }

  private guard(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.options.onSettleFailed(error);
    }
  }

  private stopTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
