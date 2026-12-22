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
}

export function createWorkspaceRepository(db: Database): WorkspaceRepository {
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
  };
}
