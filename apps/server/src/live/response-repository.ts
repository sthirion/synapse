import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { participants, responses } from '../db/schema.js';

/** An answer to store; the times are milliseconds since the epoch. */
export interface ResponseWrite {
  sessionId: string;
  slideId: string;
  participantId: string;
  payload: unknown;
  /** `null` for a type that does not score. */
  score: number | null;
  /** `null` without a score or a time limit. */
  responseMs: number | null;
  submittedAt: number;
  updatedAt: number;
}

export interface SlideResponseRow {
  participantId: string;
  payload: unknown;
  score: number | null;
}

/** An active participant's sums over some slides; no answer and `null` count as 0. */
export interface PlayerTotalRow {
  participantId: string;
  nickname: string;
  nicknameKey: string;
  total: number;
  timeMs: number;
}

/** The only code that touches the responses table. */
export interface ResponseRepository {
  find(participantId: string, slideId: string): { payload: unknown } | undefined;
  /** Answers of active participants only, by first submission, then id. */
  listForSlide(sessionId: string, slideId: string): SlideResponseRow[];
  /** Counts active participants only. */
  countForSlide(sessionId: string, slideId: string): number;
  listForParticipant(participantId: string): { slideId: string; payload: unknown }[];
  /** One row for every active participant of the session, in one query. */
  listTotals(sessionId: string, slideIds: readonly string[]): PlayerTotalRow[];
  /**
   * Stores all rows in one transaction. A second answer replaces the payload, score, answer time
   * and `updatedAt`, and keeps `submittedAt`.
   */
  save(rows: readonly ResponseWrite[]): void;
}

export function createResponseRepository(db: Database): ResponseRepository {
  const activeOnSlide = (sessionId: string, slideId: string) =>
    and(
      eq(responses.sessionId, sessionId),
      eq(responses.slideId, slideId),
      eq(participants.status, 'active'),
    );
  const itsParticipant = eq(participants.id, responses.participantId);

  return {
    find(participantId, slideId) {
      return db
        .select({ payload: responses.payload })
        .from(responses)
        .where(and(eq(responses.participantId, participantId), eq(responses.slideId, slideId)))
        .get();
    },

    listForSlide(sessionId, slideId) {
      return db
        .select({
          participantId: responses.participantId,
          payload: responses.payload,
          score: responses.score,
        })
        .from(responses)
        .innerJoin(participants, itsParticipant)
        .where(activeOnSlide(sessionId, slideId))
        .orderBy(asc(responses.submittedAt), asc(responses.id))
        .all();
    },

    countForSlide(sessionId, slideId) {
      const row = db
        .select({ total: count() })
        .from(responses)
        .innerJoin(participants, itsParticipant)
        .where(activeOnSlide(sessionId, slideId))
        .get();
      return row?.total ?? 0;
    },

    listForParticipant(participantId) {
      return db
        .select({ slideId: responses.slideId, payload: responses.payload })
        .from(responses)
        .where(eq(responses.participantId, participantId))
        .all();
    },

    listTotals(sessionId, slideIds) {
      return db
        .select({
          participantId: participants.id,
          nickname: participants.nickname,
          nicknameKey: participants.nicknameKey,
          total: sql<number>`coalesce(sum(${responses.score}), 0)`,
          timeMs: sql<number>`coalesce(sum(${responses.responseMs}), 0)`,
        })
        .from(participants)
        .leftJoin(responses, and(itsParticipant, inArray(responses.slideId, [...slideIds])))
        .where(and(eq(participants.sessionId, sessionId), eq(participants.status, 'active')))
        .groupBy(participants.id)
        .all();
    },

    save(rows) {
      db.transaction((tx) => {
        for (const row of rows) {
          tx.insert(responses)
            .values({
              ...row,
              id: randomUUID(),
              submittedAt: new Date(row.submittedAt),
              updatedAt: new Date(row.updatedAt),
            })
            .onConflictDoUpdate({
              target: [responses.participantId, responses.slideId],
              set: {
                payload: sql`excluded.payload`,
                score: sql`excluded.score`,
                responseMs: sql`excluded.response_ms`,
                updatedAt: sql`excluded.updated_at`,
              },
            })
            .run();
        }
      });
    },
  };
}
