import { randomUUID } from 'node:crypto';
import type { WorkspaceSummary } from '@synapse/shared';
import {
  type WorkspaceListRow,
  type WorkspaceRepository,
  type WorkspaceRow,
} from './workspace-repository.js';

export const PERSONAL_WORKSPACE_NAME = 'Personal';

export interface WorkspaceServiceOptions {
  newId?: () => string;
  now?: () => Date;
}

/** True for a SQLite unique-constraint failure, however the driver or Drizzle wrapped it. */
export function isUniqueConstraintError(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 3; depth += 1) {
    if ((current as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE') return true;
    current = current.cause;
  }
  return false;
}

export function toSummary(row: WorkspaceListRow): WorkspaceSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    role: row.role,
    memberCount: row.memberCount,
    owner: { id: row.ownerId, displayName: row.ownerDisplayName },
    createdAt: row.createdAt.toISOString(),
  };
}

/** The personal workspace first, then by name ignoring case, ties by creation time, then id. */
export function compareWorkspaces(a: WorkspaceListRow, b: WorkspaceListRow): number {
  const aPersonal = a.kind === 'personal' ? 0 : 1;
  const bPersonal = b.kind === 'personal' ? 0 : 1;
  if (aPersonal !== bPersonal) return aPersonal - bPersonal;
  // Code-unit comparison, so the order does not depend on the host locale.
  const aName = a.name.toLowerCase();
  const bName = b.name.toLowerCase();
  if (aName !== bName) return aName < bName ? -1 : 1;
  const byCreated = a.createdAt.getTime() - b.createdAt.getTime();
  if (byCreated !== 0) return byCreated;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export class WorkspaceService {
  private readonly newId: () => string;
  private readonly now: () => Date;

  constructor(
    private readonly repository: WorkspaceRepository,
    options: WorkspaceServiceOptions = {},
  ) {
    this.newId = options.newId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Returns the user's personal workspace, creating it with the owner membership when missing.
   * Idempotent and race-safe: a unique-index conflict means another caller created it first.
   */
  ensurePersonalWorkspace(userId: string): WorkspaceRow {
    const existing = this.repository.findPersonalByOwner(userId);
    if (existing) return existing;
    try {
      this.repository.insertWithOwner({
        id: this.newId(),
        name: PERSONAL_WORKSPACE_NAME,
        kind: 'personal',
        ownerUserId: userId,
        createdAt: this.now(),
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const winner = this.repository.findPersonalByOwner(userId);
      if (!winner) throw error;
      return winner;
    }
    const created = this.repository.findPersonalByOwner(userId);
    if (!created) throw new Error('Personal workspace missing after insert.');
    return created;
  }

  /** Gives every user without one a personal workspace; returns how many were created. */
  backfillPersonalWorkspaces(): number {
    let created = 0;
    for (const userId of this.repository.findUserIdsWithoutPersonalWorkspace()) {
      this.ensurePersonalWorkspace(userId);
      created += 1;
    }
    return created;
  }

  /** The caller's workspaces; heals a missing personal workspace first. */
  listForUser(userId: string): WorkspaceSummary[] {
    this.ensurePersonalWorkspace(userId);
    return this.repository.listForMember(userId).sort(compareWorkspaces).map(toSummary);
  }

  /** Creates an organization workspace owned by the caller. */
  create(userId: string, name: string): WorkspaceSummary {
    const id = this.newId();
    this.repository.insertWithOwner({
      id,
      name,
      kind: 'organization',
      ownerUserId: userId,
      createdAt: this.now(),
    });
    const row = this.repository.findForMember(userId, id);
    if (!row) throw new Error('Workspace missing after insert.');
    return toSummary(row);
  }
}
