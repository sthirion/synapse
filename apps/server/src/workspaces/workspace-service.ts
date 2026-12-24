import { randomUUID } from 'node:crypto';
import type {
  AssignableRole,
  DeletionCheckResponse,
  MemberSummary,
  WorkspaceRole,
  WorkspaceSummary,
} from '@synapse/shared';
import { z } from 'zod';
import {
  CannotModifyOwnerError,
  CannotModifySelfError,
  ConfirmationMismatchError,
  ForbiddenError,
  MemberNotFoundError,
  OwnerCannotLeaveError,
  WorkspaceNotFoundError,
} from '../errors.js';
import type { WorkspaceContext } from '../middleware.js';
import {
  type MemberRow,
  type WorkspaceListRow,
  type WorkspaceRepository,
  type WorkspaceRow,
} from './workspace-repository.js';

export const PERSONAL_WORKSPACE_NAME = 'Personal';

const uuidSchema = z.uuid();

export interface WorkspaceServiceOptions {
  newId?: () => string;
  now?: () => Date;
  /** Called after a workspace is deleted, so what runs for it can stop. */
  onRemoved?: (workspaceId: string) => void;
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

export function toMemberSummary(row: MemberRow): MemberSummary {
  return {
    userId: row.userId,
    displayName: row.displayName,
    email: row.email,
    role: row.role,
    joinedAt: row.joinedAt.toISOString(),
  };
}

/** The owner first, then by display name ignoring case, ties by join time, then user id. */
export function compareMembers(a: MemberRow, b: MemberRow): number {
  const aOwner = a.role === 'owner' ? 0 : 1;
  const bOwner = b.role === 'owner' ? 0 : 1;
  if (aOwner !== bOwner) return aOwner - bOwner;
  // Code-unit comparison, so the order does not depend on the host locale.
  const aName = a.displayName.toLowerCase();
  const bName = b.displayName.toLowerCase();
  if (aName !== bName) return aName < bName ? -1 : 1;
  const byJoined = a.joinedAt.getTime() - b.joinedAt.getTime();
  if (byJoined !== 0) return byJoined;
  return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
}

export class WorkspaceService {
  private readonly newId: () => string;
  private readonly now: () => Date;
  private readonly onRemoved: ((workspaceId: string) => void) | undefined;

  constructor(
    private readonly repository: WorkspaceRepository,
    options: WorkspaceServiceOptions = {},
  ) {
    this.onRemoved = options.onRemoved;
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

  /**
   * The owned organization workspaces that block an account deletion (two or more members) and
   * those deleted with it (the owner alone). Read-only; the one rule of the check route and the
   * delete hook.
   */
  deletionCheck(userId: string): DeletionCheckResponse {
    const owned = this.repository
      .listForMember(userId)
      .filter((row) => row.kind === 'organization' && row.ownerId === userId)
      .sort(compareWorkspaces);
    return {
      blocking: owned
        .filter((row) => row.memberCount >= 2)
        .map((row) => ({ id: row.id, name: row.name, memberCount: row.memberCount })),
      deletedWithAccount: owned
        .filter((row) => row.memberCount < 2)
        .map((row) => ({ id: row.id, name: row.name })),
    };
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

  /** One workspace as the caller sees it; a missing membership is a not-found, never a 500. */
  get(userId: string, workspaceId: string): WorkspaceSummary {
    const row = this.repository.findForMember(userId, workspaceId);
    if (!row) throw new WorkspaceNotFoundError();
    return toSummary(row);
  }

  rename(userId: string, workspaceId: string, name: string): WorkspaceSummary {
    this.repository.rename(workspaceId, name, this.now());
    return this.get(userId, workspaceId);
  }

  /** Deletes the workspace when `confirmName` equals its name exactly (case and spaces count). */
  remove(workspace: WorkspaceContext, confirmName: string): void {
    if (confirmName !== workspace.name) throw new ConfirmationMismatchError();
    this.repository.deleteWorkspace(workspace.id);
    this.onRemoved?.(workspace.id);
  }

  /** A non-owner member of an organization workspace leaves. */
  leave(workspace: WorkspaceContext, userId: string, role: WorkspaceRole): void {
    if (workspace.kind === 'personal') throw new ForbiddenError();
    if (role === 'owner') throw new OwnerCannotLeaveError();
    this.repository.deleteMembership(workspace.id, userId);
  }

  /**
   * Hands the workspace to another member; the caller becomes an admin. The old owner is demoted
   * before the new one is promoted, so the one-owner index is never violated.
   */
  transfer(workspace: WorkspaceContext, callerId: string, targetUserId: string): WorkspaceSummary {
    if (!this.repository.findMember(workspace.id, targetUserId)) throw new MemberNotFoundError();
    if (targetUserId === callerId) throw new CannotModifySelfError();
    const at = this.now();
    this.repository.transaction((tx) => {
      tx.setMemberRole(workspace.id, callerId, 'admin', at);
      tx.setMemberRole(workspace.id, targetUserId, 'owner', at);
      tx.setOwnerUserId(workspace.id, targetUserId, at);
    });
    return this.get(callerId, workspace.id);
  }

  listMembers(workspaceId: string): MemberSummary[] {
    return this.repository.listMembers(workspaceId).sort(compareMembers).map(toMemberSummary);
  }

  changeRole(
    workspace: WorkspaceContext,
    callerId: string,
    rawTargetId: string,
    role: AssignableRole,
  ): MemberSummary {
    const target = this.manageableTarget(workspace.id, callerId, rawTargetId);
    if (target.role === role) return toMemberSummary(target);
    this.repository.setMemberRole(workspace.id, target.userId, role, this.now());
    return toMemberSummary({ ...target, role });
  }

  removeMember(workspace: WorkspaceContext, callerId: string, rawTargetId: string): string {
    const target = this.manageableTarget(workspace.id, callerId, rawTargetId);
    this.repository.deleteMembership(workspace.id, target.userId);
    return target.userId;
  }

  /** The target of a member change: unknown, then the owner, then the caller. */
  private manageableTarget(workspaceId: string, callerId: string, rawTargetId: string): MemberRow {
    const target = uuidSchema.safeParse(rawTargetId).success
      ? this.repository.findMember(workspaceId, rawTargetId)
      : undefined;
    if (!target) throw new MemberNotFoundError();
    if (target.role === 'owner') throw new CannotModifyOwnerError();
    if (target.userId === callerId) throw new CannotModifySelfError();
    return target;
  }
}
