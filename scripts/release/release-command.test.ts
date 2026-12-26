import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareRelease } from './release-command.mjs';
import { changelog, createRepository, type Repository } from './test-repository.js';
import { checkVersions } from './version-files.mjs';

let repository: Repository;
beforeEach(() => {
  repository = createRepository('1.2.3');
});
afterEach(() => repository.remove());

const gitStatus = (stdout = '', status = 0) =>
  vi.fn(() => ({ status, stdout, stderr: status === 0 ? '' : 'not a git repository' }));
const release = (args: string[], run = gitStatus()) =>
  prepareRelease({ root: repository.root, args, run, now: new Date('2027-01-15T23:30:00-05:00') });

describe('prepareRelease', () => {
  it.each([
    ['major', '2.0.0'],
    ['minor', '1.3.0'],
    ['patch', '1.2.4'],
  ])('raises every place for %s and dates the unreleased lines', (level, version) => {
    expect(release([level])).toEqual({ previous: '1.2.3', version });

    expect(checkVersions(repository.root)).toEqual([]);
    expect(JSON.parse(repository.read('package.json')).version).toBe(version);
    const lock = JSON.parse(repository.read('package-lock.json'));
    expect(lock.packages['apps/web'].dependencies['@synapse/shared']).toBe(version);
    expect(lock.packages['node_modules/other'].version).toBe('0.1.0');
    // 23:30 in UTC-5 is the next day in UTC.
    expect(repository.read('CHANGELOG.md')).toContain(
      `## Unreleased\n\n## ${version} - 2027-01-16\n\n- Quiz slides\n`,
    );
  });

  it('only asks git for the status of tracked files, so nothing is committed or tagged', () => {
    const run = gitStatus();

    release(['patch'], run);

    expect(run.mock.calls).toEqual([
      ['git', ['status', '--porcelain', '--untracked-files=no'], { cwd: repository.root }],
    ]);
  });

  it('keeps CRLF line endings and the final newline', () => {
    const file = 'apps/server/package.json';
    repository.write(file, repository.read(file).replaceAll('\n', '\r\n'));

    release(['patch']);

    const text = repository.read(file);
    expect(text.endsWith('}\r\n')).toBe(true);
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  const refusals: [string, string[], () => ReturnType<typeof gitStatus>, () => void, string][] = [
    ['there is no argument', [], gitStatus, () => {}, 'usage'],
    ['the argument is unknown', ['huge'], gitStatus, () => {}, 'usage'],
    ['there are two arguments', ['minor', 'patch'], gitStatus, () => {}, 'usage'],
    [
      'a tracked file has an unstaged change',
      ['minor'],
      () => gitStatus(' M README.md\n'),
      () => {},
      'uncommitted changes',
    ],
    [
      'a tracked file has a staged change',
      ['minor'],
      () => gitStatus('M  README.md\n'),
      () => {},
      'uncommitted changes',
    ],
    ['git fails', ['minor'], () => gitStatus('', 128), () => {}, 'not a git repository'],
    [
      'there is no "Unreleased" heading',
      ['minor'],
      gitStatus,
      () => repository.write('CHANGELOG.md', '## 1.2.3\n\n- A\n'),
      'no "## Unreleased" heading',
    ],
    [
      '"Unreleased" has only blank lines',
      ['minor'],
      gitStatus,
      () => repository.write('CHANGELOG.md', changelog('1.2.3', [''])),
      'is empty',
    ],
    [
      'the web package has another version',
      ['minor'],
      gitStatus,
      () => repository.edit('apps/web/package.json', (data) => (data.version = '1.0.0')),
      'apps/web/package.json',
    ],
  ];

  it.each(refusals)('changes no file when %s', (_case, args, status, arrange, reason) => {
    arrange();
    const before = repository.snapshot();

    expect(() => release(args, status())).toThrow(reason);

    expect(repository.snapshot()).toEqual(before);
  });
});
