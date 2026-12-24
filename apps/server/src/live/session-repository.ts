import type { SessionContentSnapshot, SessionState } from '@synapse/shared';
import { and, asc, count, desc, eq, ne } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { participants, sessionImages, sessions, users } from '../db/schema.js';

export type SessionStatus = 'lobby' | 'live' | 'ended';
export type ParticipantStatus = 'active' | 'removed';

/** A session as the host routes need it (no snapshot, no state). */
export interface SessionRow {
  id: string;
  title: string;
  status: SessionStatus;
  joinCode: string | null;
  hostUserId: string | null;
  startedAt: Date;
}

export interface ActiveSessionListRow extends SessionRow {
  hostName: string | null;
  participantCount: number;
}

export interface NewSessionRow {
  id: string;
  workspaceId: string;
  presentationId: string;
  hostUserId: string;
  joinCode: string;
  title: string;
  contentSnapshot: SessionContentSnapshot;
  state: SessionState;
  startedAt: Date;
}

/** An active session found by its join code. */
export interface JoinableSessionRow {
  id: string;
  title: string;
  state: SessionState;
}

export interface ParticipantRow {
  id: string;
  nickname: string;
  status: ParticipantStatus;
}

export interface NewParticipantRow {
  id: string;
  sessionId: string;
  nickname: string;
  nicknameKey: string;
  tokenHash: string;
  joinedAt: Date;
}

/** The only code that touches the session, participant and session image tables. */
export interface SessionRepository {
  findActiveIdByPresentation(presentationId: string): string | undefined;
  isJoinCodeActive(joinCode: string): boolean;
  insert(session: NewSessionRow): void;
  insertImages(sessionId: string, imageIds: readonly string[]): void;
  find(workspaceId: string, sessionId: string): SessionRow | undefined;
  /** Active sessions of one workspace, newest first, ties by id. */
  listActive(workspaceId: string): ActiveSessionListRow[];
  end(sessionId: string, at: Date, reason: 'host'): void;
  setDisplayTokenHash(sessionId: string, tokenHash: string): void;
  findActiveByJoinCode(joinCode: string): JoinableSessionRow | undefined;
  findActiveIdByDisplayTokenHash(tokenHash: string): string | undefined;
  findParticipantByToken(sessionId: string, tokenHash: string): ParticipantRow | undefined;
  countActiveParticipants(sessionId: string): number;
  /** Also true for the key of a removed participant: the nickname stays reserved. */
  isNicknameTaken(sessionId: string, nicknameKey: string): boolean;
  insertParticipant(participant: NewParticipantRow): void;
  /** Runs synchronously: no await inside. */
  transaction<Result>(work: (repository: SessionRepository) => Result): Result;
}

const sessionColumns = {
  id: sessions.id,
  title: sessions.title,
  status: sessions.status,
  joinCode: sessions.joinCode,
  hostUserId: sessions.hostUserId,
  startedAt: sessions.startedAt,
};

const notEnded = ne(sessions.status, 'ended');

function build(db: Database): SessionRepository {
  return {
    findActiveIdByPresentation(presentationId) {
      return db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.presentationId, presentationId), notEnded))
        .get()?.id;
    },

    isJoinCodeActive(joinCode) {
      const row = db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.joinCode, joinCode), notEnded))
        .get();
      return row !== undefined;
    },

    insert(session) {
      db.insert(sessions)
        .values({ ...session, mode: 'live', status: 'lobby' })
        .run();
    },

    insertImages(sessionId, imageIds) {
      for (const imageId of imageIds) {
        db.insert(sessionImages).values({ sessionId, imageId }).run();
      }
    },

    find(workspaceId, sessionId) {
      return db
        .select(sessionColumns)
        .from(sessions)
        .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.id, sessionId)))
        .get();
    },

    listActive(workspaceId) {
      return db
        .select({
          ...sessionColumns,
          hostName: users.displayName,
          participantCount: count(participants.id),
        })
        .from(sessions)
        .leftJoin(users, eq(users.id, sessions.hostUserId))
        .leftJoin(
          participants,
          and(eq(participants.sessionId, sessions.id), eq(participants.status, 'active')),
        )
        .where(and(eq(sessions.workspaceId, workspaceId), notEnded))
        .groupBy(sessions.id)
        .orderBy(desc(sessions.startedAt), asc(sessions.id))
        .all();
    },

    end(sessionId, at, reason) {
      db.update(sessions)
        .set({ status: 'ended', joinCode: null, endedAt: at, endedReason: reason })
        .where(and(eq(sessions.id, sessionId), notEnded))
        .run();
    },

    setDisplayTokenHash(sessionId, tokenHash) {
      db.update(sessions)
        .set({ displayTokenHash: tokenHash })
        .where(eq(sessions.id, sessionId))
        .run();
    },

    findActiveByJoinCode(joinCode) {
      return db
        .select({ id: sessions.id, title: sessions.title, state: sessions.state })
        .from(sessions)
        .where(and(eq(sessions.joinCode, joinCode), notEnded))
        .get();
    },

    findActiveIdByDisplayTokenHash(tokenHash) {
      return db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.displayTokenHash, tokenHash), notEnded))
        .get()?.id;
    },

    findParticipantByToken(sessionId, tokenHash) {
      return db
        .select({
          id: participants.id,
          nickname: participants.nickname,
          status: participants.status,
        })
        .from(participants)
        .where(and(eq(participants.sessionId, sessionId), eq(participants.tokenHash, tokenHash)))
        .get();
    },

    countActiveParticipants(sessionId) {
      const row = db
        .select({ total: count() })
        .from(participants)
        .where(and(eq(participants.sessionId, sessionId), eq(participants.status, 'active')))
        .get();
      return row?.total ?? 0;
    },

    isNicknameTaken(sessionId, nicknameKey) {
      const row = db
        .select({ id: participants.id })
        .from(participants)
        .where(
          and(eq(participants.sessionId, sessionId), eq(participants.nicknameKey, nicknameKey)),
        )
        .get();
      return row !== undefined;
    },

    insertParticipant(participant) {
      db.insert(participants)
        .values({ ...participant, status: 'active' })
        .run();
    },

    transaction(work) {
      // better-sqlite3 transactions are synchronous: no await inside.
      return db.transaction((tx) => work(build(tx)));
    },
  };
}

export function createSessionRepository(db: Database): SessionRepository {
  return build(db);
}
