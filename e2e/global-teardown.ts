import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const RETRIES = 20;
const RETRY_DELAY_MS = 250;
const TEMP_PREFIX = 'synapse-e2e-';

/** True only for a folder directly inside the OS temp folder with the prefix the config uses. */
function isOwnedTempDir(dataDir: string): boolean {
  const resolved = path.resolve(dataDir);
  return (
    path.dirname(resolved) === path.resolve(tmpdir()) &&
    path.basename(resolved).startsWith(TEMP_PREFIX)
  );
}

/**
 * Removes the temporary database folder created by playwright.config.ts, and only that: a
 * caller-supplied E2E_DATA_DIR outside the temp folder is never deleted. The web server still
 * holds the database open while global teardown runs (Windows refuses to delete it), so the
 * removal waits for the main process to exit, after the server is stopped.
 */
export default function globalTeardown(): void {
  const dataDir = process.env.E2E_DATA_DIR;
  if (!dataDir || !isOwnedTempDir(dataDir)) return;
  process.once('exit', () => {
    try {
      rmSync(dataDir, {
        recursive: true,
        force: true,
        maxRetries: RETRIES,
        retryDelay: RETRY_DELAY_MS,
      });
    } catch (error) {
      console.warn(`E2E teardown could not remove ${dataDir}: ${String(error)}`);
    }
  });
}
