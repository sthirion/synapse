// Runs the entry scripts of scripts/release as CI and the maintainer do: a new Node.js process in a
// temporary git repository, without network and without the git configuration of the machine.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  changelog,
  createRepository,
  UNRELEASED_LINE,
  type Repository,
} from '../../../scripts/release/test-repository.js';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TIMEOUT_MS = 30_000;

let repository: Repository;

/** The environment of the child processes: nothing that points at the real repository or GitHub. */
function isolatedEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !/^(GIT_|GITHUB_|GH_|BEFORE_SHA$)/.test(name),
  );
  return {
    ...Object.fromEntries(inherited),
    GIT_CONFIG_NOSYSTEM: '1',
    // A file that does not exist, which git reads as an empty configuration.
    GIT_CONFIG_GLOBAL: path.join(repository.root, '.git', 'absent-global-config'),
    // An accidental `gh` call cannot reach GitHub.
    GH_HOST: 'github.invalid',
    GH_TOKEN: 'invalid',
    ...overrides,
  };
}

function git(...args: string[]): string {
  const result = spawnSync('git', args, {
    cwd: repository.root,
    env: isolatedEnv(),
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function commitAll(message: string): string {
  git('add', '--all');
  git('commit', '--allow-empty', '--message', message);
  return git('rev-parse', 'HEAD');
}

function runScript(script: string, args: string[] = [], env: Record<string, string> = {}) {
  const file = path.join(PROJECT_ROOT, 'scripts', 'release', script);
  return spawnSync(process.execPath, [file, ...args], {
    cwd: repository.root,
    env: isolatedEnv(env),
    encoding: 'utf8',
  });
}

/** Everything a release command could change: the files, the index, the commits and the refs. */
function repositoryState() {
  return {
    files: repository.snapshot(),
    status: git('status', '--porcelain'),
    head: git('rev-parse', 'HEAD'),
    commits: git('rev-list', '--all', '--count'),
    refs: git('for-each-ref'),
  };
}

beforeEach(() => {
  repository = createRepository('1.2.3');
  git('init', '--initial-branch=main');
  git('config', 'user.name', 'Release Test');
  git('config', 'user.email', 'release-test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  repository.write('README.md', 'Fixture\n');
  commitAll('initial');
  git('tag', 'v1.2.3');
});

afterEach(() => repository.remove());

describe('release.mjs', { timeout: TIMEOUT_MS }, () => {
  it.each([
    ['major', '2.0.0'],
    ['minor', '1.3.0'],
    ['patch', '1.2.4'],
  ])('release %s exits 0, prepares %s and commits and tags nothing', (level, version) => {
    // Given
    const before = repositoryState();
    const dayBefore = new Date().toISOString().slice(0, 10);

    // When
    const result = runScript('release.mjs', [level]);

    // Then
    const dayAfter = new Date().toISOString().slice(0, 10);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Version 1.2.3 -> ${version}.`);
    const after = repositoryState();
    expect({ head: after.head, commits: after.commits, refs: after.refs }).toEqual({
      head: before.head,
      commits: before.commits,
      refs: before.refs,
    });
    expect(git('diff', '--cached', '--name-only')).toBe('');
    expect(JSON.parse(repository.read('package.json')).version).toBe(version);
    // Either day is right when the run crosses midnight UTC.
    expect([dayBefore, dayAfter].map((day) => changelogAfterRelease(version, day))).toContain(
      repository.read('CHANGELOG.md'),
    );
    expect(runScript('check-version.mjs').status).toBe(0);
  });

  it('release with CRLF files and an untracked file exits 0 and keeps CRLF', () => {
    // Given
    for (const file of Object.keys(repository.snapshot())) {
      repository.write(file, repository.read(file).replaceAll('\n', '\r\n'));
    }
    commitAll('CRLF line endings');
    repository.write('untracked.txt', 'not part of the release\n');

    // When
    const result = runScript('release.mjs', ['patch']);

    // Then
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    for (const text of Object.values(repository.snapshot())) {
      expect(text.replaceAll('\r\n', '')).not.toContain('\n');
    }
    expect(runScript('check-version.mjs').status).toBe(0);
  });

  const refusals: [string, string[], () => void, string][] = [
    ['there is no argument', [], () => {}, 'usage: npm run release'],
    ['the argument is unknown', ['huge'], () => {}, 'usage: npm run release'],
    [
      'a tracked file has an unstaged change',
      ['minor'],
      () => repository.write('README.md', 'Changed\n'),
      'uncommitted changes to tracked files',
    ],
    [
      'a tracked file has a staged change',
      ['minor'],
      () => {
        repository.write('README.md', 'Changed\n');
        git('add', 'README.md');
      },
      'uncommitted changes to tracked files',
    ],
    [
      'there is no "Unreleased" heading',
      ['minor'],
      () => {
        repository.write('CHANGELOG.md', '# Changelog\n\n## 1.2.3 - 2027-01-01\n\n- A\n');
        commitAll('no heading');
      },
      'has no "## Unreleased" heading',
    ],
    [
      '"Unreleased" has only blank lines',
      ['minor'],
      () => {
        repository.write('CHANGELOG.md', changelog('1.2.3', ['']));
        commitAll('empty section');
      },
      '"## Unreleased" in CHANGELOG.md is empty',
    ],
    [
      'the web package has another version',
      ['minor'],
      () => {
        repository.edit('apps/web/package.json', (data) => (data.version = '1.0.0'));
        commitAll('other version');
      },
      'apps/web/package.json',
    ],
  ];

  it.each(refusals)(
    'release exits 1, prints the reason and changes nothing when %s',
    (_case, args, arrange, reason) => {
      // Given
      arrange();
      const before = repositoryState();

      // When
      const result = runScript('release.mjs', args);

      // Then
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Release refused:');
      expect(result.stderr).toContain(reason);
      expect(repositoryState()).toEqual(before);
    },
  );
});

function changelogAfterRelease(version: string, date: string): string {
  return changelog('1.2.3', []).replace(
    '## Unreleased\n\n',
    `## Unreleased\n\n## ${version} - ${date}\n\n${UNRELEASED_LINE}\n`,
  );
}

describe('check-version.mjs', { timeout: TIMEOUT_MS }, () => {
  it('check-version with one version and its changelog entry exits 0', () => {
    // When
    const result = runScript('check-version.mjs');

    // Then
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Version check passed.');
  });

  it.each([
    'package.json',
    'apps/server/package.json',
    'apps/web/package.json',
    'packages/shared/package.json',
    'e2e/package.json',
    'package-lock.json',
  ])('check-version with another version in %s exits 1 and names the file', (file) => {
    // Given
    repository.edit(file, (data) => (data.version = '0.9.0'));

    // When
    const result = runScript('check-version.mjs');

    // Then
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`\n${file}: version is "0.9.0", expected 1.2.3`);
  });

  it('check-version without a changelog entry exits 1 and names CHANGELOG.md', () => {
    // Given
    repository.write('CHANGELOG.md', '# Changelog\n\n## Unreleased\n');

    // When
    const result = runScript('check-version.mjs');

    // Then
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('CHANGELOG.md: no entry for version 1.2.3');
  });

  it('check-version on this repository exits 0', () => {
    // Given
    const file = path.join(PROJECT_ROOT, 'scripts', 'release', 'check-version.mjs');

    // When
    const result = spawnSync(process.execPath, [file], { cwd: PROJECT_ROOT, encoding: 'utf8' });

    // Then
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

describe('publish.mjs', { timeout: TIMEOUT_MS }, () => {
  const SHA = 'a'.repeat(40);

  /** Commits `version` everywhere and returns the commits before and after the push. */
  function pushVersion(version: string) {
    const beforeSha = git('rev-parse', 'HEAD');
    for (const file of Object.keys(repository.snapshot())) {
      repository.write(file, repository.read(file).replaceAll('1.2.3', version));
    }
    return { beforeSha, sha: commitAll(`version ${version}`) };
  }

  const publish = (sha: string, beforeSha: string) =>
    runScript('publish.mjs', [], {
      GITHUB_SHA: sha,
      BEFORE_SHA: beforeSha,
      GITHUB_REPOSITORY: 'example/fixture',
    });

  it.each<[string, Record<string, string>]>([
    ['both commit ids are missing', {}],
    ['the commit before the push is missing', { GITHUB_SHA: SHA }],
    ['the pushed commit is missing', { BEFORE_SHA: SHA }],
    ['a commit id is abbreviated', { GITHUB_SHA: SHA, BEFORE_SHA: 'abc1234' }],
  ])('publish exits 1 and prints the reason when %s', (_case, env) => {
    // Given
    const before = repositoryState();

    // When
    const result = runScript('publish.mjs', [], {
      GITHUB_REPOSITORY: 'example/fixture',
      ...env,
    });

    // Then
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Publish failed:');
    expect(result.stderr).toContain('must be full commit ids');
    expect(repositoryState()).toEqual(before);
  });

  it('publish of a push that keeps the version exits 0 and creates no tag', () => {
    // Given
    const beforeSha = git('rev-parse', 'HEAD');
    const sha = commitAll('no version change');
    const refs = git('for-each-ref');

    // When
    const result = publish(sha, beforeSha);

    // Then
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Version 1.2.3: unchanged.');
    expect(git('for-each-ref')).toBe(refs);
  });

  it('publish exits 1 and keeps the tag when the annotated tag is on another commit', () => {
    // Given
    git('tag', '--annotate', '--message', 'other', 'v1.3.0');
    const { sha, beforeSha } = pushVersion('1.3.0');
    const refs = git('for-each-ref');

    // When
    const result = publish(sha, beforeSha);

    // Then
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `the tag v1.3.0 already exists on another commit (${beforeSha})`,
    );
    expect(git('for-each-ref')).toBe(refs);
  });

  it('publish exits 1 when the version is lower than the highest tag', () => {
    // Given
    git('tag', 'v1.10.0');
    const { sha, beforeSha } = pushVersion('1.9.0');
    const refs = git('for-each-ref');

    // When
    const result = publish(sha, beforeSha);

    // Then
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('version 1.9.0 is lower than the highest tag v1.10.0');
    expect(git('for-each-ref')).toBe(refs);
  });
});
