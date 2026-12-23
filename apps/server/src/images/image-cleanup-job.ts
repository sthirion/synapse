import type { Logger } from '../logger.js';
import { ImageReferenceProviderError, type ImageReferenceRegistry } from './image-references.js';
import type { ImageRepository } from './image-repository.js';
import { IMAGE_EXTENSION, isStoredFileName, isUuid, type ImageStore } from './image-store.js';

export const CLEANUP_FIRST_RUN_DELAY_MS = 60_000;
export const CLEANUP_INTERVAL_MS = 3_600_000;
/** An image or stray file must be at least this old before the cleanup may remove it. */
export const CLEANUP_GRACE_MS = 86_400_000;

export interface CleanupSummary {
  rowsDeleted: number;
  filesDeleted: number;
  foldersDeleted: number;
  durationMs: number;
}

export interface ImageCleanupJob {
  /** Schedules the first run one minute from now, then one every hour, on unref'd timers. */
  start(): void;
  /**
   * Clears the timers and sets the stop flag, so no run starts; resolves once a running pass has
   * returned (it checks the flag between steps). Call it before the database is closed.
   */
  stop(): Promise<void>;
  /** One pass; `undefined` when a pass is already running, the job is stopped, or the pass failed. */
  runOnce(): Promise<CleanupSummary | undefined>;
  /** Whether a pass is in flight; the database may close at once when it is not. */
  isRunning(): boolean;
}

export interface ImageCleanupJobOptions {
  repository: ImageRepository;
  store: ImageStore;
  registry: ImageReferenceRegistry;
  logger: Logger;
  /** The clock in milliseconds; tests pass a fake one. */
  now?: () => number;
}

/**
 * Removes orphaned images (rows, then files), stray files and the folders of deleted workspaces.
 * It never touches presentations or slides, and deletes only names the server writes.
 */
export function createImageCleanupJob({
  repository,
  store,
  registry,
  logger,
  now = Date.now,
}: ImageCleanupJobOptions): ImageCleanupJob {
  let stopped = false;
  let running: Promise<CleanupSummary | undefined> | undefined;
  let firstRun: NodeJS.Timeout | undefined;
  let hourly: NodeJS.Timeout | undefined;

  /**
   * The orphan check and the row delete of every workspace are one synchronous transaction: an
   * image attached or reused in the meantime can never be deleted, and a provider that throws
   * rolls back every row of the run. The files are removed after the commit.
   */
  function removeOrphanRows(
    cutoff: Date,
    summary: CleanupSummary,
  ): { workspaceId: string; imageId: string }[] {
    const workspaceIds = repository.listWorkspaceIds();
    const orphans = repository.transaction((tx) => {
      const doomedImages: { workspaceId: string; imageId: string }[] = [];
      for (const workspaceId of workspaceIds) {
        const candidates = tx.listUnusedBefore(workspaceId, cutoff);
        if (candidates.length === 0) continue;
        const claimed = registry.claimedImageIds(
          workspaceId,
          candidates.map((row) => row.id),
        );
        const doomed = candidates.filter((row) => !claimed.has(row.id));
        tx.deleteMany(
          workspaceId,
          doomed.map((row) => row.id),
        );
        for (const row of doomed) doomedImages.push({ workspaceId, imageId: row.id });
      }
      return doomedImages;
    });
    summary.rowsDeleted += orphans.length;
    return orphans;
  }

  async function removeStrayFiles(
    workspaceId: string,
    staleBefore: number,
    summary: CleanupSummary,
  ): Promise<void> {
    const known = new Set(repository.listIds(workspaceId));
    for (const entry of await store.listFolder(workspaceId)) {
      if (stopped) return;
      if (entry.kind !== 'file' || !isStoredFileName(entry.name)) continue;
      if (entry.mtimeMs > staleBefore) continue;
      const isRow =
        entry.name.endsWith(IMAGE_EXTENSION) &&
        known.has(entry.name.slice(0, -IMAGE_EXTENSION.length));
      if (isRow) continue;
      try {
        if (await store.removeStoredFile(workspaceId, entry.name)) summary.filesDeleted += 1;
      } catch {
        logger.warn('image_file_delete_failed', { workspaceId });
      }
    }
  }

  async function removeDeletedWorkspaceFolder(
    workspaceId: string,
    summary: CleanupSummary,
  ): Promise<void> {
    try {
      if (await store.removeFolder(workspaceId)) summary.foldersDeleted += 1;
    } catch {
      logger.warn('image_folder_delete_failed', { workspaceId });
    }
  }

  async function pass(): Promise<CleanupSummary | undefined> {
    const started = now();
    const summary: CleanupSummary = {
      rowsDeleted: 0,
      filesDeleted: 0,
      foldersDeleted: 0,
      durationMs: 0,
    };
    const staleBefore = started - CLEANUP_GRACE_MS;
    try {
      for (const { workspaceId, imageId } of removeOrphanRows(new Date(staleBefore), summary)) {
        // A file left behind is a stray the next pass removes.
        if (stopped) break;
        try {
          await store.remove(workspaceId, imageId);
          summary.filesDeleted += 1;
        } catch {
          logger.warn('image_file_delete_failed', { workspaceId, imageId });
        }
      }
      for (const folder of await store.listWorkspaceFolders()) {
        if (stopped) break;
        if (folder.kind !== 'directory' || !isUuid(folder.name)) continue;
        if (repository.workspaceExists(folder.name)) {
          await removeStrayFiles(folder.name, staleBefore, summary);
        } else {
          await removeDeletedWorkspaceFolder(folder.name, summary);
        }
      }
    } catch (error) {
      // Only the provider's name or the error's type is logged: nothing a file or decoder said.
      logger.error(
        'image_cleanup_failed',
        error instanceof ImageReferenceProviderError
          ? { name: error.providerName }
          : { errorName: error instanceof Error ? error.name : 'NonError' },
      );
      return undefined;
    }
    summary.durationMs = Math.max(0, now() - started);
    logger.info('image_cleanup_finished', { ...summary });
    return summary;
  }

  function runOnce(): Promise<CleanupSummary | undefined> {
    if (stopped || running) return Promise.resolve(undefined);
    const current = pass().finally(() => {
      running = undefined;
    });
    running = current;
    return current;
  }

  return {
    start() {
      if (stopped || firstRun || hourly) return;
      firstRun = setTimeout(() => {
        firstRun = undefined;
        hourly = setInterval(() => void runOnce(), CLEANUP_INTERVAL_MS);
        hourly.unref();
        void runOnce();
      }, CLEANUP_FIRST_RUN_DELAY_MS);
      firstRun.unref();
    },

    async stop() {
      stopped = true;
      clearTimeout(firstRun);
      clearInterval(hourly);
      firstRun = undefined;
      hourly = undefined;
      await running;
    },

    runOnce,

    isRunning: () => running !== undefined,
  };
}
