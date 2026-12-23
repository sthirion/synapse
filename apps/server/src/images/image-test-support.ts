import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { createLogger } from '../logger.js';
import { createTestDatabase } from '../test-support.js';
import type { ImagePipeline } from './image-pipeline.js';
import { createImageRepository, type ImageRow } from './image-repository.js';

export const AT = 1_700_000_000_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const ADA = '00000000-0000-4000-8000-0000000000c1';
export const WS1 = '00000000-0000-4000-8000-0000000000a1';
export const WS2 = '00000000-0000-4000-8000-0000000000b2';

/** A UUID for the n-th test image (valid for the store's id check). */
export const imageIdOf = (n: number): string =>
  `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const sha256Of = (bytes: Uint8Array | string): string =>
  createHash('sha256').update(bytes).digest('hex');

/** Creates a temporary `DATA_DIR`-like folder per call and removes all of them after each test. */
export function useTempDirs(): () => string {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  return () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'synapse-images-'));
    made.push(dir);
    return dir;
  };
}

/** A logger that records its lines as parsed entries. */
export function recordingLogger() {
  const lines: string[] = [];
  const logger = createLogger({ level: 'debug', write: (line) => lines.push(line) });
  const entries = (msg: string): Record<string, unknown>[] =>
    lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry['msg'] === msg);
  return { logger, lines, entries };
}

/** A pipeline that returns the input as the "stored" bytes with fixed dimensions. */
export function echoPipeline(width = 40, height = 30): ImagePipeline & { calls: number } {
  const pipeline = {
    calls: 0,
    process(input: Buffer) {
      pipeline.calls += 1;
      return Promise.resolve({ bytes: input, width, height });
    },
  };
  return pipeline;
}

/** A migrated in-memory database with one user, two workspaces and a way to seed images and slides. */
export function createImageFixture() {
  const { db, sqlite } = createTestDatabase();
  sqlite
    .prepare(
      'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(ADA, 'ada@example.com', 'Ada', AT, AT);
  for (const id of [WS1, WS2]) {
    sqlite
      .prepare(
        "INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES (?, 'Team', 'organization', ?, ?, ?)",
      )
      .run(id, ADA, AT, AT);
  }
  const repository = createImageRepository(db);

  const addImage = (values: Partial<ImageRow> & { id: string }): ImageRow => {
    const row: ImageRow = {
      workspaceId: WS1,
      sha256: sha256Of(values.id),
      width: 40,
      height: 30,
      bytes: 100,
      createdBy: ADA,
      createdAt: new Date(AT),
      ...values,
    };
    repository.insert(row);
    return row;
  };

  /** Inserts a presentation with one slide that uses the image. */
  const addSlideUsing = (imageId: string, workspaceId = WS1, archived = false): void => {
    const presentationId = `30000000-0000-4000-8000-${imageId.slice(-12)}`;
    sqlite
      .prepare(
        `INSERT INTO presentations (id, workspace_id, title, title_search, settings, version, created_by, updated_by, created_at, updated_at, archived_at)
         VALUES (?, ?, 't', 't', '{}', 1, ?, ?, ?, ?, ?)`,
      )
      .run(presentationId, workspaceId, ADA, ADA, AT, AT, archived ? AT : null);
    sqlite
      .prepare(
        `INSERT INTO slides (id, presentation_id, position, type, config, config_version, ready, notes, image_id, image_alt, image_decorative, created_at, updated_at)
         VALUES (?, ?, 0, 'title', '{}', 1, 1, '', ?, '', 0, ?, ?)`,
      )
      .run(`40000000-0000-4000-8000-${imageId.slice(-12)}`, presentationId, imageId, AT, AT);
  };

  const countRows = (table: string): number =>
    (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  return { db, sqlite, repository, addImage, addSlideUsing, countRows };
}
