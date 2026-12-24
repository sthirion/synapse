import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ServerType } from '@hono/node-server';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createImageCleanupJob } from '../images/image-cleanup-job.js';
import { ImageReferenceRegistry } from '../images/image-references.js';
import { createImageRepository } from '../images/image-repository.js';
import { createImageStore } from '../images/image-store.js';
import { createLogger } from '../logger.js';
import { startServer } from '../server.js';
import { TEST_HOST, closeServer, createFileTestDatabase, freePort } from '../test-support.js';
import { createSessionImageReferenceProvider } from './image-references.js';

/** Long past the 24-hour grace period, whatever the clock says. */
const OLD = 1_700_000_000_000;

let dataDir: string;
let dbPath: string;
let sqlite: Database.Database | undefined;
let server: ServerType | undefined;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-session-images-'));
  dbPath = path.join(dataDir, 'synapse.db');
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (server?.listening) await closeServer(server as Server);
  server = undefined;
  if (sqlite?.open) sqlite.close();
  sqlite = undefined;
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const fileOf = (workspaceId: string, imageId: string): string =>
  path.join(dataDir, 'images', workspaceId, `${imageId}.webp`);

/** A migrated database file with one user and ways to seed workspaces, images and sessions. */
function seed() {
  const database = createFileTestDatabase(dbPath);
  const connection = database.sqlite;
  sqlite = connection;
  const userId = randomUUID();
  connection
    .prepare(
      'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(userId, 'ada@example.com', 'Ada', OLD, OLD);

  const addWorkspace = (): string => {
    const id = randomUUID();
    connection
      .prepare(
        "INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES (?, 'Team', 'organization', ?, ?, ?)",
      )
      .run(id, userId, OLD, OLD);
    return id;
  };
  /** An image row and its file, unused by any slide. */
  const addImage = (workspaceId: string): string => {
    const id = randomUUID();
    connection
      .prepare(
        'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_at) VALUES (?, ?, ?, 10, 10, 5, ?)',
      )
      .run(id, workspaceId, id, OLD);
    mkdirSync(path.dirname(fileOf(workspaceId, id)), { recursive: true });
    writeFileSync(fileOf(workspaceId, id), 'bytes');
    return id;
  };
  const addSession = (workspaceId: string, status: string, ...imageIds: string[]): string => {
    const id = randomUUID();
    connection
      .prepare(
        "INSERT INTO sessions (id, workspace_id, mode, status, title, content_snapshot, state, started_at) VALUES (?, ?, 'live', ?, 'Team day', '{}', '{}', ?)",
      )
      .run(id, workspaceId, status, OLD);
    for (const imageId of imageIds) {
      connection
        .prepare('INSERT INTO session_images (session_id, image_id) VALUES (?, ?)')
        .run(id, imageId);
    }
    return id;
  };
  const rowExists = (imageId: string): boolean =>
    connection.prepare('SELECT 1 FROM images WHERE id = ?').get(imageId) !== undefined;

  return { ...database, addWorkspace, addImage, addSession, rowExists };
}

type Seeded = ReturnType<typeof seed>;

/** Whether the row and the file of an image are still there. */
const kept = (s: Seeded, workspaceId: string, imageId: string): [boolean, boolean] => [
  s.rowExists(imageId),
  existsSync(fileOf(workspaceId, imageId)),
];

function cleanupJobFor(s: Seeded) {
  const registry = new ImageReferenceRegistry();
  registry.registerImageReferenceProvider(createSessionImageReferenceProvider(s.db));
  return createImageCleanupJob({
    repository: createImageRepository(s.db),
    store: createImageStore(dataDir),
    registry,
    logger: createLogger({ level: 'error', write: () => undefined }),
  });
}

describe('session images and the cleanup job (AC-12)', () => {
  it.each(['lobby', 'live', 'ended'])(
    'keeps the row and file of an old image used only by a session in status %s',
    async (status) => {
      // Given
      const s = seed();
      const workspace = s.addWorkspace();
      const used = s.addImage(workspace);
      s.addSession(workspace, status, used);

      // When
      const summary = await cleanupJobFor(s).runOnce();

      // Then
      expect(summary?.rowsDeleted).toBe(0);
      expect(kept(s, workspace, used)).toEqual([true, true]);
    },
  );

  it('deletes an old image that has no slide and no session', async () => {
    // Given
    const s = seed();
    const workspace = s.addWorkspace();
    const used = s.addImage(workspace);
    const unused = s.addImage(workspace);
    s.addSession(workspace, 'live', used);

    // When
    await cleanupJobFor(s).runOnce();

    // Then
    expect(kept(s, workspace, unused)).toEqual([false, false]);
    expect(kept(s, workspace, used)).toEqual([true, true]);
  });

  it('deletes the image in the run after its only session is deleted', async () => {
    // Given
    const s = seed();
    const workspace = s.addWorkspace();
    const image = s.addImage(workspace);
    const session = s.addSession(workspace, 'ended', image);
    const job = cleanupJobFor(s);
    await job.runOnce();
    expect(kept(s, workspace, image)).toEqual([true, true]);

    // When
    s.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(session);
    await job.runOnce();

    // Then
    expect(kept(s, workspace, image)).toEqual([false, false]);
  });

  it('claims an image for its own workspace only and nothing for an empty list', () => {
    // Given
    const s = seed();
    const mine = s.addWorkspace();
    const other = s.addWorkspace();
    const image = s.addImage(mine);
    s.addSession(mine, 'live', image);
    s.addSession(mine, 'ended', image);
    const provider = createSessionImageReferenceProvider(s.db);

    // When
    const claims = [
      provider.claimedImageIds(mine, [image]),
      provider.claimedImageIds(other, [image]),
      provider.claimedImageIds(mine, []),
    ];

    // Then
    expect(claims.map((ids) => [...ids])).toEqual([[image], [], []]);
  });

  it('startServer registers the provider "sessions" before the first cleanup run', async () => {
    // Given
    const s = seed();
    const workspace = s.addWorkspace();
    const used = s.addImage(workspace);
    const unused = s.addImage(workspace);
    s.addSession(workspace, 'ended', used);
    s.sqlite.close();
    const order: string[] = [];
    const register = ImageReferenceRegistry.prototype.registerImageReferenceProvider;
    vi.spyOn(ImageReferenceRegistry.prototype, 'registerImageReferenceProvider').mockImplementation(
      function (this: ImageReferenceRegistry, provider) {
        order.push(`registered ${provider.name}`);
        register.call(this, provider);
      },
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    server = await startServer({
      env: {
        PORT: String(await freePort()),
        HOST: TEST_HOST,
        STATIC_DIR: 'static-test',
        DB_PATH: dbPath,
        DATA_DIR: dataDir,
      },
      write: (line) => {
        if (line.includes('image_cleanup_finished')) order.push('cleanup finished');
      },
    });

    // When the first run is due, one minute after the start
    vi.advanceTimersByTime(60_000);
    for (let attempt = 0; attempt < 120 && !order.includes('cleanup finished'); attempt += 1) {
      await sleep(25);
    }

    // Then
    expect(order).toEqual(['registered sessions', 'cleanup finished']);
    expect(existsSync(fileOf(workspace, used))).toBe(true);
    expect(existsSync(fileOf(workspace, unused))).toBe(false);
    await closeServer(server as Server);
    sqlite = createFileTestDatabase(dbPath).sqlite;
    expect(sqlite.prepare('SELECT id FROM images').pluck().all()).toEqual([used]);
  });
});
