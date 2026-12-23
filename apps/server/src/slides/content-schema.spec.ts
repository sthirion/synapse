import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from '../db/migrate.js';
import { openSqlite } from '../db/sqlite.js';

const NOW = 1_700_000_000_000;

const EXPECTED_COLUMNS: Record<string, [string, boolean][]> = {
  images: [
    ['id', false],
    ['workspace_id', false],
    ['sha256', false],
    ['width', false],
    ['height', false],
    ['bytes', false],
    ['created_by', true],
    ['created_at', false],
  ],
  presentations: [
    ['id', false],
    ['workspace_id', false],
    ['title', false],
    ['title_search', false],
    ['settings', false],
    ['version', false],
    ['created_by', true],
    ['updated_by', true],
    ['created_at', false],
    ['updated_at', false],
    ['archived_at', true],
  ],
  slides: [
    ['id', false],
    ['presentation_id', false],
    ['position', false],
    ['type', false],
    ['config', false],
    ['config_version', false],
    ['ready', false],
    ['notes', false],
    ['image_id', true],
    ['image_alt', false],
    ['image_decorative', false],
    ['created_at', false],
    ['updated_at', false],
  ],
};

let tempDir: string;
let sqlite: Database.Database;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-content-schema-'));
  sqlite = openSqlite(':memory:');
});

afterEach(() => {
  if (sqlite.open) sqlite.close();
  rmSync(tempDir, { recursive: true, force: true });
});

/** A migrations folder holding the journal entries up to and including 0002_workspaces. */
function writeWorkspacesBaselineFolder(): string {
  const folder = path.join(tempDir, 'workspaces-baseline');
  mkdirSync(path.join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(
    readFileSync(path.join(DEFAULT_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((entry) => entry.tag === '0002_workspaces');
  const entries = journal.entries.slice(0, last + 1);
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

const run = (sql: string, ...parameters: unknown[]): void => {
  sqlite.prepare(sql).run(...parameters);
};

const insertUser = (id: string): void =>
  run(
    'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    id,
    `${id}@example.com`,
    `Name ${id}`,
    NOW,
    NOW,
  );

const insertWorkspace = (id: string, owner: string): void =>
  run(
    "INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES (?, ?, 'organization', ?, ?, ?)",
    id,
    id,
    owner,
    NOW,
    NOW,
  );

const insertPresentation = (id: string, workspace: string, createdBy: string | null = null): void =>
  run(
    'INSERT INTO presentations (id, workspace_id, title, title_search, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    workspace,
    id,
    id,
    createdBy,
    createdBy,
    NOW,
    NOW,
  );

const insertImage = (
  id: string,
  workspace: string,
  sha256 = `sha-${id}`,
  createdBy: string | null = null,
): void =>
  run(
    'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, 10, 10, 100, ?, ?)',
    id,
    workspace,
    sha256,
    createdBy,
    NOW,
  );

const insertSlide = (
  id: string,
  presentation: string,
  position = 0,
  imageId: string | null = null,
): void =>
  run(
    "INSERT INTO slides (id, presentation_id, position, type, config, config_version, ready, image_id, created_at, updated_at) VALUES (?, ?, ?, 'title', '{}', 1, 1, ?, ?, ?)",
    id,
    presentation,
    position,
    imageId,
    NOW,
    NOW,
  );

const ids = (table: string): string[] =>
  (sqlite.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map(
    (row) => row.id,
  );

const tableInfo = (table: string): { name: string; notnull: number; dflt_value: string | null }[] =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all() as {
    name: string;
    notnull: number;
    dflt_value: string | null;
  }[];

const foreignKeys = (table: string): { table: string; from: string; on_delete: string }[] =>
  sqlite.prepare(`PRAGMA foreign_key_list(${table})`).all() as {
    table: string;
    from: string;
    on_delete: string;
  }[];

const indexes = (table: string): { name: string; unique: number }[] =>
  sqlite.prepare(`PRAGMA index_list(${table})`).all() as { name: string; unique: number }[];

const indexColumns = (name: string): string[] =>
  (sqlite.prepare(`PRAGMA index_info(${name})`).all() as { name: string }[]).map((c) => c.name);

function expectContentSchema(): void {
  for (const [table, columns] of Object.entries(EXPECTED_COLUMNS)) {
    expect(tableInfo(table).map((column) => [column.name, column.notnull === 0])).toEqual(columns);
  }
  expect(
    sqlite
      .prepare("SELECT 1 FROM pragma_table_info('presentations') WHERE name = 'theme_id'")
      .all(),
  ).toEqual([]);
  expect(
    sqlite.prepare("SELECT 1 FROM pragma_table_info('slides') WHERE name = 'theme_id'").all(),
  ).toEqual([]);

  expect(foreignKeys('images')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ table: 'workspaces', from: 'workspace_id', on_delete: 'CASCADE' }),
      expect.objectContaining({ table: 'users', from: 'created_by', on_delete: 'SET NULL' }),
    ]),
  );
  expect(foreignKeys('presentations')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ table: 'workspaces', from: 'workspace_id', on_delete: 'CASCADE' }),
      expect.objectContaining({ table: 'users', from: 'created_by', on_delete: 'SET NULL' }),
      expect.objectContaining({ table: 'users', from: 'updated_by', on_delete: 'SET NULL' }),
    ]),
  );
  expect(foreignKeys('slides')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        table: 'presentations',
        from: 'presentation_id',
        on_delete: 'CASCADE',
      }),
      expect.objectContaining({ table: 'images', from: 'image_id', on_delete: 'SET NULL' }),
    ]),
  );

  const imageUnique = indexes('images').find((i) => i.name === 'images_workspace_sha256_unique');
  expect(imageUnique?.unique).toBe(1);
  expect(indexColumns('images_workspace_sha256_unique')).toEqual(['workspace_id', 'sha256']);
  expect(indexes('images').map((i) => i.name)).toContain('images_workspace_id_idx');

  const listIndex = indexes('presentations').find(
    (i) => i.name === 'presentations_workspace_archived_updated_idx',
  );
  expect(listIndex?.unique).toBe(0);
  expect(indexColumns('presentations_workspace_archived_updated_idx')).toEqual([
    'workspace_id',
    'archived_at',
    'updated_at',
  ]);

  const position = indexes('slides').find((i) => i.name === 'slides_presentation_position_idx');
  expect(position?.unique).toBe(0);
  expect(indexColumns('slides_presentation_position_idx')).toEqual(['presentation_id', 'position']);
  expect(indexes('slides').map((i) => i.name)).toContain('slides_image_id_idx');
}

describe('content tables migration (AC-15)', () => {
  it('AC-15 runMigrations on an empty database creates images, presentations and slides with their schema', () => {
    // Given
    // an empty database

    // When
    runMigrations(sqlite);

    // Then
    expectContentSchema();
  });

  it('AC-15 runMigrations from 0002_workspaces applies the new migration and leaves existing rows unchanged', () => {
    // Given
    runMigrations(sqlite, writeWorkspacesBaselineFolder());
    insertUser('u1');
    insertWorkspace('w1', 'u1');
    run(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES ('w1', 'u1', 'owner', ?, ?)",
      NOW,
      NOW,
    );
    const users = sqlite.prepare('SELECT * FROM users').all();
    const workspaces = sqlite.prepare('SELECT * FROM workspaces').all();
    const memberships = sqlite.prepare('SELECT * FROM memberships').all();
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'slides'").all()).toEqual(
      [],
    );

    // When
    runMigrations(sqlite);

    // Then
    expectContentSchema();
    expect(sqlite.prepare('SELECT * FROM users').all()).toEqual(users);
    expect(sqlite.prepare('SELECT * FROM workspaces').all()).toEqual(workspaces);
    expect(sqlite.prepare('SELECT * FROM memberships').all()).toEqual(memberships);
  });

  it('AC-15 omitted columns take their defaults', () => {
    // Given
    runMigrations(sqlite);
    insertUser('u1');
    insertWorkspace('w1', 'u1');

    // When
    insertPresentation('p1', 'w1');
    insertSlide('s1', 'p1');

    // Then
    expect(
      sqlite.prepare('SELECT settings, version, archived_at FROM presentations').get(),
    ).toEqual({ settings: '{}', version: 1, archived_at: null });
    expect(
      sqlite.prepare('SELECT notes, image_alt, image_decorative, image_id FROM slides').get(),
    ).toEqual({ notes: '', image_alt: '', image_decorative: 0, image_id: null });
  });
});

describe('content tables relations (AC-16)', () => {
  beforeEach(() => {
    runMigrations(sqlite);
    insertUser('owner');
    insertUser('member');
    insertWorkspace('w1', 'owner');
    insertWorkspace('w2', 'owner');
    insertPresentation('p1', 'w1', 'member');
    insertPresentation('p1b', 'w1');
    insertPresentation('p2', 'w2');
    insertImage('i1', 'w1', 'sha-1', 'member');
    insertImage('i2', 'w2');
    insertSlide('s1', 'p1', 0, 'i1');
    insertSlide('s1b', 'p1', 1);
    insertSlide('s2', 'p2', 0, 'i2');
  });

  it('AC-16 deleting a workspace removes its presentations, slides and images and leaves other workspaces untouched', () => {
    // Given
    // workspaces w1 and w2 with content

    // When
    run("DELETE FROM workspaces WHERE id = 'w1'");

    // Then
    expect(ids('presentations')).toEqual(['p2']);
    expect(ids('slides')).toEqual(['s2']);
    expect(ids('images')).toEqual(['i2']);
    expect(ids('workspaces')).toEqual(['w2']);
  });

  it('AC-16 deleting a presentation removes its slides only', () => {
    // Given
    // presentation p1 with two slides

    // When
    run("DELETE FROM presentations WHERE id = 'p1'");

    // Then
    expect(ids('slides')).toEqual(['s2']);
    expect(ids('presentations')).toEqual(['p1b', 'p2']);
    expect(ids('images')).toEqual(['i1', 'i2']);
  });

  it('AC-16 deleting an image sets slides.image_id to null and keeps the slide', () => {
    // Given
    // slide s1 references image i1

    // When
    run("DELETE FROM images WHERE id = 'i1'");

    // Then
    expect(sqlite.prepare("SELECT image_id FROM slides WHERE id = 's1'").get()).toEqual({
      image_id: null,
    });
    expect(ids('slides')).toEqual(['s1', 's1b', 's2']);
  });

  it('AC-16 deleting a non-owner member user nulls created_by and updated_by and keeps the rows', () => {
    // Given
    // the member created p1 and i1

    // When
    run("DELETE FROM users WHERE id = 'member'");

    // Then
    expect(
      sqlite.prepare("SELECT created_by, updated_by FROM presentations WHERE id = 'p1'").get(),
    ).toEqual({ created_by: null, updated_by: null });
    expect(sqlite.prepare("SELECT created_by FROM images WHERE id = 'i1'").get()).toEqual({
      created_by: null,
    });
    expect(ids('presentations')).toEqual(['p1', 'p1b', 'p2']);
    expect(ids('images')).toEqual(['i1', 'i2']);
  });

  it('AC-16 deleting the owner cascades the workspace and its content', () => {
    // Given
    // user owner owns w1 and w2

    // When
    run("DELETE FROM users WHERE id = 'owner'");

    // Then
    expect(ids('presentations')).toEqual([]);
    expect(ids('slides')).toEqual([]);
    expect(ids('images')).toEqual([]);
  });

  const refused: [string, () => void][] = [
    ['a slide with an unknown presentation_id', () => insertSlide('bad', 'ghost')],
    ['an image with an unknown workspace_id', () => insertImage('bad', 'ghost')],
    ['a presentation with an unknown workspace_id', () => insertPresentation('bad', 'ghost')],
    ['a slide with an unknown image_id', () => insertSlide('bad', 'p1', 5, 'ghost')],
    ['a second image with the same workspace and sha256', () => insertImage('i3', 'w1', 'sha-1')],
  ];

  it.each(refused)('AC-16 %s is refused with a constraint error', (_name, insert) => {
    // Given
    const before = [ids('slides').length, ids('images').length, ids('presentations').length];

    // When
    const attempt = insert;

    // Then
    expect(attempt).toThrow(
      expect.objectContaining({ code: expect.stringMatching(/^SQLITE_CONSTRAINT/) }),
    );
    expect([ids('slides').length, ids('images').length, ids('presentations').length]).toEqual(
      before,
    );
  });

  it('AC-16 the same sha256 in another workspace is accepted', () => {
    // Given
    // image i1 with sha-1 in w1

    // When
    insertImage('i4', 'w2', 'sha-1');

    // Then
    expect(ids('images')).toEqual(['i1', 'i2', 'i4']);
  });

  it('AC-16 two slides of one presentation may share a position', () => {
    // Given
    // slide s1 at position 0 in p1

    // When
    insertSlide('s-dup', 'p1', 0);

    // Then
    expect(
      (
        sqlite
          .prepare("SELECT COUNT(*) AS n FROM slides WHERE presentation_id = 'p1' AND position = 0")
          .get() as { n: number }
      ).n,
    ).toBe(2);
  });
});
