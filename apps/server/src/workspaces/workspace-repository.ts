import { and, eq, notExists, sql, type SQL } from 'drizzle-orm';
import type { WorkspaceKind, WorkspaceRole } from '@synapse/shared';
import type { Database } from '../db/database.js';
import { memberships, users, workspaces } from '../db/schema.js';

export interface WorkspaceRow {
  id: string;
  name: string;
  kind: WorkspaceKind;
  ownerUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

/** One workspace as one member sees it, with the owner and the member count joined in. */
export interface WorkspaceListRow {
  id: string;
  name: string;
  kind: WorkspaceKind;
  role: WorkspaceRole;
  memberCount: number;
  ownerId: string;
  ownerDisplayName: string;
  createdAt: Date;
}

/** The workspace and the caller's role in it: all the guard reads. */
export interface MembershipRow {
  id: string;
  name: string;
  kind: WorkspaceKind;
  ownerUserId: string;
  role: WorkspaceRole;
}

export interface MemberRow {
  userId: string;
  displayName: string;
  email: string;
  role: WorkspaceRole;
  joinedAt: Date;
}

export interface NewWorkspace {
  id: string;
  name: string;
  kind: WorkspaceKind;
  ownerUserId: string;
  createdAt: Date;
}

/** The only code that touches the workspace tables. */
export interface WorkspaceRepository {
  findPersonalByOwner(userId: string): WorkspaceRow | undefined;
  /** Inserts the workspace and its owner membership in one transaction: both or neither. */
  insertWithOwner(workspace: NewWorkspace): void;
  listForMember(userId: string): WorkspaceListRow[];
  findForMember(userId: string, workspaceId: string): WorkspaceListRow | undefined;
  /** Ids of the users that have no personal workspace. */
  findUserIdsWithoutPersonalWorkspace(): string[];
  /** The workspace and the user's role in one primary-key lookup; the id is used as given. */
  findMembership(workspaceId: string, userId: string): MembershipRow | undefined;
  findMember(workspaceId: string, userId: string): MemberRow | undefined;
  /** Unordered; the service sorts. */
  listMembers(workspaceId: string): MemberRow[];
  rename(workspaceId: string, name: string, at: Date): void;
  /** Memberships and invitations go with it (foreign key cascade). */
  deleteWorkspace(workspaceId: string): void;
  deleteMembership(workspaceId: string, userId: string): void;
  setMemberRole(workspaceId: string, userId: string, role: WorkspaceRole, at: Date): void;
  setOwnerUserId(workspaceId: string, userId: string, at: Date): void;
  /** Runs `work` on a repository bound to one synchronous transaction: all of it or none. */
  transaction<Result>(work: (tx: WorkspaceRepository) => Result): Result;
}

function build(db: Database): WorkspaceRepository {
  const memberQuery = (condition: SQL | undefined) =>
    db
      .select({
        userId: users.id,
        displayName: users.displayName,
        email: users.email,
        role: memberships.role,
        joinedAt: memberships.createdAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(condition);

  const listQuery = (condition: SQL | undefined) =>
    db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        kind: workspaces.kind,
        role: memberships.role,
        memberCount: sql<number>`(SELECT count(*) FROM memberships AS counted WHERE counted.workspace_id = ${workspaces.id})`,
        ownerId: users.id,
        ownerDisplayName: users.displayName,
        createdAt: workspaces.createdAt,
      })
      .from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .innerJoin(users, eq(users.id, workspaces.ownerUserId))
      .where(condition);

  return {
    findPersonalByOwner(userId) {
      return db
        .select()
        .from(workspaces)
        .where(and(eq(workspaces.ownerUserId, userId), eq(workspaces.kind, 'personal')))
        .get();
    },

    insertWithOwner(workspace) {
      // better-sqlite3 transactions are synchronous: no await inside.
      db.transaction((tx) => {
        tx.insert(workspaces)
          .values({
            id: workspace.id,
            name: workspace.name,
            kind: workspace.kind,
            ownerUserId: workspace.ownerUserId,
            createdAt: workspace.createdAt,
            updatedAt: workspace.createdAt,
          })
          .run();
        tx.insert(memberships)
          .values({
            workspaceId: workspace.id,
            userId: workspace.ownerUserId,
            role: 'owner',
            createdAt: workspace.createdAt,
            updatedAt: workspace.createdAt,
          })
          .run();
      });
    },

    listForMember(userId) {
      return listQuery(eq(memberships.userId, userId)).all();
    },

    findForMember(userId, workspaceId) {
      return listQuery(and(eq(memberships.userId, userId), eq(workspaces.id, workspaceId))).get();
    },

    findUserIdsWithoutPersonalWorkspace() {
      return db
        .select({ id: users.id })
        .from(users)
        .where(
          notExists(
            db
              .select({ one: sql`1` })
              .from(workspaces)
              .where(and(eq(workspaces.ownerUserId, users.id), eq(workspaces.kind, 'personal'))),
          ),
        )
        .all()
        .map((row) => row.id);
    },

    findMembership(workspaceId, userId) {
      return db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          kind: workspaces.kind,
          ownerUserId: workspaces.ownerUserId,
          role: memberships.role,
        })
        .from(memberships)
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
        .get();
    },

    findMember(workspaceId, userId) {
      return memberQuery(and(eq(memberships.workspaceId, workspaceId), eq(users.id, userId))).get();
    },

    listMembers(workspaceId) {
      return memberQuery(eq(memberships.workspaceId, workspaceId)).all();
    },

    rename(workspaceId, name, at) {
      db.update(workspaces)
        .set({ name, updatedAt: at })
        .where(eq(workspaces.id, workspaceId))
        .run();
    },

    deleteWorkspace(workspaceId) {
      db.delete(workspaces).where(eq(workspaces.id, workspaceId)).run();
    },

    deleteMembership(workspaceId, userId) {
      db.delete(memberships)
        .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
        .run();
    },

    setMemberRole(workspaceId, userId, role, at) {
      db.update(memberships)
        .set({ role, updatedAt: at })
        .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
        .run();
    },

    setOwnerUserId(workspaceId, userId, at) {
      db.update(workspaces)
        .set({ ownerUserId: userId, updatedAt: at })
        .where(eq(workspaces.id, workspaceId))
        .run();
    },

    transaction(work) {
      // better-sqlite3 transactions are synchronous: no await inside.
      return db.transaction((tx) => work(build(tx)));
    },
  };
}

export function createWorkspaceRepository(db: Database): WorkspaceRepository {
  return build(db);
}
