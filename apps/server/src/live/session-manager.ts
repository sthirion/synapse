import type { EndedReason } from '@synapse/shared';
import type { SessionRuntime } from './session-runtime.js';

export interface ManagedSession {
  sessionId: string;
  workspaceId: string;
  /** Kept here: deleting the account clears it in the database. */
  hostUserId: string | null;
}

/**
 * The active sessions of this process, with the runtime of those that have had a client or were
 * restored. The database stays the source of truth. The notifications are called after the database
 * write they report.
 */
export class SessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly runtimes = new Map<string, SessionRuntime>();
  /** When the last host socket left, or the session was added; absent while a host is there. */
  private readonly withoutHost = new Map<string, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  add(session: ManagedSession): void {
    this.sessions.set(session.sessionId, session);
    this.withoutHost.set(session.sessionId, this.now());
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
    this.withoutHost.delete(sessionId);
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

  /** The runtime if there is one; builds nothing. */
  existingRuntime(sessionId: string): SessionRuntime | undefined {
    return this.runtimes.get(sessionId);
  }

  hostsChanged(sessionId: string, count: number): void {
    if (count > 0) this.withoutHost.delete(sessionId);
    else if (this.sessions.has(sessionId) && !this.withoutHost.has(sessionId)) {
      this.withoutHost.set(sessionId, this.now());
    }
  }

  hostAbsentSince(sessionId: string): number | undefined {
    return this.withoutHost.get(sessionId);
  }

  /** Disconnects everyone with `ended` and forgets the session. */
  end(sessionId: string, reason: EndedReason = 'host'): void {
    this.runtimes.get(sessionId)?.end(reason);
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

  /** For a server stop: stores the waiting answers and stops every timer; no session ends. */
  stop(): void {
    for (const runtime of this.runtimes.values()) runtime.stop();
    this.runtimes.clear();
  }

  /** Stops every timer; the sessions stay as stored. */
  shutdown(): void {
    for (const runtime of this.runtimes.values()) runtime.dispose();
    this.runtimes.clear();
  }
}
