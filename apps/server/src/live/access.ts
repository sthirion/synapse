import {
  can,
  liveHandshake,
  type EndedReason,
  type LiveConnectErrorCode,
  type LiveRole,
} from '@synapse/shared';
import { parse as parseCookies } from 'hono/utils/cookie';
import type { AuthGateway } from '../auth/auth.js';
import type { AuthSessionRepository } from '../auth/auth-session-repository.js';
import { hashSecretToken } from '../secret-token.js';
import type { WorkspaceRepository } from '../workspaces/workspace-repository.js';
import { displayCookieName, participantCookieName } from './cookies.js';
import type { SessionManager } from './session-manager.js';
import type { SessionRepository } from './session-repository.js';
import type { ClientIdentity } from './session-runtime.js';

export interface AccessDeps {
  auth: Pick<AuthGateway, 'getSession'>;
  authSessions: AuthSessionRepository;
  memberships: Pick<WorkspaceRepository, 'findMembership'>;
  repository: SessionRepository;
  manager: SessionManager;
  now: () => number;
}

/** The identity of a socket, with what is needed to check it again. */
export type Credential =
  | (Extract<ClientIdentity, { role: 'host' }> & { authSessionId: string })
  | Extract<ClientIdentity, { role: 'participant' }>
  | (Extract<ClientIdentity, { role: 'display' }> & { tokenHash: string });

export interface Admission {
  sessionId: string;
  credential: Credential;
}

export type Authentication =
  | ({ ok: true } & Admission)
  | { ok: false; code: LiveConnectErrorCode; sessionId?: string; role?: LiveRole };

export type Recheck =
  | { result: 'ok' }
  | { result: 'ended'; reason: EndedReason }
  | { result: 'removed' }
  | { result: 'replaced' };

function cookieOf(cookieHeader: string | undefined, name: string): string | undefined {
  return cookieHeader ? parseCookies(cookieHeader, name)[name] : undefined;
}

function mayHost(
  deps: Pick<AccessDeps, 'memberships'>,
  workspaceId: string,
  userId: string,
): boolean {
  const membership = deps.memberships.findMembership(workspaceId, userId);
  return membership !== undefined && can(membership.role, 'session.run', membership.kind);
}

/** What identifying a caller reads; no socket, no manager. */
export type CallerDeps = Pick<AccessDeps, 'auth' | 'memberships' | 'repository'>;

async function credentialOf(
  deps: CallerDeps,
  sessionId: string,
  role: LiveRole,
  cookieHeader: string | undefined,
): Promise<Credential | undefined> {
  if (role === 'host') {
    // A socket cannot return a refreshed cookie, so the sign-in session is not extended.
    const found = await deps.auth.getSession(new Headers({ cookie: cookieHeader ?? '' }), {
      disableRefresh: true,
    });
    if (!found) return undefined;
    const row = deps.repository.findAccess(sessionId);
    if (!row || row.hostUserId !== found.user.id) return undefined;
    if (!mayHost(deps, row.workspaceId, found.user.id)) return undefined;
    return { role, userId: found.user.id, authSessionId: found.session.id };
  }
  const cookieName =
    role === 'participant' ? participantCookieName(sessionId) : displayCookieName(sessionId);
  const token = cookieOf(cookieHeader, cookieName);
  if (!token) return undefined;
  const tokenHash = hashSecretToken(token);
  if (role === 'display') {
    const current = deps.repository.findAccess(sessionId)?.displayTokenHash;
    return current === tokenHash ? { role, tokenHash } : undefined;
  }
  const participant = deps.repository.findParticipantByToken(sessionId, tokenHash);
  return participant
    ? { role, participantId: participant.id, nickname: participant.nickname }
    : undefined;
}

/** Whether the session or the participant changed since the credential was accepted. */
export function recheck(
  deps: Pick<AccessDeps, 'repository'>,
  { sessionId, credential }: Admission,
): Recheck {
  const row = deps.repository.findAccess(sessionId);
  if (!row || row.status === 'ended') {
    return { result: 'ended', reason: row?.endedReason ?? 'host' };
  }
  if (credential.role === 'participant') {
    const participant = deps.repository.findParticipant(sessionId, credential.participantId);
    if (participant?.status !== 'active') return { result: 'removed' };
  }
  if (credential.role === 'display' && row.displayTokenHash !== credential.tokenHash) {
    return { result: 'replaced' };
  }
  return { result: 'ok' };
}

/**
 * The workspace of an active session, when the cookies hold at least one valid credential of it:
 * an active participant, the current display link or the host. An invalid one never hides a valid
 * one. `undefined` for everything else, without saying why.
 */
export async function viewerWorkspace(
  deps: CallerDeps,
  sessionId: string,
  cookieHeader: string | undefined,
): Promise<string | undefined> {
  // The host last: only that check is asynchronous.
  for (const role of ['participant', 'display', 'host'] as const) {
    const credential = await credentialOf(deps, sessionId, role, cookieHeader);
    if (!credential || recheck(deps, { sessionId, credential }).result !== 'ok') continue;
    return deps.repository.findAccess(sessionId)?.workspaceId;
  }
  return undefined;
}

/** The handshake checks in their order; the first failure answers. */
export async function authenticate(
  deps: AccessDeps,
  auth: unknown,
  cookieHeader: string | undefined,
): Promise<Authentication> {
  const handshake = liveHandshake.safeParse(auth);
  if (!handshake.success) return { ok: false, code: 'unauthorized' };
  const { sessionId, role } = handshake.data;
  const refuse = (code: LiveConnectErrorCode): Authentication => ({
    ok: false,
    code,
    sessionId,
    role,
  });
  if (!deps.repository.findAccess(sessionId)) return refuse('unauthorized');
  const credential = await credentialOf(deps, sessionId, role, cookieHeader);
  if (!credential) return refuse('unauthorized');
  const checked = recheck(deps, { sessionId, credential });
  if (checked.result === 'ended') return refuse('session_ended');
  if (checked.result === 'removed') return refuse('participant_removed');
  if (checked.result === 'replaced') return refuse('unauthorized');
  if (!deps.manager.get(sessionId)) return refuse('unavailable');
  return { ok: true, sessionId, credential };
}

export type AnswerRights = 'ok' | 'removed' | 'ended';

/**
 * The checks of one participant answer, read from the database each time: a queued message still
 * arrives after its sender was removed. Deleting a session deletes its participants too, so a
 * missing participant of a missing session is not read as removed.
 */
export function answerRights(
  deps: AccessDeps,
  sessionId: string,
  participantId: string,
): AnswerRights {
  const participant = deps.repository.findParticipant(sessionId, participantId);
  const row = deps.repository.findAccess(sessionId);
  if (participant ? participant.status !== 'active' : row !== undefined) return 'removed';
  return !row || row.status === 'ended' ? 'ended' : 'ok';
}

export type CommandRights = 'ok' | 'forbidden' | 'ended' | 'gone';

/** The checks of one host command, all synchronous. */
export function commandRights(
  deps: AccessDeps,
  sessionId: string,
  { userId, authSessionId }: Extract<Credential, { role: 'host' }>,
): CommandRights {
  const row = deps.repository.findAccess(sessionId);
  if (!row) return 'gone';
  const signIn = deps.authSessions.find(authSessionId);
  const signedIn = signIn?.userId === userId && signIn.expiresAt.getTime() > deps.now();
  if (!signedIn || row.hostUserId !== userId || !mayHost(deps, row.workspaceId, userId)) {
    return 'forbidden';
  }
  return row.status === 'ended' ? 'ended' : 'ok';
}
