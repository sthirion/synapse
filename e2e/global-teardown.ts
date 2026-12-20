import { rmSync } from 'node:fs';

const RETRIES = 20;
const RETRY_DELAY_MS = 250;

/**
 * Removes the temporary database folder created by playwright.config.ts. The web server still
 * holds the database open while global teardown runs (Windows refuses to delete it), so the
 * removal waits for the main process to exit, after the server is stopped.
 */
export default function globalTeardown(): void {
  const dataDir = process.env.E2E_DATA_DIR;
  if (!dataDir) return;
  process.once('exit', () => {
    try {
      rmSync(dataDir, {
        recursive: true,
        force: true,
        maxRetries: RETRIES,
        retryDelay: RETRY_DELAY_MS,
      });
    } catch {
      // Best effort: the operating system clears its temp folder eventually.
    }
  });
}
