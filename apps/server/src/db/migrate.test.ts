import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { openSqlite } from './sqlite.js';

let tempDir: string;
let sqlite: Database.Database;

interface FixtureMigration {
  tag: string;
  sql: string;
}

/** Writes a Drizzle migrations folder (SQL files plus a valid journal). */
function writeMigrations(name: string, migrations: FixtureMigration[]): string {
  const folder = path.join(tempDir, name);
  mkdirSync(path.join(folder, 'meta'), { recursive: true });
  const entries = migrations.map((migration, idx) => ({
    idx,
    version: '6',
    when: 1_700_000_000_000 + idx * 1000,
    tag: migration.tag,
    breakpoints: true,
  }));
  writeFileSync(
    path.join(folder, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'sqlite', entries }),
  );
  for (const migration of migrations) {
    writeFileSync(path.join(folder, `${migration.tag}.sql`), migration.sql);
  }
  return folder;
}

function migrationRows(): { hash: string; created_at: number }[] {
  return sqlite.prepare('SELECT hash, created_at FROM __drizzle_migrations ORDER BY id').all() as {
    hash: string;
    created_at: number;
  }[];
}

const CREATE_ITEMS: FixtureMigration = {
  tag: '0000_items',
  sql: 'CREATE TABLE items (id TEXT PRIMARY KEY);',
};
const CREATE_TAGS: FixtureMigration = {
  tag: '0001_tags',
  sql: 'CREATE TABLE tags (id TEXT PRIMARY KEY);',
};

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-migrate-'));
  sqlite = openSqlite(':memory:');
});

afterEach(() => {
  if (sqlite.open) sqlite.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('runMigrations', () => {
  it('runMigrations with the real baseline migration records exactly one row', () => {
    // When
    runMigrations(sqlite, DEFAULT_MIGRATIONS_FOLDER);

    // Then
    expect(migrationRows()).toHaveLength(1);
  });

  it('runMigrations with the real baseline migration creates no product table', () => {
    // When
    runMigrations(sqlite, DEFAULT_MIGRATIONS_FOLDER);

    // Then
    const tables = sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_\\_%' ESCAPE '\\'",
      )
      .all();
    expect(tables).toEqual([]);
  });

  it('runMigrations a second time skips applied migrations even when the SQL is not idempotent', () => {
    // Given
    const folder = writeMigrations('non-idempotent', [CREATE_ITEMS]);
    runMigrations(sqlite, folder);
    const before = migrationRows();

    // When
    const again = () => runMigrations(sqlite, folder);

    // Then
    expect(again).not.toThrow();
    expect(migrationRows()).toEqual(before);
  });

  it('runMigrations with a new migration applies only the new one', () => {
    // Given
    runMigrations(sqlite, writeMigrations('one', [CREATE_ITEMS]));
    const first = migrationRows();

    // When
    runMigrations(sqlite, writeMigrations('two', [CREATE_ITEMS, CREATE_TAGS]));

    // Then
    const rows = migrationRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(first[0]);
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'tags'").all()).toHaveLength(
      1,
    );
  });

  it('runMigrations with invalid SQL throws and leaves no row and no partial change', () => {
    // Given
    const folder = writeMigrations('broken', [
      { tag: '0000_broken', sql: 'CREATE TABLE ok (id TEXT);\n--> statement-breakpoint\nNOT SQL;' },
    ]);

    // When
    const attempt = () => runMigrations(sqlite, folder);

    // Then
    expect(attempt).toThrow(
      expect.objectContaining({
        cause: expect.objectContaining({
          code: 'SQLITE_ERROR',
          message: expect.stringMatching(/syntax error/),
        }),
      }),
    );
    expect(migrationRows()).toHaveLength(0);
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'ok'").all()).toHaveLength(
      0,
    );
  });

  it('runMigrations with a missing folder throws', () => {
    // When
    const attempt = () => runMigrations(sqlite, path.join(tempDir, 'nope'));

    // Then
    expect(attempt).toThrow(/_journal\.json/);
  });
});
