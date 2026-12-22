import { and, count, eq, gt, lte, sql } from 'drizzle-orm';
import type { AssignableRole, WorkspaceRole } from '@synapse/shared';
import type { Database } from '../db/database.js';
import { invitations, memberships, users, workspaces } from '../db/schema.js';

export interface InvitationRow {
  id: string;
  workspaceId: string;
  email: string;
  role: AssignableRole;
  tokenHash: string;
  invitedByUserId: string | null;
  /** Null when the inviter's account was deleted. */
  inviterName: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface InvitationWithWorkspace extends InvitationRow {
  workspaceName: string;
}

export interface NewInvitation {
  id: string;
  workspaceId: string;
  email: string;
  role: AssignableRole;
  tokenHash: string;
  invitedByUserId: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface Reissue {
  tokenHash: string;
  invitedByUserId: string;
  expiresAt: Date;
}

/**
 * The only code that touches the invitations table (and the membership insert of an accept). A
 * token never reaches it: lookups take the hash. "Pending" means `expires_at` is later than `now`.
 */
export interface InvitationRepository {
  deleteExpired(workspaceId: string, now: Date): void;
  /** Pending invitations of one workspace, unordered; the service sorts. */
  listPending(workspaceId: string, now: Date): InvitationRow[];
  findPendingById(workspaceId: string, id: string, now: Date): InvitationRow | undefined;
  findPendingByEmail(workspaceId: string, email: string, now: Date): InvitationRow | undefined;
  countPending(workspaceId: string, now: Date): number;
  /**
   * True when a user with this email is a member of the workspace, in any role. The email must be
   * normalized (trimmed, lower case); stored user emails are compared in lower case.
   */
  hasMemberWithEmail(workspaceId: string, email: string): boolean;
  findPendingByTokenHash(tokenHash: string, now: Date): InvitationWithWorkspace | undefined;
  insert(invitation: NewInvitation): void;
  /** New token hash, inviter and expiry for the same invitation row. */
  reissue(id: string, change: Reissue): void;
  deleteById(id: string): void;
  findMembershipRole(workspaceId: string, userId: string): WorkspaceRole | undefined;
  insertMembership(workspaceId: string, userId: string, role: AssignableRole, at: Date): void;
  /** Runs `work` on a repository bound to one synchronous transaction: all of it or none. */
  transaction<Result>(work: (tx: InvitationRepository) => Result): Result;
}

function build(db: Database): InvitationRepository {
  const pending = (workspaceId: string, now: Date) =>
    and(eq(invitations.workspaceId, workspaceId), gt(invitations.expiresAt, now));

  const rowQuery = () =>
    db
      .select({
        id: invitations.id,
        workspaceId: invitations.workspaceId,
        email: invitations.email,
        role: invitations.role,
        tokenHash: invitations.tokenHash,
        invitedByUserId: invitations.invitedByUserId,
        inviterName: users.displayName,
        expiresAt: invitations.expiresAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .leftJoin(users, eq(users.id, invitations.invitedByUserId));

  return {
    deleteExpired(workspaceId, now) {
      db.delete(invitations)
        .where(and(eq(invitations.workspaceId, workspaceId), lte(invitations.expiresAt, now)))
        .run();
    },

    listPending(workspaceId, now) {
      return rowQuery().where(pending(workspaceId, now)).all();
    },

    findPendingById(workspaceId, id, now) {
      return rowQuery()
        .where(and(pending(workspaceId, now), eq(invitations.id, id)))
        .get();
    },

    findPendingByEmail(workspaceId, email, now) {
      return rowQuery()
        .where(and(pending(workspaceId, now), eq(invitations.email, email)))
        .get();
    },

    countPending(workspaceId, now) {
      const row = db
        .select({ total: count() })
        .from(invitations)
        .where(pending(workspaceId, now))
        .get();
      return row?.total ?? 0;
    },

    hasMemberWithEmail(workspaceId, email) {
      const row = db
        .select({ one: sql<number>`1` })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.workspaceId, workspaceId), sql`lower(${users.email}) = ${email}`))
        .get();
      return row !== undefined;
    },

    findPendingByTokenHash(tokenHash, now) {
      return db
        .select({
          id: invitations.id,
          workspaceId: invitations.workspaceId,
          email: invitations.email,
          role: invitations.role,
          tokenHash: invitations.tokenHash,
          invitedByUserId: invitations.invitedByUserId,
          inviterName: users.displayName,
          expiresAt: invitations.expiresAt,
          createdAt: invitations.createdAt,
          workspaceName: workspaces.name,
        })
        .from(invitations)
        .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
        .leftJoin(users, eq(users.id, invitations.invitedByUserId))
        .where(and(eq(invitations.tokenHash, tokenHash), gt(invitations.expiresAt, now)))
        .get();
    },

    insert(invitation) {
      db.insert(invitations).values(invitation).run();
    },

    reissue(id, change) {
      db.update(invitations)
        .set({
          tokenHash: change.tokenHash,
          invitedByUserId: change.invitedByUserId,
          expiresAt: change.expiresAt,
        })
        .where(eq(invitations.id, id))
        .run();
    },

    deleteById(id) {
      db.delete(invitations).where(eq(invitations.id, id)).run();
    },

    findMembershipRole(workspaceId, userId) {
      return db
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
        .get()?.role;
    },

    insertMembership(workspaceId, userId, role, at) {
      db.insert(memberships)
        .values({ workspaceId, userId, role, createdAt: at, updatedAt: at })
        .run();
    },

    transaction(work) {
      // better-sqlite3 transactions are synchronous: no await inside.
      return db.transaction((tx) => work(build(tx)));
    },
  };
}

export function createInvitationRepository(db: Database): InvitationRepository {
  return build(db);
}
