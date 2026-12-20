import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer, Server as NetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerType } from '@hono/node-server';
import { HealthResponse } from '@synapse/shared';
import { main } from './main.js';
import { startServer } from './server.js';

// Lets one test make runMigrations throw (through main) while all others use the real one.
const migrationFault = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock('./db/migrate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./db/migrate.js')>();
  return {
    ...actual,
    runMigrations: (...args: Parameters<typeof actual.runMigrations>) => {
      if (migrationFault.error) throw migrationFault.error;
      return actual.runMigrations(...args);
    },
  };
});

// The shipped migrations: every fresh database holds exactly one row per journal entry.
const SHIPPED_MIGRATION_COUNT = (
  JSON.parse(
    readFileSync(fileURLToPath(new URL('../drizzle/meta/_journal.json', import.meta.url)), 'utf8'),
  ) as { entries: unknown[] }
).entries.length;

const HOST = '127.0.0.1';
const MAX_START_ATTEMPTS = 5;

interface FixtureMigration {
  tag: string;
  sql: string;
}

interface MigrationRow {
  hash: string;
  created_at: number;
}

interface Started {
  server: ServerType;
  port: number;
  lines: Record<string, unknown>[];
}

const CREATE_ITEMS: FixtureMigration = {
  tag: '0000_items',
  sql: 'CREATE TABLE items (id TEXT PRIMARY KEY);',
};
const CREATE_TAGS: FixtureMigration = {
  tag: '0001_tags',
  sql: 'CREATE TABLE tags (id TEXT PRIMARY KEY);',
};
const BROKEN: FixtureMigration = { tag: '0001_broken', sql: 'THIS IS NOT SQL;' };

let tempDir: string;
let started: ServerType[];

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-db-spec-'));
  started = [];
});

afterEach(async () => {
  migrationFault.error = null;
  vi.restoreAllMocks();
  for (const server of started) {
    if (server.listening) await closeServer(server as Server);
  }
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, HOST, resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function capture(): { lines: Record<string, unknown>[]; write: (line: string) => void } {
  const lines: Record<string, unknown>[] = [];
  return {
    lines,
    write: (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  };
}

function envFor(port: number, dbPath: string): Record<string, string> {
  return { PORT: String(port), HOST, STATIC_DIR: 'static-test', DB_PATH: dbPath };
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

/** Starts on a free port, retrying when another process takes it in between. */
async function startOnFreePort(dbPath: string, migrationsFolder?: string): Promise<Started> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    const { lines, write } = capture();
    try {
      const server = await startServer({
        env: envFor(port, dbPath),
        write,
        ...(migrationsFolder ? { migrationsFolder } : {}),
      });
      started.push(server);
      return { server, port, lines };
    } catch (error) {
      const inUse = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      if (!inUse || attempt >= MAX_START_ATTEMPTS) throw error;
    }
  }
}

/** Opens its own connection; returns the applied-migration rows, or null when there is no table. */
function readMigrations(dbFile: string): MigrationRow[] | null {
  const db = new Database(dbFile);
  try {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE name = '__drizzle_migrations'")
      .get();
    if (!table) return null;
    return db
      .prepare('SELECT hash, created_at FROM __drizzle_migrations ORDER BY id')
      .all() as MigrationRow[];
  } finally {
    db.close();
  }
}

function hasTable(dbFile: string, name: string): boolean {
  const db = new Database(dbFile);
  try {
    return db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(name) !== undefined;
  } finally {
    db.close();
  }
}

/** The connection that openSqlite opened last, seen through the Database.prototype.pragma spy. */
function lastConnection(pragma: { mock: { contexts: unknown[] } }): Database.Database {
  const connection = pragma.mock.contexts.at(-1) as Database.Database | undefined;
  if (!connection) throw new Error('no database connection was opened');
  return connection;
}

/** Matches the SQLite syntax error that Drizzle wraps as the cause of the migration error. */
const SYNTAX_ERROR = {
  cause: { code: 'SQLITE_ERROR', message: expect.stringMatching(/syntax error/) as unknown },
};
const UNUSABLE_PATH_ERROR = { code: expect.stringMatching(/^(ENOTDIR|EEXIST|ENOENT)$/) as unknown };

/** Deletes the database file and its WAL side files; throws (EBUSY on Windows) while a handle is open. */
function deleteDatabaseFiles(dbFile: string): void {
  for (const file of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
    if (existsSync(file)) unlinkSync(file);
  }
}

async function getHealth(port: number): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`http://${HOST}:${port}/api/health`);
  return { status: response.status, body: await response.json() };
}

describe('database startup (AC-1)', () => {
  it('startServer with a non-existent database folder creates folder and file, applies the baseline once and serves health', async () => {
    // Given
    const dbFile = path.join(tempDir, 'nested', 'data', 'synapse.db');
    expect(existsSync(path.dirname(dbFile))).toBe(false);

    // When
    const { port, lines } = await startOnFreePort(dbFile);
    const health = await getHealth(port);

    // Then
    expect(existsSync(dbFile)).toBe(true);
    expect(readMigrations(dbFile)).toHaveLength(SHIPPED_MIGRATION_COUNT);
    expect(health.status).toBe(200);
    expect(HealthResponse.parse(health.body).status).toBe('ok');
    expect(lines.filter((line) => line['msg'] === 'server_started')).toHaveLength(1);
  });

  it('startServer calls listen only after the migration row is committed', async () => {
    // Given
    const dbFile = path.join(tempDir, 'order.db');
    const snapshots: (number | null)[] = [];
    const originalListen = NetServer.prototype.listen;
    // Only the HTTP server counts: the port probe in startOnFreePort is a plain net server.
    vi.spyOn(NetServer.prototype, 'listen').mockImplementation(function (
      this: NetServer,
      ...args: unknown[]
    ) {
      if (this instanceof Server) {
        snapshots.push(existsSync(dbFile) ? (readMigrations(dbFile)?.length ?? null) : null);
      }
      return Reflect.apply(originalListen, this, args) as NetServer;
    } as never);

    // When
    await startOnFreePort(dbFile);
    vi.restoreAllMocks();

    // Then
    expect(snapshots.length).toBeGreaterThan(0);
    expect(new Set(snapshots)).toEqual(new Set([SHIPPED_MIGRATION_COUNT]));
  });

  it('startServer with a failing migration never calls listen and closes the connection', async () => {
    // Given
    const dbFile = path.join(tempDir, 'never-listen.db');
    const folder = writeMigrations('broken-order', [BROKEN]);
    const port = await freePort();
    const pragma = vi.spyOn(Database.prototype, 'pragma');
    const listen = vi.spyOn(NetServer.prototype, 'listen');

    // When
    const attempt = startServer({
      env: envFor(port, dbFile),
      write: () => undefined,
      migrationsFolder: folder,
    });

    // Then
    await expect(attempt).rejects.toMatchObject(SYNTAX_ERROR);
    expect(listen).not.toHaveBeenCalled();
    expect(lastConnection(pragma).open).toBe(false);
  });

  it('startServer with a DB_PATH whose parent is a regular file rejects and opens no port', async () => {
    // Given
    const blocker = path.join(tempDir, 'not-a-folder');
    writeFileSync(blocker, 'x');
    const port = await freePort();
    const { lines, write } = capture();
    const listen = vi.spyOn(NetServer.prototype, 'listen');

    // When
    const attempt = startServer({ env: envFor(port, path.join(blocker, 'synapse.db')), write });

    // Then
    await expect(attempt).rejects.toMatchObject(UNUSABLE_PATH_ERROR);
    expect(listen).not.toHaveBeenCalled();
    expect(lines.filter((line) => line['msg'] === 'server_started')).toHaveLength(0);
  });

  it('startServer with :memory: creates no file and serves health', async () => {
    // Given
    const pragma = vi.spyOn(Database.prototype, 'pragma');

    // When
    const { port } = await startOnFreePort(':memory:');
    const health = await getHealth(port);

    // Then
    expect(health.status).toBe(200);
    expect(existsSync(':memory:')).toBe(false);
    const rows = lastConnection(pragma).prepare('SELECT hash FROM __drizzle_migrations').all();
    expect(rows).toHaveLength(SHIPPED_MIGRATION_COUNT);
  });

  it('startServer with :memory: and a failing migration rejects, proving migrations run in memory', async () => {
    // Given
    const folder = writeMigrations('memory-broken', [BROKEN]);
    const port = await freePort();
    const listen = vi.spyOn(NetServer.prototype, 'listen');

    // When
    const attempt = startServer({
      env: envFor(port, ':memory:'),
      write: () => undefined,
      migrationsFolder: folder,
    });

    // Then
    await expect(attempt).rejects.toMatchObject(SYNTAX_ERROR);
    expect(listen).not.toHaveBeenCalled();
  });
});

describe('database restart (AC-2)', () => {
  it('startServer restarted on the same file keeps one identical migration row and serves health', async () => {
    // Given
    const dbFile = path.join(tempDir, 'restart.db');
    const first = await startOnFreePort(dbFile);
    const before = readMigrations(dbFile);
    await closeServer(first.server as Server);

    // When
    const second = await startOnFreePort(dbFile);
    const health = await getHealth(second.port);

    // Then
    expect(before).toHaveLength(SHIPPED_MIGRATION_COUNT);
    expect(readMigrations(dbFile)).toEqual(before);
    expect(health.status).toBe(200);
  });

  it('startServer restarted with a non-idempotent migration skips it instead of failing', async () => {
    // Given
    const dbFile = path.join(tempDir, 'skip.db');
    const folder = writeMigrations('non-idempotent', [CREATE_ITEMS]);
    const first = await startOnFreePort(dbFile, folder);
    const before = readMigrations(dbFile);
    await closeServer(first.server as Server);

    // When
    const second = await startOnFreePort(dbFile, folder);

    // Then
    expect(second.server.listening).toBe(true);
    expect(readMigrations(dbFile)).toEqual(before);
  });

  it('startServer with one more migration applies only the new one', async () => {
    // Given
    const dbFile = path.join(tempDir, 'incremental.db');
    const first = await startOnFreePort(dbFile, writeMigrations('one', [CREATE_ITEMS]));
    const before = readMigrations(dbFile);
    await closeServer(first.server as Server);

    // When
    await startOnFreePort(dbFile, writeMigrations('two', [CREATE_ITEMS, CREATE_TAGS]));

    // Then
    const rows = readMigrations(dbFile);
    expect(rows).toHaveLength(2);
    expect(rows?.[0]).toEqual(before?.[0]);
    expect(hasTable(dbFile, 'tags')).toBe(true);
  });
});

describe('database connection settings (AC-3)', () => {
  it('startServer on a file opens the database in WAL mode with the configured pragmas', async () => {
    // Given
    const dbFile = path.join(tempDir, 'pragmas.db');
    const pragma = vi.spyOn(Database.prototype, 'pragma');

    // When
    await startOnFreePort(dbFile);

    // Then
    const connection = lastConnection(pragma);
    expect(connection.open).toBe(true);
    expect(connection.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(connection.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(connection.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(connection.pragma('synchronous', { simple: true })).toBe(1);
  });

  it('startServer persists WAL mode in the database file', async () => {
    // Given
    const dbFile = path.join(tempDir, 'wal.db');
    await startOnFreePort(dbFile);

    // When
    const probe = new Database(dbFile);
    const mode = probe.pragma('journal_mode', { simple: true });
    probe.close();

    // Then
    expect(mode).toBe('wal');
  });
});

describe('database failure handling (AC-4)', () => {
  it('startServer with invalid migration SQL rejects with the SQLite error, opens no port, closes the connection and releases the file', async () => {
    // Given
    const dbFile = path.join(tempDir, 'failed.db');
    const folder = writeMigrations('broken', [CREATE_ITEMS, BROKEN]);
    const port = await freePort();
    const { lines, write } = capture();
    const pragma = vi.spyOn(Database.prototype, 'pragma');
    const listen = vi.spyOn(NetServer.prototype, 'listen');

    // When
    const attempt = startServer({
      env: envFor(port, dbFile),
      write,
      migrationsFolder: folder,
    });

    // Then
    await expect(attempt).rejects.toMatchObject(SYNTAX_ERROR);
    expect(listen).not.toHaveBeenCalled();
    expect(lines.filter((line) => line['msg'] === 'server_started')).toHaveLength(0);
    expect(lastConnection(pragma).open).toBe(false);
    expect(() => deleteDatabaseFiles(dbFile)).not.toThrow();
    expect(existsSync(dbFile)).toBe(false);
  });

  it('startServer with a failing second migration records no row for it and keeps the first', async () => {
    // Given
    const dbFile = path.join(tempDir, 'partial.db');
    const first = await startOnFreePort(dbFile, writeMigrations('good', [CREATE_ITEMS]));
    const before = readMigrations(dbFile);
    await closeServer(first.server as Server);

    const port = await freePort();

    // When
    const attempt = startServer({
      env: envFor(port, dbFile),
      write: () => undefined,
      migrationsFolder: writeMigrations('good-then-broken', [CREATE_ITEMS, BROKEN]),
    });

    // Then
    await expect(attempt).rejects.toMatchObject(SYNTAX_ERROR);
    expect(readMigrations(dbFile)).toEqual(before);
  });

  it('startServer when the port is in use closes the database so the file can be deleted', async () => {
    // Given
    const dbFile = path.join(tempDir, 'port-busy.db');
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, HOST, resolve));
    const { port } = blocker.address() as AddressInfo;
    const pragma = vi.spyOn(Database.prototype, 'pragma');

    try {
      // When
      const attempt = startServer({ env: envFor(port, dbFile), write: () => undefined });

      // Then
      await expect(attempt).rejects.toMatchObject({ code: 'EADDRINUSE' });
      expect(lastConnection(pragma).open).toBe(false);
      expect(() => deleteDatabaseFiles(dbFile)).not.toThrow();
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('startServer when creating the HTTP server throws synchronously rejects with that error and closes the database', async () => {
    // Given
    const dbFile = path.join(tempDir, 'sync-throw.db');
    const port = await freePort();
    const failure = new Error('listen blew up');
    const pragma = vi.spyOn(Database.prototype, 'pragma');
    vi.spyOn(NetServer.prototype, 'listen').mockImplementation(() => {
      throw failure;
    });

    // When
    const attempt = startServer({ env: envFor(port, dbFile), write: () => undefined });

    // Then
    await expect(attempt).rejects.toBe(failure);
    expect(lastConnection(pragma).open).toBe(false);
    expect(() => deleteDatabaseFiles(dbFile)).not.toThrow();
    expect(existsSync(dbFile)).toBe(false);
  });

  it('main with an unusable DB_PATH writes one startup_failed line and sets exit code 1', async () => {
    // Given
    const blocker = path.join(tempDir, 'not-a-folder');
    writeFileSync(blocker, 'x');
    const port = await freePort();
    const lines: string[] = [];
    const codes: number[] = [];
    const listen = vi.spyOn(NetServer.prototype, 'listen');

    // When
    await main({
      env: envFor(port, path.join(blocker, 'synapse.db')),
      write: (line) => lines.push(line),
      setExitCode: (code) => codes.push(code),
    });

    // Then
    expect(codes).toEqual([1]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ level: 'error', msg: 'startup_failed' });
    expect(lines.join('')).not.toContain('server_started');
    expect(listen).not.toHaveBeenCalled();
  });

  it('main when runMigrations throws writes one startup_failed line, sets exit code 1 and closes the database', async () => {
    // Given
    const dbFile = path.join(tempDir, 'main-migration-failed.db');
    const port = await freePort();
    const lines: string[] = [];
    const codes: number[] = [];
    const pragma = vi.spyOn(Database.prototype, 'pragma');
    const listen = vi.spyOn(NetServer.prototype, 'listen');
    migrationFault.error = new Error('migration exploded');

    // When
    await main({
      env: envFor(port, dbFile),
      write: (line) => lines.push(line),
      setExitCode: (code) => codes.push(code),
    });

    // Then
    expect(codes).toEqual([1]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      level: 'error',
      msg: 'startup_failed',
      error: { message: 'migration exploded' },
    });
    expect(listen).not.toHaveBeenCalled();
    expect(lastConnection(pragma).open).toBe(false);
  });
});

describe('database lifetime', () => {
  it('closing the server closes the database so the file and its WAL files can be deleted', async () => {
    // Given
    const dbFile = path.join(tempDir, 'lifetime.db');
    const pragma = vi.spyOn(Database.prototype, 'pragma');
    const { server } = await startOnFreePort(dbFile);
    const connection = lastConnection(pragma);
    expect(connection.open).toBe(true);

    // When
    await closeServer(server as Server);

    // Then
    expect(connection.open).toBe(false);
    expect(() => deleteDatabaseFiles(dbFile)).not.toThrow();
    expect(existsSync(dbFile)).toBe(false);
  });
});
