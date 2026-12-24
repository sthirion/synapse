export interface ManagedSession {
  sessionId: string;
  workspaceId: string;
}

/**
 * The active sessions of this process. It holds only what is needed to find one; the database stays
 * the source of truth, so after a restart it is empty.
 */
export class SessionManager {
  private readonly sessions = new Map<string, ManagedSession>();

  add(session: ManagedSession): void {
    this.sessions.set(session.sessionId, session);
  }

  get(sessionId: string): ManagedSession | undefined {
    return this.sessions.get(sessionId);
  }

  remove(sessionId: string): void {
    this.sessions.delete(sessionId);
  }
}
