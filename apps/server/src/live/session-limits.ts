import type { Logger } from '../logger.js';
import { commandRights, type AccessDeps } from './access.js';
import { errorReason } from './safe-error.js';

export const SESSION_CHECK_INTERVAL_MS = 60_000;
export const HOST_ABSENT_LIMIT_MS = 30 * 60_000;
export const MAX_SESSION_DURATION_MS = 8 * 3_600_000;

export type SessionLimitDeps = AccessDeps & { logger: Logger };

type AutomaticReason = 'host_absent' | 'max_duration';

/** Disconnects the host sockets that may no longer host, so the time without a host can start. */
function dropHostsWithoutRights(deps: SessionLimitDeps): void {
  for (const { sessionId } of deps.manager.all()) {
    try {
      deps.manager.existingRuntime(sessionId)?.dropHosts(({ role, userId, authSessionId }) => {
        const credential = { role, userId, authSessionId: authSessionId ?? '' };
        return commandRights(deps, sessionId, credential) === 'forbidden';
      });
    } catch (error) {
      deps.logger.error('live_session_check_failed', { sessionId, reason: errorReason(error) });
    }
  }
}

/** Nothing is sent before the row is written; a failed write is tried again at the next check. */
function expire(deps: SessionLimitDeps, sessionId: string, reason: AutomaticReason): void {
  const { manager, repository, logger } = deps;
  try {
    const runtime = manager.existingRuntime(sessionId);
    runtime?.flushForEnding();
    if (!repository.end(sessionId, new Date(deps.now()), reason)) {
      // The row is gone, or was ended elsewhere.
      manager.end(sessionId, 'host');
      return;
    }
    // A runtime logs its own ending.
    if (!runtime) logger.info('live_session_ended', { sessionId, reason });
    manager.end(sessionId, reason);
  } catch (error) {
    logger.error('live_session_end_failed', { sessionId, reason: errorReason(error) });
  }
}

/** One pass over the rights of the connected hosts and both time limits. Never throws. */
export function checkSessions(deps: SessionLimitDeps): void {
  dropHostsWithoutRights(deps);
  const now = deps.now();
  const tooOld = new Set<string>();
  try {
    // From the database, so a session that is not held ends too.
    for (const { id, startedAt } of deps.repository.listRunning()) {
      if (now - startedAt.getTime() >= MAX_SESSION_DURATION_MS) tooOld.add(id);
    }
  } catch (error) {
    deps.logger.error('live_session_check_failed', { reason: errorReason(error) });
  }
  for (const sessionId of tooOld) expire(deps, sessionId, 'max_duration');
  for (const { sessionId } of deps.manager.all()) {
    const since = deps.manager.hostAbsentSince(sessionId);
    if (tooOld.has(sessionId) || since === undefined) continue;
    if (now - since >= HOST_ABSENT_LIMIT_MS) expire(deps, sessionId, 'host_absent');
  }
}

/** Runs the check every minute until the returned function is called. */
export function startSessionChecks(deps: SessionLimitDeps): () => void {
  const timer = setInterval(() => checkSessions(deps), SESSION_CHECK_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
