import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CHANGELOG_FILE, moveUnreleased } from './changelog.mjs';
import { runCommand } from './run-command.mjs';
import { bumpVersion, RELEASE_LEVELS } from './semver.mjs';
import { readVersions, renderVersionFiles, writeFiles } from './version-files.mjs';

function assertCleanTree(root, run) {
  const status = run('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root });
  if (status.status !== 0) {
    throw new Error(`git status failed: ${status.stderr.trim()}`);
  }
  if (status.stdout.trim() !== '') {
    throw new Error('the working tree has uncommitted changes to tracked files');
  }
}

/**
 * Raises the version in every place and dates the unreleased changelog lines. Every refusal happens
 * before the first write. It commits, tags and pushes nothing.
 */
export function prepareRelease({ root, args, now = new Date(), run = runCommand }) {
  const [level] = args;
  if (args.length !== 1 || !RELEASE_LEVELS.includes(level)) {
    throw new Error(`usage: npm run release -- <${RELEASE_LEVELS.join('|')}>`);
  }
  assertCleanTree(root, run);
  const versions = readVersions(root);
  if (versions.problems.length > 0) {
    throw new Error(`the versions differ:\n${versions.problems.join('\n')}`);
  }
  const version = bumpVersion(versions.version, level);
  const changelog = readFileSync(path.join(root, CHANGELOG_FILE), 'utf8');
  const date = now.toISOString().slice(0, 10);
  const files = renderVersionFiles(versions, version);
  files.set(CHANGELOG_FILE, moveUnreleased(changelog, version, date));
  writeFiles(root, files);
  return { previous: versions.version, version };
}
