// Test fixture: a temporary folder with every version place, never the real repository files.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PINNING = ['apps/server', 'apps/web', 'e2e'];
export const WORKSPACES = ['apps/server', 'apps/web', 'packages/shared', 'e2e'];
export const UNRELEASED_LINE = '- Quiz slides';

/** The parts of a package.json or package-lock.json entry that the tests change. */
export interface VersionData {
  version: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  packages: Record<string, VersionData>;
}

export function changelog(version: string, unreleased: string[] = [UNRELEASED_LINE]): string {
  return [
    '# Changelog',
    '',
    '## Unreleased',
    '',
    ...unreleased,
    '',
    `## ${version} - 2027-01-01`,
    '',
    '- Earlier work',
    '',
  ].join('\n');
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const manifest = (dir: string, version: string) => ({
  name: dir,
  version,
  ...(PINNING.includes(dir) ? { dependencies: { '@synapse/shared': version } } : {}),
});

export function createRepository(version = '1.2.3') {
  const root = mkdtempSync(path.join(tmpdir(), 'synapse-release-'));
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
  const edit = (file: string, change: (data: VersionData) => void) => {
    const data = JSON.parse(read(file));
    change(data);
    write(file, json(data));
  };

  write('package.json', json({ name: 'synapse', version }));
  for (const dir of WORKSPACES) write(`${dir}/package.json`, json(manifest(dir, version)));
  const packages = Object.fromEntries(WORKSPACES.map((dir) => [dir, manifest(dir, version)]));
  write(
    'package-lock.json',
    json({
      name: 'synapse',
      version,
      packages: {
        '': { name: 'synapse', version },
        ...packages,
        // A third-party package with its own version must be left alone.
        'node_modules/other': { version: '0.1.0' },
      },
    }),
  );
  write('CHANGELOG.md', changelog(version));

  const files = [
    'package.json',
    ...WORKSPACES.map((dir) => `${dir}/package.json`),
    'package-lock.json',
    'CHANGELOG.md',
  ];
  return {
    root,
    read,
    write,
    edit,
    snapshot: () => Object.fromEntries(files.map((file) => [file, read(file)])),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

export type Repository = ReturnType<typeof createRepository>;
