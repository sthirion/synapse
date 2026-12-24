import type { SessionRuntime } from './session-runtime.js';

export interface ManagedSession {
  sessionId: string;
  workspaceId: string;
  /** Kept here: deleting the account clears it in the database. */
  hostUserId: string;
}

/**
 * The active sessions of this process, with the runtime of those that have had a client. The database
 * stays the source of truth, so after a restart it is empty. The notifications are called after the
 * database write they report.
 */
export class SessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly runtimes = new Map<string, SessionRuntime>();

  add(session: ManagedSession): void {
    this.sessions.set(session.sessionId, session);
  }

  get(sessionId: string): ManagedSession | undefined {
    return this.sessions.get(sessionId);
  }

  all(): ManagedSession[] {
    return [...this.sessions.values()];
  }

  remove(sessionId: string): void {
    this.runtimes.get(sessionId)?.dispose();
    this.runtimes.delete(sessionId);
    this.sessions.delete(sessionId);
  }

  /** The runtime of a held session, built on first use; `undefined` for a session not held. */
  runtime(sessionId: string, create: () => SessionRuntime): SessionRuntime | undefined {
    if (!this.sessions.has(sessionId)) return undefined;
    let runtime = this.runtimes.get(sessionId);
    if (!runtime) {
      runtime = create();
      this.runtimes.set(sessionId, runtime);
    }
    return runtime;
  }

  /** Disconnects everyone with `ended` and forgets the session. */
  end(sessionId: string): void {
    this.runtimes.get(sessionId)?.end('host');
    this.remove(sessionId);
  }

  endWorkspace(workspaceId: string): void {
    for (const session of this.all()) {
      if (session.workspaceId === workspaceId) this.end(session.sessionId);
    }
  }

  participantsChanged(sessionId: string): void {
    this.runtimes.get(sessionId)?.participantsChanged();
  }

  disconnectDisplays(sessionId: string): void {
    this.runtimes.get(sessionId)?.disconnectDisplays();
  }

  /** Stops every timer; the sessions stay as stored. */
  shutdown(): void {
    for (const runtime of this.runtimes.values()) runtime.dispose();
    this.runtimes.clear();
  }
}
