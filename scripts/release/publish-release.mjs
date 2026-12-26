// Tags a merged version and publishes its GitHub release. Safe to run again for the same commit.
// Changelog text and versions are only ever passed as arguments or on stdin, never through a shell.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CHANGELOG_FILE, getVersionEntry } from './changelog.mjs';
import { runCommand } from './run-command.mjs';
import { compareVersions, isVersion } from './semver.mjs';
import { checkVersions } from './version-files.mjs';

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const NO_COMMIT = '0'.repeat(40);

/**
 * What a push to main has to do. `tags` maps tag names to commits; `releaseExists` only matters when
 * the tag is already on this commit.
 */
export function decidePublish({ version, previousVersion, sha, tags, releaseExists }) {
  if (version === previousVersion) return 'unchanged';
  if (!isVersion(version)) {
    throw new Error(`"${version}" is not a MAJOR.MINOR.PATCH version`);
  }
  const tag = `v${version}`;
  const tagged = tags.get(tag);
  if (tagged !== undefined) {
    if (tagged !== sha) {
      throw new Error(`the tag ${tag} already exists on another commit (${tagged})`);
    }
    return releaseExists ? 'done' : 'create-release';
  }
  const highest = [...tags.keys()]
    .filter((name) => name.startsWith('v') && isVersion(name.slice(1)))
    .map((name) => name.slice(1))
    .sort(compareVersions)
    .at(-1);
  if (highest !== undefined && compareVersions(version, highest) < 0) {
    throw new Error(`version ${version} is lower than the highest tag v${highest}`);
  }
  return 'create-tag-and-release';
}

export function publishRelease({ root, sha, beforeSha, repository, run = runCommand }) {
  if (!COMMIT_PATTERN.test(sha ?? '') || !COMMIT_PATTERN.test(beforeSha ?? '')) {
    throw new Error('the pushed commit and the commit before the push must be full commit ids');
  }
  if (!repository) {
    throw new Error('the repository name is missing');
  }

  const call = (command, args, options) => run(command, args, { cwd: root, ...options });
  const must = (command, args, options) => {
    const result = call(command, args, options);
    if (result.status !== 0) {
      throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed: ${result.stderr.trim()}`);
    }
    return result.stdout;
  };

  const versionOf = (packageJson) => JSON.parse(packageJson).version;
  const version = versionOf(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const previousVersion =
    beforeSha === NO_COMMIT
      ? undefined
      : versionOf(must('git', ['show', `${beforeSha}:package.json`]));
  if (version === previousVersion) return { action: 'unchanged', version };

  // Before any tag: a tag must never point to a commit without its changelog entry.
  const problems = checkVersions(root);
  if (problems.length > 0) {
    throw new Error(`the version check failed:\n${problems.join('\n')}`);
  }

  const tag = `v${version}`;
  const format = '--format=%(refname:strip=2) %(objectname) %(*objectname)';
  const tags = new Map(
    must('git', ['for-each-ref', format, 'refs/tags'])
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        // An annotated tag lists the tag object first and the commit it points to second.
        const [name, object, peeled] = line.trim().split(' ');
        return [name, peeled || object];
      }),
  );

  let releaseExists = false;
  if (tags.get(tag) === sha) {
    const release = call('gh', ['api', `repos/${repository}/releases/tags/${tag}`]);
    if (release.status !== 0 && !release.stderr.includes('HTTP 404')) {
      throw new Error(`could not look up the release ${tag}: ${release.stderr.trim()}`);
    }
    releaseExists = release.status === 0;
  }

  const action = decidePublish({ version, previousVersion, sha, tags, releaseExists });
  if (action === 'create-tag-and-release') {
    // The API refuses a ref that exists, so a tag is never moved.
    const refs = `repos/${repository}/git/refs`;
    must('gh', ['api', '--method', 'POST', refs, '-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`]);
  }
  if (action !== 'done') {
    const notes = getVersionEntry(readFileSync(path.join(root, CHANGELOG_FILE), 'utf8'), version);
    must(
      'gh',
      [
        'release',
        'create',
        tag,
        '--repo',
        repository,
        '--verify-tag',
        '--title',
        tag,
        '--notes-file',
        '-',
      ],
      { input: notes },
    );
  }
  return { action, version };
}
