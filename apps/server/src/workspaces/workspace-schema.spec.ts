import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from '../db/migrate.js';
import { openSqlite } from '../db/sqlite.js';

const NOW = 1_700_000_000_000;
const TABLES = ['workspaces', 'memberships', 'invitations'] as const;

const EXPECTED_COLUMNS: Record<(typeof TABLES)[number], [string, boolean][]> = {
  workspaces: [
    ['id', false],
    ['name', false],
    ['kind', false],
    ['owner_user_id', false],
    ['created_at', false],
    ['updated_at', false],
  ],
  memberships: [
    ['workspace_id', false],
    ['user_id', false],
    ['role', false],
    ['created_at', false],
    ['updated_at', false],
  ],
  invitations: [
    ['id', false],
    ['workspace_id', false],
    ['email', false],
    ['role', false],
    ['token_hash', false],
    ['invited_by_user_id', true],
    ['expires_at', false],
    ['created_at', false],
  ],
};

let tempDir: string;
let sqlite: Database.Database;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-ws-schema-'));
  sqlite = openSqlite(':memory:');
});

afterEach(() => {
  if (sqlite.open) sqlite.close();
  rmSync(tempDir, { recursive: true, force: true });
});

/** A migrations folder with only the accounts baseline: the first two journal entries. */
function writeAccountsBaselineFolder(): string {
  const folder = path.join(tempDir, 'accounts-baseline');
  mkdirSync(path.join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(
    readFileSync(path.join(DEFAULT_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string }[] };
  const entries = journal.entries.slice(0, 2);
  for (const entry of entries) {
    cpSync(
      path.join(DEFAULT_MIGRATIONS_FOLDER, `${entry.tag}.sql`),
      path.join(folder, `${entry.tag}.sql`),
    );
  }
  writeFileSync(
    path.join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries }),
  );
  return folder;
}

const insertUser = (id: string): void => {
  sqlite
    .prepare(
      'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(id, `${id}@example.com`, `Name ${id}`, NOW, NOW);
};

const insertWorkspace = (id: string, owner: string, kind = 'organization', name = 'Team'): void => {
  sqlite
    .prepare(
      'INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, name, kind, owner, NOW, NOW);
};

const insertMembership = (workspace: string, user: string, role: string): void => {
  sqlite
    .prepare(
      'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(workspace, user, role, NOW, NOW);
};

const insertInvitation = (
  id: string,
  workspace: string,
  email: string,
  role: string,
  tokenHash: string,
): void => {
  sqlite
    .prepare(
      'INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by_user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
    )
    .run(id, workspace, email, role, tokenHash, NOW, NOW);
};

const counts = (): number[] =>
  TABLES.map(
    (table) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n,
  );

const tableInfo = (table: string): { name: string; notnull: number }[] =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[];

const foreignKeys = (table: string): { table: string; from: string; on_delete: string }[] =>
  sqlite.prepare(`PRAGMA foreign_key_list(${table})`).all() as {
    table: string;
    from: string;
    on_delete: string;
  }[];

const indexes = (table: string): { name: string; unique: number; partial: number }[] =>
  sqlite.prepare(`PRAGMA index_list(${table})`).all() as {
    name: string;
    unique: number;
    partial: number;
  }[];

function expectWorkspaceSchema(): void {
  for (const table of TABLES) {
    expect(tableInfo(table).map((column) => [column.name, column.notnull === 0])).toEqual(
      EXPECTED_COLUMNS[table],
    );
  }
  expect(foreignKeys('workspaces')).toEqual([
    expect.objectContaining({ table: 'users', from: 'owner_user_id', on_delete: 'CASCADE' }),
  ]);
  expect(foreignKeys('memberships')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ table: 'workspaces', from: 'workspace_id', on_delete: 'CASCADE' }),
      expect.objectContaining({ table: 'users', from: 'user_id', on_delete: 'CASCADE' }),
    ]),
  );
  expect(foreignKeys('invitations')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ table: 'workspaces', from: 'workspace_id', on_delete: 'CASCADE' }),
      expect.objectContaining({
        table: 'users',
        from: 'invited_by_user_id',
        on_delete: 'SET NULL',
      }),
    ]),
  );
  const personal = indexes('workspaces').find((i) => i.name === 'workspaces_personal_owner_unique');
  expect(personal).toMatchObject({ unique: 1, partial: 1 });
  const owner = indexes('memberships').find((i) => i.name === 'memberships_one_owner_unique');
  expect(owner).toMatchObject({ unique: 1, partial: 1 });
  const names = indexes('invitations').map((i) => i.name);
  expect(names).toEqual(
    expect.arrayContaining(['invitations_token_hash_unique', 'invitations_workspace_email_unique']),
  );
}

describe('workspace migration (AC-5)', () => {
  it('AC-5 runMigrations on an empty database creates the three workspace tables with their schema', () => {
    // Given
    // an empty database

    // When
    runMigrations(sqlite);

    // Then
    expectWorkspaceSchema();
  });

  it('AC-5 runMigrations on an accounts-baseline database with users keeps the users unchanged and adds the tables', () => {
    // Given
    runMigrations(sqlite, writeAccountsBaselineFolder());
    insertUser('u1');
    insertUser('u2');
    const before = sqlite.prepare('SELECT * FROM users ORDER BY id').all();

    // When
    runMigrations(sqlite);

    // Then
    expect(before).toHaveLength(2);
    expect(sqlite.prepare('SELECT * FROM users ORDER BY id').all()).toEqual(before);
    expectWorkspaceSchema();
    expect(counts()).toEqual([0, 0, 0]);
  });
});

describe('workspace constraints (AC-5)', () => {
  beforeEach(() => {
    runMigrations(sqlite);
    insertUser('u1');
    insertUser('u2');
    insertWorkspace('personal-1', 'u1', 'personal', 'Personal');
    insertWorkspace('org-1', 'u1');
    insertMembership('org-1', 'u1', 'owner');
    insertInvitation('inv-1', 'org-1', 'a@example.com', 'editor', 'hash-1');
  });

  it('AC-5 two organization workspaces with the same owner and two workspaces with the same name insert fine', () => {
    // Given
    const before = counts();

    // When
    insertWorkspace('org-2', 'u1', 'organization', 'Team');
    insertWorkspace('org-3', 'u2', 'organization', 'Team');

    // Then
    expect(counts()[0]).toBe((before[0] ?? 0) + 2);
  });

  const refused: [string, () => void][] = [
    ['a second personal workspace for one owner', () => insertWorkspace('p2', 'u1', 'personal')],
    ['a second owner membership in one workspace', () => insertMembership('org-1', 'u2', 'owner')],
    [
      'a second membership for the same workspace and user',
      () => insertMembership('org-1', 'u1', 'viewer'),
    ],
    ['kind team', () => insertWorkspace('t1', 'u2', 'team')],
    ['membership role guest', () => insertMembership('org-1', 'u2', 'guest')],
    [
      'invitation role owner',
      () => insertInvitation('i2', 'org-1', 'b@example.com', 'owner', 'h2'),
    ],
    [
      'a second invitation for the same workspace and email',
      () => insertInvitation('i3', 'org-1', 'a@example.com', 'viewer', 'h3'),
    ],
    [
      'a duplicate token hash',
      () => insertInvitation('i4', 'org-1', 'c@example.com', 'viewer', 'hash-1'),
    ],
    ['a membership for an unknown user', () => insertMembership('org-1', 'ghost', 'viewer')],
    ['a workspace for an unknown owner', () => insertWorkspace('g1', 'ghost')],
  ];

  it.each(refused)(
    'AC-5 %s is refused with a constraint error and writes nothing',
    (_name, insert) => {
      // Given
      const before = counts();

      // When
      const attempt = insert;

      // Then
      expect(attempt).toThrow(
        expect.objectContaining({ code: expect.stringMatching(/^SQLITE_CONSTRAINT/) }),
      );
      expect(counts()).toEqual(before);
    },
  );
});
