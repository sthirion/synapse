// Run by .github/workflows/release.yml on a push to main.
import process from 'node:process';
import { publishRelease } from './publish-release.mjs';

try {
  const { action, version } = publishRelease({
    root: process.cwd(),
    sha: process.env.GITHUB_SHA,
    beforeSha: process.env.BEFORE_SHA,
    repository: process.env.GITHUB_REPOSITORY,
  });
  process.stdout.write(`Version ${version}: ${action}.\n`);
} catch (error) {
  process.stderr.write(`Publish failed: ${error.message}\n`);
  process.exitCode = 1;
}
