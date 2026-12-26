import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decidePublish, publishRelease } from './publish-release.mjs';
import { createRepository, type Repository } from './test-repository.js';

const SHA = 'a'.repeat(40);
const BEFORE = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);
const RELEASES = 'repos/owner/name/releases/tags';

interface Remote {
  previousVersion?: string;
  tags?: string;
  release?: 'exists' | 'missing' | 'unreachable';
  failing?: string;
}

type Run = (
  command: string,
  args: string[],
  options?: { input?: string },
) => { status: number; stdout: string; stderr: string };

/** Stands in for git and gh and records every command. */
function remote({
  previousVersion = '1.0.0',
  tags = '',
  release = 'missing',
  failing,
}: Remote = {}) {
  return vi.fn<Run>((command, args) => {
    const line = `${command} ${args.join(' ')}`;
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    const fail = (stderr: string) => ({ status: 1, stdout: '', stderr });
    if (failing && line.startsWith(failing)) return fail('boom');
    if (line.startsWith('git show')) return ok(JSON.stringify({ version: previousVersion }));
    if (line.startsWith('git for-each-ref')) return ok(tags);
    if (line.startsWith(`gh api ${RELEASES}`)) {
      if (release === 'exists') return ok('{}');
      return fail(release === 'missing' ? 'gh: Not Found (HTTP 404)' : 'gh: (HTTP 502)');
    }
    return ok();
  });
}

let repository: Repository;
beforeEach(() => {
  repository = createRepository('1.1.0');
});
afterEach(() => repository.remove());

const publish = (run: ReturnType<typeof remote>, beforeSha = BEFORE) =>
  publishRelease({ root: repository.root, sha: SHA, beforeSha, repository: 'owner/name', run });

/** The commands that write to GitHub. */
const writes = (run: ReturnType<typeof remote>) =>
  run.mock.calls
    .filter(([command, args]) => command === 'gh' && !args[1]?.startsWith(RELEASES))
    .map(([, args]) => args);

const createTag = [
  'api',
  '--method',
  'POST',
  'repos/owner/name/git/refs',
  '-f',
  'ref=refs/tags/v1.1.0',
  '-f',
  `sha=${SHA}`,
];
const createRelease = [
  'release',
  'create',
  'v1.1.0',
  '--repo',
  'owner/name',
  '--verify-tag',
  '--title',
  'v1.1.0',
  '--notes-file',
  '-',
];

describe('publishRelease', () => {
  it('creates the tag on the pushed commit, then the release with the changelog entry', () => {
    const run = remote();

    expect(publish(run)).toEqual({ action: 'create-tag-and-release', version: '1.1.0' });

    expect(writes(run)).toEqual([createTag, createRelease]);
    expect(run.mock.calls.at(-1)?.[2]).toMatchObject({ input: '- Earlier work' });
  });

  it('passes changelog text with shell and workflow syntax through unchanged, on stdin', () => {
    const notes = '- "quoted" \'text\' `backticks` $(id) ${{ github.token }}; rm -rf / && %PATH%';
    repository.write('CHANGELOG.md', `## 1.1.0 - 2027-01-01\n\n${notes}\n`);
    const run = remote();

    publish(run);

    expect(run.mock.calls.at(-1)?.[2]).toMatchObject({ input: notes });
    expect(run.mock.calls.flatMap(([, args]) => args).join(' ')).not.toContain('$(id)');
  });

  it('does nothing when the merge leaves the version as it was', () => {
    const run = remote({ previousVersion: '1.1.0', tags: `v1.1.0 ${OTHER}\n` });

    expect(publish(run)).toEqual({ action: 'unchanged', version: '1.1.0' });

    expect(run.mock.calls.map(([, args]) => args)).toEqual([['show', `${BEFORE}:package.json`]]);
  });

  it('fails without moving a tag that is on another commit', () => {
    const run = remote({ tags: `v1.1.0 ${OTHER}\n` });

    expect(() => publish(run)).toThrow('already exists on another commit');
    expect(writes(run)).toEqual([]);
  });

  it('creates only the release when the tag is already on this commit', () => {
    const run = remote({ tags: `v1.1.0 ${SHA}\n` });

    expect(publish(run).action).toBe('create-release');

    expect(writes(run)).toEqual([createRelease]);
  });

  it('reads the commit of an annotated tag', () => {
    const run = remote({ tags: `v1.1.0 ${OTHER} ${SHA}\n` });

    expect(publish(run).action).toBe('create-release');
  });

  it('changes nothing when the tag and the release exist', () => {
    const run = remote({ tags: `v1.1.0 ${SHA}\n`, release: 'exists' });

    expect(publish(run).action).toBe('done');

    expect(writes(run)).toEqual([]);
  });

  it('fails when the release cannot be looked up', () => {
    const run = remote({ tags: `v1.1.0 ${SHA}\n`, release: 'unreachable' });

    expect(() => publish(run)).toThrow('could not look up the release v1.1.0');
    expect(writes(run)).toEqual([]);
  });

  it('fails when the version is lower than the highest tag', () => {
    const run = remote({ tags: `v1.0.0 ${OTHER}\nv1.10.0 ${OTHER}\n` });

    expect(() => publish(run)).toThrow('lower than the highest tag v1.10.0');
    expect(writes(run)).toEqual([]);
  });

  it('fails before creating a tag when the changelog entry is missing', () => {
    repository.write('CHANGELOG.md', '## Unreleased\n\n## 1.0.0\n\n- A\n');
    const run = remote();

    expect(() => publish(run)).toThrow('CHANGELOG.md: no entry for version 1.1.0');
    expect(writes(run)).toEqual([]);
  });

  it('fails before creating a tag when a version place differs', () => {
    repository.edit('apps/server/package.json', (data) => (data.version = '1.0.0'));
    const run = remote();

    expect(() => publish(run)).toThrow('apps/server/package.json');
    expect(writes(run)).toEqual([]);
  });

  it('publishes when there is no commit before the push', () => {
    const run = remote();

    expect(publish(run, '0'.repeat(40)).action).toBe('create-tag-and-release');

    expect(run.mock.calls.some(([, args]) => args[0] === 'show')).toBe(false);
  });

  it.each([
    ['git show', 0],
    ['git for-each-ref', 0],
    ['gh api --method POST', 1],
    ['gh release create', 2],
  ])('stops when "%s" fails', (failing, writesTried) => {
    const run = remote({ failing });

    expect(() => publish(run)).toThrow('boom');
    expect(writes(run)).toHaveLength(writesTried);
  });

  it.each([
    ['the pushed commit', { sha: 'main', beforeSha: BEFORE, repository: 'owner/name' }],
    ['the commit before the push', { sha: SHA, beforeSha: '--output=x', repository: 'owner/name' }],
    ['the repository', { sha: SHA, beforeSha: BEFORE, repository: '' }],
  ])('refuses a bad value for %s before running anything', (_case, values) => {
    const run = remote();

    expect(() => publishRelease({ root: repository.root, run, ...values })).toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});

describe('decidePublish', () => {
  const push = { previousVersion: '1.0.0', sha: SHA, releaseExists: false };

  it('refuses a version that is not MAJOR.MINOR.PATCH', () => {
    expect(() => decidePublish({ ...push, version: '1.1.0$(id)', tags: new Map() })).toThrow(
      'not a MAJOR.MINOR.PATCH version',
    );
  });

  it('ignores tags that are not v<MAJOR>.<MINOR>.<PATCH>', () => {
    const tags = new Map([
      ['v9.0.0-rc.1', OTHER],
      ['9.0.0', OTHER],
      ['latest', OTHER],
    ]);

    expect(decidePublish({ ...push, version: '1.1.0', tags })).toBe('create-tag-and-release');
  });

  // git lists tags by name, so v1.10.0 comes before v1.9.0.
  it('compares with the highest tag by version, not by the order of the list', () => {
    const tags = new Map([
      ['v1.10.0', OTHER],
      ['v1.9.0', OTHER],
    ]);

    expect(() => decidePublish({ ...push, version: '1.9.1', tags })).toThrow(
      'lower than the highest tag v1.10.0',
    );
  });

  it('finishes an older release although a higher tag exists', () => {
    const tags = new Map([
      ['v1.1.0', SHA],
      ['v1.2.0', OTHER],
    ]);

    expect(decidePublish({ ...push, version: '1.1.0', tags })).toBe('create-release');
  });
});
