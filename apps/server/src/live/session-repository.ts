import type { EndedReason, SessionContentSnapshot, SessionState } from '@synapse/shared';
import { and, asc, count, desc, eq, isNull, ne, sql } from 'drizzle-orm';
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

/** What the socket checks read on every connection and command. */
export interface SessionAccessRow {
  workspaceId: string;
  hostUserId: string | null;
  status: SessionStatus;
  displayTokenHash: string | null;
  endedReason: EndedReason | null;
}

/** An active session as its runtime loads it. */
export interface RuntimeSessionRow {
  id: string;
  title: string;
  status: 'lobby' | 'live';
  joinCode: string | null;
  contentSnapshot: SessionContentSnapshot;
  state: SessionState;
}

/** An active session as the time limits and the restore read it first: no stored JSON. */
export interface RunningSessionRow {
  id: string;
  workspaceId: string;
  hostUserId: string | null;
  startedAt: Date;
}

/** An active session with its JSON as stored text, so one broken row fails on its own. */
export interface StoredSessionRow {
  id: string;
  title: string;
  status: 'lobby' | 'live';
  joinCode: string | null;
  contentSnapshot: string;
  state: string;
}

/** The only code that touches the session, participant and session image tables. */
export interface SessionRepository {
  findAccess(sessionId: string): SessionAccessRow | undefined;
  /** `undefined` for an ended or unknown session. */
  findRuntime(sessionId: string): RuntimeSessionRow | undefined;
  exists(sessionId: string): boolean;
  /** Both return false when there is no active row to write. */
  saveState(sessionId: string, state: SessionState): boolean;
  start(sessionId: string, state: SessionState): boolean;
  findParticipant(sessionId: string, participantId: string): ParticipantRow | undefined;
  /** By join time, then id. */
  listParticipants(sessionId: string): ParticipantRow[];
  setParticipantStatus(
    participantId: string,
    status: ParticipantStatus,
    removedAt: Date | null,
  ): void;
  findActiveIdByPresentation(presentationId: string): string | undefined;
  isJoinCodeActive(joinCode: string): boolean;
  insert(session: NewSessionRow): void;
  insertImages(sessionId: string, imageIds: readonly string[]): void;
  find(workspaceId: string, sessionId: string): SessionRow | undefined;
  /** Active sessions of one workspace, newest first, ties by id. */
  listActive(workspaceId: string): ActiveSessionListRow[];
  /** False when there is no active row to end. */
  end(sessionId: string, at: Date, reason: EndedReason): boolean;
  /** Every active session of every workspace. */
  listRunning(): RunningSessionRow[];
  /** `undefined` for an ended or unknown session. */
  findStored(sessionId: string): StoredSessionRow | undefined;
  /** Whether the session's snapshot shows the image. */
  hasImage(sessionId: string, imageId: string): boolean;
  setDisplayTokenHash(sessionId: string, tokenHash: string): void;
  /** Ends, with reason `host`, every active session whose host account is gone. */
  endWithoutHost(at: Date): void;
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
  const participantColumns = {
    id: participants.id,
    nickname: participants.nickname,
    status: participants.status,
  };

  return {
    findAccess(sessionId) {
      return db
        .select({
          workspaceId: sessions.workspaceId,
          hostUserId: sessions.hostUserId,
          status: sessions.status,
          displayTokenHash: sessions.displayTokenHash,
          endedReason: sessions.endedReason,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .get();
    },

    findRuntime(sessionId) {
      const row = db
        .select({
          id: sessions.id,
          title: sessions.title,
          status: sessions.status,
          joinCode: sessions.joinCode,
          contentSnapshot: sessions.contentSnapshot,
          state: sessions.state,
        })
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), notEnded))
        .get();
      if (!row || row.status === 'ended') return undefined;
      return { ...row, status: row.status };
    },

    exists(sessionId) {
      const row = db
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .get();
      return row !== undefined;
    },

    saveState(sessionId, state) {
      const result = db
        .update(sessions)
        .set({ state })
        .where(and(eq(sessions.id, sessionId), notEnded))
        .run();
      return result.changes > 0;
    },

    start(sessionId, state) {
      // One statement, so the status and the state change together.
      const result = db
        .update(sessions)
        .set({ status: 'live', state })
        .where(and(eq(sessions.id, sessionId), notEnded))
        .run();
      return result.changes > 0;
    },

    findParticipant(sessionId, participantId) {
      return db
        .select(participantColumns)
        .from(participants)
        .where(and(eq(participants.sessionId, sessionId), eq(participants.id, participantId)))
        .get();
    },

    listParticipants(sessionId) {
      return db
        .select(participantColumns)
        .from(participants)
        .where(eq(participants.sessionId, sessionId))
        .orderBy(asc(participants.joinedAt), asc(participants.id))
        .all();
    },

    setParticipantStatus(participantId, status, removedAt) {
      db.update(participants)
        .set({ status, removedAt })
        .where(eq(participants.id, participantId))
        .run();
    },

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
      const result = db
        .update(sessions)
        .set({ status: 'ended', joinCode: null, endedAt: at, endedReason: reason })
        .where(and(eq(sessions.id, sessionId), notEnded))
        .run();
      return result.changes > 0;
    },

    listRunning() {
      return db
        .select({
          id: sessions.id,
          workspaceId: sessions.workspaceId,
          hostUserId: sessions.hostUserId,
          startedAt: sessions.startedAt,
        })
        .from(sessions)
        .where(notEnded)
        .all();
    },

    findStored(sessionId) {
      const row = db
        .select({
          id: sessions.id,
          title: sessions.title,
          status: sessions.status,
          joinCode: sessions.joinCode,
          // As SQL, so the column is not decoded here.
          contentSnapshot: sql<string>`${sessions.contentSnapshot}`,
          state: sql<string>`${sessions.state}`,
        })
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), notEnded))
        .get();
      if (!row || row.status === 'ended') return undefined;
      return { ...row, status: row.status };
    },

    hasImage(sessionId, imageId) {
      const row = db
        .select({ imageId: sessionImages.imageId })
        .from(sessionImages)
        .where(and(eq(sessionImages.sessionId, sessionId), eq(sessionImages.imageId, imageId)))
        .get();
      return row !== undefined;
    },

    endWithoutHost(at) {
      db.update(sessions)
        .set({ status: 'ended', joinCode: null, endedAt: at, endedReason: 'host' })
        .where(and(isNull(sessions.hostUserId), notEnded))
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
        .select(participantColumns)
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
