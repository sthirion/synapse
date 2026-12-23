import { createHash, randomUUID } from 'node:crypto';
import { WORKSPACE_IMAGE_QUOTA_BYTES } from '@synapse/shared';
import {
  ImageNotFoundError,
  PreparedCopyStaleError,
  StorageQuotaExceededError,
  UnsupportedImageError,
} from '../errors.js';
import type { Logger } from '../logger.js';
import type { ImagePipeline } from './image-pipeline.js';
import type { ImageRepository } from './image-repository.js';
import { isUuid, type ImageStore } from './image-store.js';

/** Runs the decoding; the upload route passes the limiter's two-at-once gate. */
export type ProcessingGate = <Result>(work: () => Promise<Result>) => Promise<Result>;

const openGate: ProcessingGate = (work) => work();

export interface UploadedImage {
  id: string;
  width: number;
  height: number;
  /** The size of the stored WebP. */
  bytes: number;
  /** True when the workspace already held this file. */
  reused: boolean;
}

/** One image `prepareCopy` copied to a new file; `insertPrepared` turns it into a row. */
export interface PlannedImage {
  sourceImageId: string;
  /** The id of the new file and row. */
  id: string;
  sha256: string;
  width: number;
  height: number;
  bytes: number;
}

export interface PlannedReuse {
  sourceImageId: string;
  targetImageId: string;
}

/**
 * The result of `prepareCopy`: the planned reuses, the planned new rows and the files written for
 * them. After a commit call `release()`, after a rollback `discard()`.
 */
export class PreparedCopy {
  private readonly inserted = new Set<string>();

  constructor(
    readonly targetWorkspaceId: string,
    readonly userId: string,
    readonly reuses: readonly PlannedReuse[],
    readonly newRows: readonly PlannedImage[],
    private readonly removeFiles: (workspaceId: string, imageIds: string[]) => Promise<void>,
  ) {}

  /** Called by `insertPrepared` for a row it inserted: its file now belongs to the row. */
  markInserted(imageId: string): void {
    this.inserted.add(imageId);
  }

  /** Removes every file written by the call (after a rollback). */
  discard(): Promise<void> {
    return this.removeFiles(
      this.targetWorkspaceId,
      this.newRows.map((row) => row.id),
    );
  }

  /** Removes the written files that were not inserted (after a commit). */
  release(): Promise<void> {
    return this.removeFiles(
      this.targetWorkspaceId,
      this.newRows.filter((row) => !this.inserted.has(row.id)).map((row) => row.id),
    );
  }
}

export interface ImageServiceOptions {
  now?: () => Date;
  newId?: () => string;
}

export class ImageService {
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(
    private readonly repository: ImageRepository,
    private readonly store: ImageStore,
    private readonly pipeline: ImagePipeline,
    private readonly logger: Logger,
    options: ImageServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
  }

  /**
   * Decodes and stores the file, or reuses the workspace's copy of the same stored bytes. The file
   * is written (temp, then rename) before its row; a refused or failed upload leaves neither.
   */
  async upload(
    workspaceId: string,
    userId: string,
    file: Buffer,
    gate: ProcessingGate = openGate,
  ): Promise<UploadedImage> {
    let processed;
    try {
      processed = await gate(() => this.pipeline.process(file));
    } catch {
      // A decoder or timeout error: its message may echo file content, so it is dropped here.
      throw new UnsupportedImageError();
    }
    const sha256 = createHash('sha256').update(processed.bytes).digest('hex');
    const bytes = processed.bytes.length;

    const known = this.repository.transaction((tx) => this.reuse(tx, workspaceId, sha256));
    if (known) return { ...known, reused: true };

    const id = this.newId();
    await this.store.write(workspaceId, id, processed.bytes);
    let keepFile = false;
    try {
      const stored = this.repository.transaction((tx): UploadedImage => {
        // Decided by this one synchronous transaction: a concurrent upload may have won meanwhile.
        const winner = this.reuse(tx, workspaceId, sha256);
        if (winner) return { ...winner, reused: true };
        if (tx.sumBytes(workspaceId) + bytes > WORKSPACE_IMAGE_QUOTA_BYTES) {
          throw new StorageQuotaExceededError();
        }
        tx.insert({
          id,
          workspaceId,
          sha256,
          width: processed.width,
          height: processed.height,
          bytes,
          createdBy: userId,
          createdAt: this.now(),
        });
        return { id, width: processed.width, height: processed.height, bytes, reused: false };
      });
      keepFile = !stored.reused;
      return stored;
    } finally {
      if (!keepFile) await this.removeFiles(workspaceId, [id]);
    }
  }

  /** The stored bytes of an image of the workspace; `ImageNotFoundError` for anything else. */
  async read(workspaceId: string, imageId: string): Promise<Buffer> {
    if (!isUuid(imageId)) throw new ImageNotFoundError();
    if (!this.repository.find(workspaceId, imageId)) throw new ImageNotFoundError();
    const bytes = await this.store.read(workspaceId, imageId);
    if (!bytes) {
      this.logger.warn('image_file_missing', { workspaceId, imageId });
      throw new ImageNotFoundError();
    }
    return bytes;
  }

  /**
   * Building block for story 30 (call it before the copy transaction). Reuses the target rows that
   * already hold a source image's bytes (restarting their cleanup grace) and copies the other files
   * into the target folder. Writes nothing when the quota would be exceeded; removes what it wrote
   * when it fails.
   */
  async prepareCopy(
    sourceWorkspaceId: string,
    imageIds: readonly string[],
    targetWorkspaceId: string,
    userId: string,
  ): Promise<PreparedCopy> {
    const wanted = [...new Set(imageIds)];
    const { reuses, planned } = this.repository.transaction((tx) => {
      const rows = new Map(tx.findMany(sourceWorkspaceId, wanted).map((row) => [row.id, row]));
      const reusesFound: PlannedReuse[] = [];
      const plannedNew: PlannedImage[] = [];
      const at = this.now();
      for (const sourceImageId of wanted) {
        const source = rows.get(sourceImageId);
        if (!source) throw new ImageNotFoundError();
        const target = tx.findBySha256(targetWorkspaceId, source.sha256);
        if (target) {
          tx.touch(target.id, at);
          reusesFound.push({ sourceImageId, targetImageId: target.id });
        } else {
          plannedNew.push({
            sourceImageId,
            id: this.newId(),
            sha256: source.sha256,
            width: source.width,
            height: source.height,
            bytes: source.bytes,
          });
        }
      }
      const newBytes = plannedNew.reduce((sum, image) => sum + image.bytes, 0);
      if (tx.sumBytes(targetWorkspaceId) + newBytes > WORKSPACE_IMAGE_QUOTA_BYTES) {
        throw new StorageQuotaExceededError();
      }
      return { reuses: reusesFound, planned: plannedNew };
    });

    try {
      for (const image of planned) {
        const copied = await this.store.copy(
          sourceWorkspaceId,
          image.sourceImageId,
          targetWorkspaceId,
          image.id,
        );
        if (!copied) throw new ImageNotFoundError();
      }
    } catch (error) {
      // Removing a file that was never written is not an error, so the whole plan is removed.
      await this.removeFiles(
        targetWorkspaceId,
        planned.map((image) => image.id),
      );
      throw error;
    }
    return new PreparedCopy(targetWorkspaceId, userId, reuses, planned, (workspaceId, ids) =>
      this.removeFiles(workspaceId, ids),
    );
  }

  /**
   * Building block for story 30 (call it inside the copy transaction, with the repository bound to
   * it). Returns the final source-to-target image id map, which the copied slides must use.
   */
  insertPrepared(tx: ImageRepository, prepared: PreparedCopy): ReadonlyMap<string, string> {
    const workspaceId = prepared.targetWorkspaceId;
    const idMap = new Map<string, string>();
    for (const reuse of prepared.reuses) {
      if (!tx.find(workspaceId, reuse.targetImageId)) throw new PreparedCopyStaleError();
      idMap.set(reuse.sourceImageId, reuse.targetImageId);
    }

    const at = this.now();
    const toInsert: PlannedImage[] = [];
    for (const planned of prepared.newRows) {
      const winner = tx.findBySha256(workspaceId, planned.sha256);
      if (winner) {
        // Another copy or upload stored the same bytes first: use its row, drop our file later.
        tx.touch(winner.id, at);
        idMap.set(planned.sourceImageId, winner.id);
      } else {
        toInsert.push(planned);
      }
    }

    const newBytes = toInsert.reduce((sum, image) => sum + image.bytes, 0);
    if (newBytes > 0 && tx.sumBytes(workspaceId) + newBytes > WORKSPACE_IMAGE_QUOTA_BYTES) {
      throw new StorageQuotaExceededError();
    }
    for (const planned of toInsert) {
      tx.insert({
        id: planned.id,
        workspaceId,
        sha256: planned.sha256,
        width: planned.width,
        height: planned.height,
        bytes: planned.bytes,
        createdBy: prepared.userId,
        createdAt: at,
      });
      prepared.markInserted(planned.id);
      idMap.set(planned.sourceImageId, planned.id);
    }
    return idMap;
  }

  /** Looks the bytes up and, when found, restarts the cleanup grace; one synchronous step. */
  private reuse(
    tx: ImageRepository,
    workspaceId: string,
    sha256: string,
  ): Omit<UploadedImage, 'reused'> | undefined {
    const existing = tx.findBySha256(workspaceId, sha256);
    if (!existing) return undefined;
    tx.touch(existing.id, this.now());
    return {
      id: existing.id,
      width: existing.width,
      height: existing.height,
      bytes: existing.bytes,
    };
  }

  /** Best effort: a file that stays is a stray the hourly cleanup removes after 24 hours. */
  private async removeFiles(workspaceId: string, imageIds: readonly string[]): Promise<void> {
    for (const imageId of imageIds) {
      try {
        await this.store.remove(workspaceId, imageId);
      } catch {
        this.logger.warn('image_file_remove_failed', { workspaceId, imageId });
      }
    }
  }
}
