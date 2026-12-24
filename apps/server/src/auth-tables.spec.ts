import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from './db/migrate.js';
import { openSqlite } from './db/sqlite.js';

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface IndexInfo {
  name: string;
  unique: number;
}

interface ForeignKeyInfo {
  table: string;
  from: string;
  to: string;
  on_delete: string;
}

/** Expected columns per table: [name, SQLite type, nullable]. */
const COLUMNS: Record<string, [string, string, boolean][]> = {
  users: [
    ['id', 'text', false],
    ['email', 'text', false],
    ['display_name', 'text', false],
    ['email_verified', 'integer', false],
    ['image', 'text', true],
    ['created_at', 'integer', false],
    ['updated_at', 'integer', false],
  ],
  auth_sessions: [
    ['id', 'text', false],
    ['user_id', 'text', false],
    ['token', 'text', false],
    ['expires_at', 'integer', false],
    ['ip_address', 'text', true],
    ['user_agent', 'text', true],
    ['created_at', 'integer', false],
    ['updated_at', 'integer', false],
  ],
  auth_identities: [
    ['id', 'text', false],
    ['user_id', 'text', false],
    ['provider_id', 'text', false],
    ['account_id', 'text', false],
    ['password', 'text', true],
    ['access_token', 'text', true],
    ['refresh_token', 'text', true],
    ['id_token', 'text', true],
    ['access_token_expires_at', 'integer', true],
    ['refresh_token_expires_at', 'integer', true],
    ['scope', 'text', true],
    ['created_at', 'integer', false],
    ['updated_at', 'integer', false],
  ],
  auth_verifications: [
    ['id', 'text', false],
    ['identifier', 'text', false],
    ['value', 'text', false],
    ['expires_at', 'integer', false],
    ['created_at', 'integer', false],
    ['updated_at', 'integer', false],
  ],
  auth_rate_limits: [
    ['id', 'text', false],
    ['key', 'text', false],
    ['count', 'integer', false],
    ['last_request', 'integer', false],
  ],
};

/** The three non-unique indexes: table, column. */
const PLAIN_INDEXES: [string, string][] = [
  ['auth_sessions', 'user_id'],
  ['auth_identities', 'user_id'],
  ['auth_verifications', 'identifier'],
];

const NOW = 1_800_000_000_000;

let tempDir: string;
let open: Database.Database[];

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-auth-tables-'));
  open = [];
});

afterEach(() => {
  for (const connection of open) if (connection.open) connection.close();
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function openDatabase(name = 'auth.db'): Database.Database {
  const connection = openSqlite(path.join(tempDir, name));
  open.push(connection);
  return connection;
}

function migratedDatabase(): Database.Database {
  const connection = openDatabase();
  runMigrations(connection);
  return connection;
}

function columnsOf(db: Database.Database, table: string): ColumnInfo[] {
  return db.prepare(`PRAGMA table_info(${table})`).all() as ColumnInfo[];
}

function indexesOf(db: Database.Database, table: string): IndexInfo[] {
  return db.prepare(`PRAGMA index_list(${table})`).all() as IndexInfo[];
}

function indexColumns(db: Database.Database, index: string): string[] {
  return (db.prepare(`PRAGMA index_info(${index})`).all() as { name: string }[]).map(
    (row) => row.name,
  );
}

function appliedMigrations(db: Database.Database): { id: number; hash: string }[] {
  return db.prepare('SELECT id, hash FROM __drizzle_migrations ORDER BY id').all() as {
    id: number;
    hash: string;
  }[];
}

function tableNames(db: Database.Database): string[] {
  return (
    (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_\\_%' ESCAPE '\\'",
        )
        .all() as { name: string }[]
    )
      .map((row) => row.name)
      // Later migrations own the workspace, presentation and session tables, not the auth baseline.
      .filter(
        (name) =>
          ![
            'workspaces',
            'memberships',
            'invitations',
            'presentations',
            'slides',
            'images',
            'sessions',
            'participants',
            'responses',
            'session_images',
          ].includes(name),
      )
  );
}

/** A migrations folder holding only the foundation baseline (journal entry 0 and its SQL). */
function writeBaselineOnlyFolder(): string {
  const folder = path.join(tempDir, 'baseline-only');
  mkdirSync(path.join(folder, 'meta'), { recursive: true });
  cpSync(
    path.join(DEFAULT_MIGRATIONS_FOLDER, '0000_baseline.sql'),
    path.join(folder, '0000_baseline.sql'),
  );
  const journal = JSON.parse(
    readFileSync(path.join(DEFAULT_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: unknown[] };
  writeFileSync(
    path.join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }),
  );
  return folder;
}

function insertUser(db: Database.Database, id: string, email = `${id}@example.com`): void {
  db.prepare(
    'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id, email, `Name ${id}`, NOW, NOW);
}

function insertSession(db: Database.Database, id: string, userId: string, token = `t-${id}`): void {
  db.prepare(
    'INSERT INTO auth_sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, userId, token, NOW, NOW, NOW);
}

function insertIdentity(
  db: Database.Database,
  id: string,
  userId: string,
  providerId = 'credential',
  accountId = `a-${id}`,
): void {
  db.prepare(
    'INSERT INTO auth_identities (id, user_id, provider_id, account_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, userId, providerId, accountId, NOW, NOW);
}

function insertRateLimit(db: Database.Database, id: string, key: string): void {
  db.prepare('INSERT INTO auth_rate_limits (id, key, count, last_request) VALUES (?, ?, ?, ?)').run(
    id,
    key,
    1,
    NOW,
  );
}

function count(db: Database.Database, table: string, where = '1 = 1'): number {
  const row = db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`).get() as {
    total: number;
  };
  return row.total;
}

describe('auth migration on an empty database (AC-007)', () => {
  it('runMigrations creates exactly the five auth tables', () => {
    // Given
    const db = openDatabase();

    // When
    runMigrations(db);

    // Then
    expect(tableNames(db).sort()).toEqual([...Object.keys(COLUMNS)].sort());
  });

  it.each(Object.keys(COLUMNS))(
    'runMigrations gives %s its columns, types and nullability',
    (table) => {
      // Given
      const db = migratedDatabase();

      // When
      const columns = columnsOf(db, table);

      // Then
      expect(
        columns.map((column) => [column.name, column.type.toLowerCase(), column.notnull === 0]),
      ).toEqual(COLUMNS[table]);
      expect(columns.filter((column) => column.pk > 0).map((column) => column.name)).toEqual([
        'id',
      ]);
    },
  );

  it('runMigrations defaults users.email_verified to false (0)', () => {
    // Given
    const db = migratedDatabase();

    // When
    insertUser(db, 'u1');

    // Then
    const row = db.prepare('SELECT email_verified FROM users WHERE id = ?').get('u1');
    expect(row).toEqual({ email_verified: 0 });
  });

  it.each(PLAIN_INDEXES)('runMigrations creates a non-unique index on %s.%s', (table, column) => {
    // Given
    const db = migratedDatabase();

    // When
    const matching = indexesOf(db, table).filter(
      (index) => index.unique === 0 && indexColumns(db, index.name).join() === column,
    );

    // Then
    expect(matching).toHaveLength(1);
  });

  it.each([
    ['users', 'email'],
    ['auth_sessions', 'token'],
    ['auth_identities', 'provider_id,account_id'],
    ['auth_rate_limits', 'key'],
  ])('runMigrations creates a unique index on %s (%s)', (table, columns) => {
    // Given
    const db = migratedDatabase();

    // When
    const matching = indexesOf(db, table).filter(
      (index) => index.unique === 1 && indexColumns(db, index.name).join() === columns,
    );

    // Then
    expect(matching).toHaveLength(1);
  });

  it.each(['auth_sessions', 'auth_identities'])(
    'runMigrations makes %s.user_id a cascading foreign key to users.id',
    (table) => {
      // Given
      const db = migratedDatabase();

      // When
      const keys = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as ForeignKeyInfo[];

      // Then
      expect(keys).toEqual([
        expect.objectContaining({
          table: 'users',
          from: 'user_id',
          to: 'id',
          on_delete: 'CASCADE',
        }),
      ]);
    },
  );
});

describe('auth migration on a baseline database (AC-007)', () => {
  it('runMigrations applies only the new migration to a baseline-only database', () => {
    // Given
    const db = openDatabase();
    runMigrations(db, writeBaselineOnlyFolder());
    const before = appliedMigrations(db);
    expect(tableNames(db)).toEqual([]);

    // When
    runMigrations(db);

    // Then
    const after = appliedMigrations(db);
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(5);
    expect(after[0]).toEqual(before[0]);
    expect(tableNames(db).sort()).toEqual([...Object.keys(COLUMNS)].sort());
  });

  it('runMigrations run a second time applies nothing', () => {
    // Given
    const db = openDatabase();
    runMigrations(db, writeBaselineOnlyFolder());
    runMigrations(db);
    const before = appliedMigrations(db);
    insertUser(db, 'u1');

    // When
    runMigrations(db);

    // Then
    expect(appliedMigrations(db)).toEqual(before);
    expect(count(db, 'users')).toBe(1);
  });
});

describe('auth table constraints (AC-008)', () => {
  it('foreign key enforcement is on for the openSqlite connection', () => {
    // Given
    const db = migratedDatabase();

    // When
    const enabled = db.pragma('foreign_keys', { simple: true });

    // Then
    expect(enabled).toBe(1);
  });

  it('inserting a second user with the same email fails', () => {
    // Given
    const db = migratedDatabase();
    insertUser(db, 'u1', 'ada@example.com');

    // When
    const insert = () => insertUser(db, 'u2', 'ada@example.com');

    // Then
    expect(insert).toThrow(/UNIQUE constraint failed: users\.email/);
    expect(count(db, 'users')).toBe(1);
  });

  it('inserting a second session with the same token fails', () => {
    // Given
    const db = migratedDatabase();
    insertUser(db, 'u1');
    insertSession(db, 's1', 'u1', 'same-token');

    // When
    const insert = () => insertSession(db, 's2', 'u1', 'same-token');

    // Then
    expect(insert).toThrow(/UNIQUE constraint failed: auth_sessions\.token/);
  });

  it('inserting a second identity with the same provider and account fails', () => {
    // Given
    const db = migratedDatabase();
    insertUser(db, 'u1');
    insertIdentity(db, 'i1', 'u1', 'credential', 'a1');

    // When
    const insert = () => insertIdentity(db, 'i2', 'u1', 'credential', 'a1');

    // Then
    expect(insert).toThrow(
      /UNIQUE constraint failed: auth_identities\.provider_id, auth_identities\.account_id/,
    );
  });

  it('inserting an identity with the same account id and another provider succeeds', () => {
    // Given
    const db = migratedDatabase();
    insertUser(db, 'u1');
    insertIdentity(db, 'i1', 'u1', 'credential', 'a1');

    // When
    insertIdentity(db, 'i2', 'u1', 'github', 'a1');

    // Then
    expect(count(db, 'auth_identities')).toBe(2);
  });

  it('inserting a second rate limit with the same key fails', () => {
    // Given
    const db = migratedDatabase();
    insertRateLimit(db, 'r1', 'sign-in:1.2.3.4');

    // When
    const insert = () => insertRateLimit(db, 'r2', 'sign-in:1.2.3.4');

    // Then
    expect(insert).toThrow(/UNIQUE constraint failed: auth_rate_limits\.key/);
  });

  it('inserting a session for an unknown user fails with a foreign key error', () => {
    // Given
    const db = migratedDatabase();

    // When
    const insert = () => insertSession(db, 's1', 'missing');

    // Then
    expect(insert).toThrow(/FOREIGN KEY constraint failed/);
    expect(count(db, 'auth_sessions')).toBe(0);
  });

  it('inserting an identity for an unknown user fails with a foreign key error', () => {
    // Given
    const db = migratedDatabase();

    // When
    const insert = () => insertIdentity(db, 'i1', 'missing');

    // Then
    expect(insert).toThrow(/FOREIGN KEY constraint failed/);
    expect(count(db, 'auth_identities')).toBe(0);
  });

  it('deleting a user deletes its sessions and identities and leaves other users rows untouched', () => {
    // Given
    const db = migratedDatabase();
    insertUser(db, 'u1');
    insertUser(db, 'u2');
    insertSession(db, 's1', 'u1');
    insertSession(db, 's2', 'u2');
    insertIdentity(db, 'i1', 'u1');
    insertIdentity(db, 'i2', 'u2');
    insertRateLimit(db, 'r1', 'sign-in:1.2.3.4');

    // When
    db.prepare('DELETE FROM users WHERE id = ?').run('u1');

    // Then
    expect(count(db, 'users')).toBe(1);
    expect(count(db, 'auth_sessions', "user_id = 'u1'")).toBe(0);
    expect(count(db, 'auth_identities', "user_id = 'u1'")).toBe(0);
    expect(count(db, 'auth_sessions', "user_id = 'u2'")).toBe(1);
    expect(count(db, 'auth_identities', "user_id = 'u2'")).toBe(1);
    expect(count(db, 'auth_rate_limits')).toBe(1);
  });
});
