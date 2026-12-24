import { eq } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { authSessions } from '../db/schema.js';

/**
 * A synchronous read of one sign-in session, for checks that must not yield to the event loop. It
 * never refreshes the session.
 */
export interface AuthSessionRepository {
  find(authSessionId: string): { userId: string; expiresAt: Date } | undefined;
}

export function createAuthSessionRepository(db: Database): AuthSessionRepository {
  return {
    find: (authSessionId) =>
      db
        .select({ userId: authSessions.userId, expiresAt: authSessions.expiresAt })
        .from(authSessions)
        .where(eq(authSessions.id, authSessionId))
        .get(),
  };
}
