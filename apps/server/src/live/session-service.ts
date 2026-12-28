import { randomUUID } from 'node:crypto';
import type {
  SessionContentSnapshot,
  SessionListResponse,
  SessionResponse,
  SessionState,
} from '@synapse/shared';
import {
  ForbiddenError,
  PresentationEmptyError,
  PresentationNotReadyError,
  SessionAlreadyActiveError,
  SessionEndedError,
  SessionNotFoundError,
} from '../errors.js';
import type { PresentationSnapshot } from '../presentations/presentation-service.js';
import { mintSecretToken } from '../secret-token.js';
import { pickFreeJoinCode, pickJoinCode, type JoinCodePicker } from './join-code.js';
import type { SessionManager } from './session-manager.js';
import type { SessionRepository, SessionRow } from './session-repository.js';

export const DISPLAY_PAGE_PREFIX = '/display/';

export type Session = SessionResponse['session'];
export type SessionSummary = SessionListResponse['sessions'][number];

export interface SessionServiceOptions {
  repository: SessionRepository;
  /** `PresentationService.snapshot`: throws for a presentation the workspace does not have. */
  presentations: { snapshot(workspaceId: string, presentationId: string): PresentationSnapshot };
  manager: SessionManager;
  pickCode?: JoinCodePicker | undefined;
  newId?: () => string;
  now?: (() => Date) | undefined;
}

export function initialSessionState(): SessionState {
  return {
    seq: 0,
    slideIndex: -1,
    phase: 'idle',
    deadline: null,
    joinLocked: false,
    bannerVisible: true,
    blank: false,
    standings: 'hidden',
    slideStates: {},
  };
}

/** The strict stored shape: a snapshot's `position`, `ready` and `issues` are left out. */
export function toContentSnapshot(snapshot: PresentationSnapshot): SessionContentSnapshot {
  return {
    presentationTitle: snapshot.title,
    slides: snapshot.slides.map(({ id, type, configVersion, config, notes, image }) => ({
      id,
      type,
      configVersion,
      config,
      notes,
      image,
    })),
  };
}

function activeJoinCode(row: SessionRow): string {
  if (row.joinCode === null) throw new Error('An active session has no join code.');
  return row.joinCode;
}

export function toSession(row: SessionRow): Session {
  const fields = { id: row.id, title: row.title, startedAt: row.startedAt.toISOString() };
  return row.status === 'ended'
    ? { ...fields, status: 'ended', joinCode: null }
    : { ...fields, status: row.status, joinCode: activeJoinCode(row) };
}

/** The host side of a session: start, list, read, end and display link. */
export class SessionService {
  private readonly repository: SessionRepository;
  private readonly presentations: SessionServiceOptions['presentations'];
  private readonly manager: SessionManager;
  private readonly pickCode: JoinCodePicker;
  private readonly newId: () => string;
  private readonly now: () => Date;

  constructor(options: SessionServiceOptions) {
    this.repository = options.repository;
    this.presentations = options.presentations;
    this.manager = options.manager;
    this.pickCode = options.pickCode ?? pickJoinCode;
    this.newId = options.newId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Everything here is synchronous, so no other request can change the presentation or start a
   * second session between a check and the insert.
   */
  start(workspaceId: string, hostUserId: string, presentationId: string): Session {
    const snapshot = this.presentations.snapshot(workspaceId, presentationId);
    const row = this.repository.transaction((tx): SessionRow => {
      const activeId = tx.findActiveIdByPresentation(snapshot.presentationId);
      if (activeId !== undefined) throw new SessionAlreadyActiveError(activeId);
      if (snapshot.slides.length === 0) throw new PresentationEmptyError();
      const notReady = snapshot.slides.filter((slide) => !slide.ready);
      if (notReady.length > 0) {
        throw new PresentationNotReadyError(
          notReady.map(({ id, position }) => ({ slideId: id, position })),
        );
      }
      const session: SessionRow = {
        id: this.newId(),
        title: snapshot.title,
        status: 'lobby',
        joinCode: pickFreeJoinCode(this.pickCode, (code) => tx.isJoinCodeActive(code)),
        hostUserId,
        startedAt: this.now(),
      };
      tx.insert({
        id: session.id,
        workspaceId,
        presentationId: snapshot.presentationId,
        hostUserId,
        joinCode: activeJoinCode(session),
        title: session.title,
        contentSnapshot: toContentSnapshot(snapshot),
        state: initialSessionState(),
        startedAt: session.startedAt,
      });
      const imageIds = snapshot.slides.flatMap(({ image }) => (image ? [image.id] : []));
      tx.insertImages(session.id, [...new Set(imageIds)]);
      return session;
    });
    // Right after the commit, with no await in between.
    this.manager.add({ sessionId: row.id, workspaceId, hostUserId });
    return toSession(row);
  }

  listActive(workspaceId: string): SessionSummary[] {
    return this.repository.listActive(workspaceId).map((row) => {
      if (row.status === 'ended') throw new Error('An ended session is listed as active.');
      return {
        id: row.id,
        title: row.title,
        startedAt: row.startedAt.toISOString(),
        status: row.status,
        joinCode: activeJoinCode(row),
        hostUserId: row.hostUserId,
        hostName: row.hostName,
        participantCount: row.participantCount,
      };
    });
  }

  get(workspaceId: string, userId: string, sessionId: string): Session {
    return toSession(this.hostedSession(workspaceId, userId, sessionId));
  }

  /** Idempotent: an ended session is returned as it is, with `ended` false. */
  end(
    workspaceId: string,
    userId: string,
    sessionId: string,
  ): { session: Session; ended: boolean } {
    const row = this.hostedSession(workspaceId, userId, sessionId);
    if (row.status === 'ended') return { session: toSession(row), ended: false };
    this.repository.end(row.id, this.now(), 'host');
    this.manager.end(row.id);
    return { session: toSession({ ...row, status: 'ended', joinCode: null }), ended: true };
  }

  /** Replaces the current link: only the newest token's hash is stored. */
  createDisplayLink(workspaceId: string, userId: string, sessionId: string): string {
    const row = this.hostedSession(workspaceId, userId, sessionId);
    if (row.status === 'ended') throw new SessionEndedError();
    const { token, tokenHash } = mintSecretToken();
    this.repository.setDisplayTokenHash(row.id, tokenHash);
    this.manager.disconnectDisplays(row.id);
    return `${DISPLAY_PAGE_PREFIX}${token}`;
  }

  /** `404` for a session the workspace does not have, then `403` for anyone but its host. */
  private hostedSession(workspaceId: string, userId: string, sessionId: string): SessionRow {
    const row = this.repository.find(workspaceId, sessionId);
    if (!row) throw new SessionNotFoundError();
    if (row.hostUserId !== userId) throw new ForbiddenError();
    return row;
  }
}
