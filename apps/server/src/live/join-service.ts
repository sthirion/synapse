import { randomUUID } from 'node:crypto';
import {
  joinCodeSchema,
  nicknameKey,
  type CodeLookupResponse,
  type JoinSessionRequest,
  type JoinSessionResponse,
} from '@synapse/shared';
import {
  JoiningLockedError,
  NicknameTakenError,
  ParticipantRemovedError,
  SessionFullError,
  SessionNotFoundError,
} from '../errors.js';
import { hashSecretToken, mintSecretToken } from '../secret-token.js';
import type {
  JoinableSessionRow,
  ParticipantRow,
  SessionRepository,
} from './session-repository.js';

/** Reads the participant token the browser holds for one session, if any. */
export type ParticipantTokenReader = (sessionId: string) => string | undefined;

export interface JoinResult {
  body: JoinSessionResponse;
  /** The new participant's token for the cookie; absent when the browser returned to its seat. */
  token?: string;
}

export interface JoinServiceOptions {
  repository: SessionRepository;
  maxParticipants: number;
  newId?: () => string;
  now?: (() => Date) | undefined;
}

function findParticipant(
  repository: SessionRepository,
  sessionId: string,
  tokenOf: ParticipantTokenReader,
): ParticipantRow | undefined {
  const token = tokenOf(sessionId);
  return token ? repository.findParticipantByToken(sessionId, hashSecretToken(token)) : undefined;
}

/** The public side of a session: code lookup, join and display exchange. */
export class JoinService {
  private readonly repository: SessionRepository;
  private readonly maxParticipants: number;
  private readonly newId: () => string;
  private readonly now: () => Date;

  constructor(options: JoinServiceOptions) {
    this.repository = options.repository;
    this.maxParticipants = options.maxParticipants;
    this.newId = options.newId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
  }

  /** Text that is not a code answers like an unknown code. */
  lookup(rawCode: string, tokenOf: ParticipantTokenReader): CodeLookupResponse {
    const code = joinCodeSchema.safeParse(rawCode);
    if (!code.success) throw new SessionNotFoundError();
    const session = this.activeSession(this.repository, code.data);
    const found = { sessionId: session.id, title: session.title };
    // A removed participant's cookie is ignored here; only the join refuses it.
    if (findParticipant(this.repository, session.id, tokenOf)?.status === 'active') {
      return { ...found, joinable: true };
    }
    if (session.state.joinLocked) return { ...found, joinable: false, reason: 'locked' };
    if (this.isFull(this.repository, session.id)) {
      return { ...found, joinable: false, reason: 'full' };
    }
    return { ...found, joinable: true };
  }

  /** One synchronous transaction, so two joins cannot both take a nickname or the last place. */
  join({ code, nickname }: JoinSessionRequest, tokenOf: ParticipantTokenReader): JoinResult {
    return this.repository.transaction((tx): JoinResult => {
      const session = this.activeSession(tx, code);
      const sessionId = session.id;
      const known = findParticipant(tx, sessionId, tokenOf);
      if (known?.status === 'removed') throw new ParticipantRemovedError();
      if (known) {
        return { body: { sessionId, participant: { id: known.id, nickname: known.nickname } } };
      }
      if (session.state.joinLocked) throw new JoiningLockedError();
      if (this.isFull(tx, sessionId)) throw new SessionFullError();
      const key = nicknameKey(nickname);
      if (tx.isNicknameTaken(sessionId, key)) throw new NicknameTakenError();
      const id = this.newId();
      const { token, tokenHash } = mintSecretToken();
      tx.insertParticipant({
        id,
        sessionId,
        nickname,
        nicknameKey: key,
        tokenHash,
        joinedAt: this.now(),
      });
      return { body: { sessionId, participant: { id, nickname } }, token };
    });
  }

  /** The session whose current display link holds the token. */
  exchangeDisplayToken(token: string): string {
    const sessionId = this.repository.findActiveIdByDisplayTokenHash(hashSecretToken(token));
    if (sessionId === undefined) throw new SessionNotFoundError();
    return sessionId;
  }

  private activeSession(repository: SessionRepository, code: string): JoinableSessionRow {
    const session = repository.findActiveByJoinCode(code);
    if (!session) throw new SessionNotFoundError();
    return session;
  }

  private isFull(repository: SessionRepository, sessionId: string): boolean {
    return repository.countActiveParticipants(sessionId) >= this.maxParticipants;
  }
}
