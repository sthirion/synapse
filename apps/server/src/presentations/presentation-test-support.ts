import type SqliteConnection from 'better-sqlite3';
import { createTestDatabase } from '../test-support.js';
import {
  createPresentationRepository,
  type PresentationRepository,
} from './presentation-repository.js';
import { PresentationService } from './presentation-service.js';

export const AT = 1_700_000_000_000;
export const WORKSPACE_ID = '00000000-0000-4000-8000-0000000000a1';
export const OTHER_WORKSPACE_ID = '00000000-0000-4000-8000-0000000000b2';
export const ADA = '00000000-0000-4000-8000-0000000000c1';
export const GRACE = '00000000-0000-4000-8000-0000000000c2';

/** Shared by presentation tests only: a migrated in-memory database with two users and workspaces. */
export function createPresentationFixture() {
  const { db, sqlite } = createTestDatabase();
  const addUser = (id: string, displayName: string) =>
    sqlite
      .prepare(
        'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, `${id}@example.com`, displayName, AT, AT);
  const addWorkspace = (id: string, owner: string) =>
    sqlite
      .prepare(
        "INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES (?, 'Team', 'organization', ?, ?, ?)",
      )
      .run(id, owner, AT, AT);
  addUser(ADA, 'Ada');
  addUser(GRACE, 'Grace');
  addWorkspace(WORKSPACE_ID, ADA);
  addWorkspace(OTHER_WORKSPACE_ID, ADA);

  const repository = createPresentationRepository(db);
  let nextId = 0;
  let nextTime = AT;
  const service = new PresentationService(repository, {
    newId: () => {
      nextId += 1;
      return `10000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`;
    },
    now: () => new Date((nextTime += 1000)),
  });
  return { db, sqlite, repository, service };
}

export type PresentationFixture = ReturnType<typeof createPresentationFixture>;

export function rowOf<Row>(
  sqlite: SqliteConnection.Database,
  sql: string,
  ...parameters: unknown[]
): Row {
  return sqlite.prepare(sql).get(...parameters) as Row;
}

export function countOf(
  sqlite: SqliteConnection.Database,
  table: string,
  where = '1 = 1',
  ...parameters: unknown[]
): number {
  return rowOf<{ total: number }>(
    sqlite,
    `SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`,
    ...parameters,
  ).total;
}

/** Inserts presentation rows directly: fast seeding for list, search and limit tests. */
export function seedPresentation(
  sqlite: SqliteConnection.Database,
  values: {
    id: string;
    workspaceId?: string;
    title: string;
    titleSearch: string;
    updatedAt?: number;
    createdAt?: number;
    archivedAt?: number | null;
  },
): void {
  sqlite
    .prepare(
      `INSERT INTO presentations (id, workspace_id, title, title_search, settings, version, created_by, updated_by, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, '{}', 1, ?, ?, ?, ?, ?)`,
    )
    .run(
      values.id,
      values.workspaceId ?? WORKSPACE_ID,
      values.title,
      values.titleSearch,
      ADA,
      ADA,
      values.createdAt ?? AT,
      values.updatedAt ?? AT,
      values.archivedAt ?? null,
    );
}

export type { PresentationRepository };
