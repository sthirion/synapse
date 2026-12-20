import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REQUIRED_BUILDS = ['apps/server/dist/index.js', 'apps/web/dist/index.html'];

/** The tests run the built server and client; fail fast when a build is missing. */
export default function globalSetup(): void {
  const missing = REQUIRED_BUILDS.filter((file) => !existsSync(path.join(REPO_ROOT, file)));
  if (missing.length > 0) {
    throw new Error(`Missing build output (${missing.join(', ')}). Run "npm run build" first.`);
  }
}
