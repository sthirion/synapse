import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRepository, type Repository, type VersionData } from './test-repository.js';
import { checkVersions } from './version-files.mjs';

let repository: Repository;
beforeEach(() => {
  repository = createRepository('1.0.0');
});
afterEach(() => repository.remove());

const setVersion = (data: VersionData) => (data.version = '0.9.0');
const setPin = (data: VersionData) => (data.dependencies!['@synapse/shared'] = '0.9.0');

describe('checkVersions', () => {
  it('passes when every place agrees and the changelog has the entry', () => {
    expect(checkVersions(repository.root)).toEqual([]);
  });

  it.each([
    ['the root package', 'package.json', setVersion],
    ['the server package', 'apps/server/package.json', setVersion],
    ['the web package', 'apps/web/package.json', setVersion],
    ['the shared package', 'packages/shared/package.json', setVersion],
    ['the e2e package', 'e2e/package.json', setVersion],
    ['the shared pin of the server', 'apps/server/package.json', setPin],
    ['the shared pin of the web app', 'apps/web/package.json', setPin],
    ['the shared pin of e2e', 'e2e/package.json', setPin],
    ['the lockfile version', 'package-lock.json', setVersion],
    [
      'the root entry of the lockfile',
      'package-lock.json',
      (data: VersionData) => setVersion(data.packages['']),
    ],
    [
      'a workspace version in the lockfile',
      'package-lock.json',
      (data: VersionData) => setVersion(data.packages['packages/shared']),
    ],
    [
      'a shared pin in the lockfile',
      'package-lock.json',
      (data: VersionData) => setPin(data.packages['apps/web']),
    ],
  ])('names the file when %s differs', (_place, file, change) => {
    repository.edit(file, change);

    const problems = checkVersions(repository.root);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^${file}: .*is "0\\.9\\.0", expected 1\\.0\\.0$`));
  });

  it('accepts a pin in devDependencies', () => {
    repository.edit('e2e/package.json', (data) => {
      data.devDependencies = data.dependencies;
      delete data.dependencies;
    });

    expect(checkVersions(repository.root)).toEqual([]);
  });

  it('reports a missing pin', () => {
    repository.edit('apps/web/package.json', (data) => delete data.dependencies);

    expect(checkVersions(repository.root)).toEqual([
      'apps/web/package.json: the @synapse/shared pin is missing, expected 1.0.0',
    ]);
  });

  it('reports a workspace that the lockfile does not list', () => {
    repository.edit('package-lock.json', (data) => delete data.packages['packages/shared']);

    expect(checkVersions(repository.root)).toEqual([
      'package-lock.json: the version of packages/shared is missing, expected 1.0.0',
    ]);
  });

  it('names a file that is not valid JSON', () => {
    repository.write('e2e/package.json', '{');

    expect(checkVersions(repository.root)).toEqual(['e2e/package.json: cannot be read as JSON']);
  });

  it('refuses a version that all places share but that is not MAJOR.MINOR.PATCH', () => {
    repository.remove();
    repository = createRepository('1.0.0-beta');

    const problems = checkVersions(repository.root);

    expect(problems).toContain(
      'package.json: version is "1.0.0-beta", expected a MAJOR.MINOR.PATCH version',
    );
  });

  it('names CHANGELOG.md when it has no entry for the version', () => {
    repository.write('CHANGELOG.md', '## Unreleased\n\n- A\n');

    expect(checkVersions(repository.root)).toEqual(['CHANGELOG.md: no entry for version 1.0.0']);
  });

  it('names CHANGELOG.md when the file is missing', () => {
    rmSync(path.join(repository.root, 'CHANGELOG.md'));

    expect(checkVersions(repository.root)).toEqual(['CHANGELOG.md: no entry for version 1.0.0']);
  });
});
