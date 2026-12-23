import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSqlite } from '../db/sqlite.js';
import { startServer } from '../server.js';
import { TEST_HOST, closeServer, createFileTestDatabase, freePort } from '../test-support.js';

const NOW = 1_700_000_000_000;

let tempDir: string;
let dbPath: string;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-ws-startup-'));
  dbPath = path.join(tempDir, 'synapse.db');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(tempDir, { recursive: true, force: true });
});

/** A migrated file database with U1 and U2 (no workspace) and U3 (with a personal workspace). */
function seed(): void {
  const { sqlite } = createFileTestDatabase(dbPath);
  for (const id of ['u1', 'u2', 'u3']) {
    sqlite
      .prepare(
        'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, `${id}@example.com`, id, NOW, NOW);
  }
  sqlite
    .prepare(
      "INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES ('w3', 'Personal', 'personal', 'u3', ?, ?)",
    )
    .run(NOW, NOW);
  sqlite
    .prepare(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES ('w3', 'u3', 'owner', ?, ?)",
    )
    .run(NOW, NOW);
  sqlite.close();
}

function read<Row>(sql: string): Row[] {
  const sqlite = openSqlite(dbPath);
  try {
    return sqlite.prepare(sql).all() as Row[];
  } finally {
    sqlite.close();
  }
}

async function boot(): Promise<{ lines: Record<string, unknown>[] }> {
  const lines: Record<string, unknown>[] = [];
  const port = await freePort();
  const server = await startServer({
    env: {
      PORT: String(port),
      HOST: TEST_HOST,
      STATIC_DIR: 'static-test',
      DB_PATH: dbPath,
      DATA_DIR: path.join(tempDir, 'data'),
    },
    write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  await closeServer(server);
  return { lines };
}

const backfilled = (lines: Record<string, unknown>[]) =>
  lines.filter((line) => line['msg'] === 'personal_workspaces_backfilled');

describe('startup backfill (AC-10)', () => {
  it('AC-10 startServer gives each user without one a personal workspace, keeps U3 unchanged and logs created 2 before listening', async () => {
    // Given
    seed();

    // When
    const { lines } = await boot();

    // Then
    const personal = read<{ id: string; owner_user_id: string }>(
      "SELECT id, owner_user_id FROM workspaces WHERE kind = 'personal' ORDER BY owner_user_id",
    );
    expect(personal.map((row) => row.owner_user_id)).toEqual(['u1', 'u2', 'u3']);
    expect(personal.find((row) => row.owner_user_id === 'u3')?.id).toBe('w3');
    expect(
      read<{ role: string }>(
        "SELECT m.role AS role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE w.kind = 'personal' AND m.user_id = w.owner_user_id",
      ).map((row) => row.role),
    ).toEqual(['owner', 'owner', 'owner']);
    expect(backfilled(lines)).toHaveLength(1);
    expect(backfilled(lines)[0]).toMatchObject({ level: 'info', created: 2 });
    const order = lines.map((line) => line['msg']);
    expect(order.indexOf('personal_workspaces_backfilled')).toBeLessThan(
      order.indexOf('server_started'),
    );
  });

  it('AC-10 starting again creates nothing and logs created 0', async () => {
    // Given
    seed();
    await boot();
    const before = read<{ id: string }>('SELECT id FROM workspaces ORDER BY id');

    // When
    const { lines } = await boot();

    // Then
    expect(read<{ id: string }>('SELECT id FROM workspaces ORDER BY id')).toEqual(before);
    expect(backfilled(lines)[0]).toMatchObject({ created: 0 });
  });

  it('AC-10 when the backfill throws startServer rejects, closes the database and opens no port', async () => {
    // Given
    seed();
    const { sqlite } = createFileTestDatabase(dbPath);
    sqlite.exec(
      "CREATE TRIGGER fail_workspace BEFORE INSERT ON workspaces BEGIN SELECT RAISE(ABORT, 'backfill-failure'); END",
    );
    sqlite.close();
    const closeSpy = vi.spyOn(Sqlite.prototype, 'close');
    const port = await freePort();
    const lines: string[] = [];

    // When
    const attempt = startServer({
      env: {
        PORT: String(port),
        HOST: TEST_HOST,
        STATIC_DIR: 'static-test',
        DB_PATH: dbPath,
        DATA_DIR: path.join(tempDir, 'data'),
      },
      write: (line) => lines.push(line),
    });

    // Then
    await expect(attempt).rejects.toThrow();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(lines.join('\n')).not.toContain('server_started');
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, TEST_HOST, resolve);
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    expect(
      read<{ id: string }>("SELECT id FROM workspaces WHERE owner_user_id IN ('u1', 'u2')"),
    ).toEqual([]);
  });
});
