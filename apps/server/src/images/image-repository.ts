import { and, eq, inArray, lte, notExists, sql } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { images, slides, workspaces } from '../db/schema.js';

export interface ImageRow {
  id: string;
  workspaceId: string;
  sha256: string;
  width: number;
  height: number;
  bytes: number;
  createdBy: string | null;
  createdAt: Date;
}

/** The only code that touches the `images` table (and reads `slides` to find unused images). */
export interface ImageRepository {
  /** The size of an image of this workspace; `undefined` when unknown or of another workspace. */
  findImageSize(
    workspaceId: string,
    imageId: string,
  ): { width: number; height: number } | undefined;
  find(workspaceId: string, imageId: string): ImageRow | undefined;
  findBySha256(workspaceId: string, sha256: string): ImageRow | undefined;
  /** The rows of this workspace with these ids (unknown ids are absent). */
  findMany(workspaceId: string, imageIds: readonly string[]): ImageRow[];
  /** The sum of `bytes` of every row of the workspace, orphans included. */
  sumBytes(workspaceId: string): number;
  insert(row: ImageRow): void;
  /** Sets `created_at`, which restarts the cleanup grace period. */
  touch(imageId: string, at: Date): void;
  /** Rows of the workspace created at or before `createdAtOrBefore` that no slide uses. */
  listUnusedBefore(workspaceId: string, createdAtOrBefore: Date): ImageRow[];
  deleteMany(workspaceId: string, imageIds: readonly string[]): void;
  listIds(workspaceId: string): string[];
  workspaceExists(workspaceId: string): boolean;
  listWorkspaceIds(): string[];
  /** Runs `work` on a repository bound to one synchronous transaction: all of it or none. */
  transaction<Result>(work: (tx: ImageRepository) => Result): Result;
}

/** The size of an image of the workspace; takes the database or a transaction handle. */
export function findImageSize(
  db: Database,
  workspaceId: string,
  imageId: string,
): { width: number; height: number } | undefined {
  return db
    .select({ width: images.width, height: images.height })
    .from(images)
    .where(and(eq(images.workspaceId, workspaceId), eq(images.id, imageId)))
    .get();
}

function build(db: Database): ImageRepository {
  return {
    findImageSize: (workspaceId, imageId) => findImageSize(db, workspaceId, imageId),

    find(workspaceId, imageId) {
      return db
        .select()
        .from(images)
        .where(and(eq(images.workspaceId, workspaceId), eq(images.id, imageId)))
        .get();
    },

    findBySha256(workspaceId, sha256) {
      return db
        .select()
        .from(images)
        .where(and(eq(images.workspaceId, workspaceId), eq(images.sha256, sha256)))
        .get();
    },

    findMany(workspaceId, imageIds) {
      if (imageIds.length === 0) return [];
      return db
        .select()
        .from(images)
        .where(and(eq(images.workspaceId, workspaceId), inArray(images.id, [...imageIds])))
        .all();
    },

    sumBytes(workspaceId) {
      const row = db
        .select({ total: sql<number>`coalesce(sum(${images.bytes}), 0)` })
        .from(images)
        .where(eq(images.workspaceId, workspaceId))
        .get();
      return row?.total ?? 0;
    },

    insert(row) {
      db.insert(images).values(row).run();
    },

    touch(imageId, at) {
      db.update(images).set({ createdAt: at }).where(eq(images.id, imageId)).run();
    },

    listUnusedBefore(workspaceId, createdAtOrBefore) {
      return db
        .select()
        .from(images)
        .where(
          and(
            eq(images.workspaceId, workspaceId),
            lte(images.createdAt, createdAtOrBefore),
            notExists(
              db
                .select({ one: sql`1` })
                .from(slides)
                .where(eq(slides.imageId, images.id)),
            ),
          ),
        )
        .all();
    },

    deleteMany(workspaceId, imageIds) {
      if (imageIds.length === 0) return;
      db.delete(images)
        .where(and(eq(images.workspaceId, workspaceId), inArray(images.id, [...imageIds])))
        .run();
    },

    listIds(workspaceId) {
      return db
        .select({ id: images.id })
        .from(images)
        .where(eq(images.workspaceId, workspaceId))
        .all()
        .map((row) => row.id);
    },

    workspaceExists(workspaceId) {
      return (
        db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .get() !== undefined
      );
    },

    listWorkspaceIds() {
      return db
        .select({ id: workspaces.id })
        .from(workspaces)
        .all()
        .map((row) => row.id);
    },

    transaction(work) {
      // better-sqlite3 transactions are synchronous: no await inside.
      return db.transaction((tx) => work(build(tx)));
    },
  };
}

export function createImageRepository(db: Database): ImageRepository {
  return build(db);
}
