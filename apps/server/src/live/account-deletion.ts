import type { SessionManager } from './session-manager.js';
import type { SessionRepository } from './session-repository.js';

/**
 * Ends the sessions an account deletion affects: those the user hosted (stored as ended where the
 * workspace remains, also when the manager does not hold them, as after a restart) and those whose
 * row went with a workspace.
 */
export function endSessionsOfDeletedUser(
  manager: SessionManager,
  repository: SessionRepository,
  userId: string,
  now: Date,
): void {
  // The deletion has cleared `host_user_id`, so the rows are found by having no host.
  repository.endWithoutHost(now);
  for (const { sessionId, hostUserId } of manager.all()) {
    // A restored session without a host was ended by the line above, with every other such row.
    if (hostUserId === userId || hostUserId === null || !repository.exists(sessionId)) {
      manager.end(sessionId);
    }
  }
}
