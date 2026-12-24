import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { openSqlite } from '../db/sqlite.js';
import { createSessionImageReferenceProvider } from './image-references.js';

let sqlite: Database.Database;

/** A workspace with one image and one session in `status` that uses it. */
function seed(suffix: string, status: string): void {
  sqlite.exec(`
    INSERT INTO users (id, email, display_name, created_at, updated_at)
      VALUES ('u-${suffix}', '${suffix}@example.com', 'Ada', 0, 0);
    INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at)
      VALUES ('w-${suffix}', 'W', 'organization', 'u-${suffix}', 0, 0);
    INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_at)
      VALUES ('i-${suffix}', 'w-${suffix}', 'h', 1, 1, 1, 0);
    INSERT INTO sessions (id, workspace_id, mode, status, title, content_snapshot, state, started_at)
      VALUES ('s-${suffix}', 'w-${suffix}', 'live', '${status}', 'T', '{}', '{}', 0);
    INSERT INTO session_images (session_id, image_id) VALUES ('s-${suffix}', 'i-${suffix}');
  `);
}

const provider = () => createSessionImageReferenceProvider(createDatabase(sqlite));

beforeEach(() => {
  sqlite = openSqlite(':memory:');
  runMigrations(sqlite);
});

afterEach(() => {
  sqlite.close();
});

describe('session image reference provider', () => {
  it('is named sessions', () => {
    expect(provider().name).toBe('sessions');
  });

  it.each(['lobby', 'live', 'ended'])('claims the image of a %s session only', (status) => {
    seed('a', status);

    const claimed = provider().claimedImageIds('w-a', ['i-a', 'unused']);

    expect(claimed).toEqual(new Set(['i-a']));
  });

  it('claims nothing for another workspace', () => {
    seed('a', 'live');
    seed('b', 'live');

    expect(provider().claimedImageIds('w-b', ['i-a'])).toEqual(new Set());
  });

  it('claims nothing for an empty list', () => {
    seed('a', 'live');

    expect(provider().claimedImageIds('w-a', [])).toEqual(new Set());
  });

  it('claims nothing once the session is deleted', () => {
    seed('a', 'ended');
    sqlite.exec("DELETE FROM sessions WHERE id = 's-a'");

    expect(provider().claimedImageIds('w-a', ['i-a'])).toEqual(new Set());
  });
});
