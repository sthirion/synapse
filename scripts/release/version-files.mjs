// Every place that holds the repository version. Node.js built-ins only: CI runs the check before `npm ci`.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CHANGELOG_FILE, getVersionEntry } from './changelog.mjs';
import { isVersion } from './semver.mjs';

const SHARED_PACKAGE = '@synapse/shared';
const WORKSPACES = ['apps/server', 'apps/web', 'packages/shared', 'e2e'];
const PINNING_WORKSPACES = ['apps/server', 'apps/web', 'e2e'];
const DEPENDENCY_SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];
const LOCK_FILE = 'package-lock.json';
const PACKAGE_FILES = ['package.json', ...WORKSPACES.map((dir) => `${dir}/package.json`)];

function readDocument(root, file) {
  const text = readFileSync(path.join(root, file), 'utf8');
  return {
    data: JSON.parse(text),
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    finalNewline: text.endsWith('\n'),
  };
}

function pinHolder(manifest) {
  const section = DEPENDENCY_SECTIONS.find((name) => manifest?.[name]?.[SHARED_PACKAGE]);
  return manifest?.[section ?? 'dependencies'];
}

/** A place is one version string: `holder[key]` inside `file`. */
function placesOf(file, data) {
  if (file !== LOCK_FILE) {
    const places = [{ file, label: 'version', holder: data, key: 'version' }];
    if (PINNING_WORKSPACES.includes(path.posix.dirname(file))) {
      const label = `the ${SHARED_PACKAGE} pin`;
      places.push({ file, label, holder: pinHolder(data), key: SHARED_PACKAGE });
    }
    return places;
  }
  const places = [{ file, label: 'version', holder: data, key: 'version' }];
  for (const dir of ['', ...WORKSPACES]) {
    const entry = data.packages?.[dir];
    const name = dir === '' ? 'the root package' : dir;
    places.push({ file, label: `the version of ${name}`, holder: entry, key: 'version' });
    if (PINNING_WORKSPACES.includes(dir)) {
      const label = `the ${SHARED_PACKAGE} pin of ${dir}`;
      places.push({ file, label, holder: pinHolder(entry), key: SHARED_PACKAGE });
    }
  }
  return places;
}

/** The value most places agree on, so that the report names the odd one out, even when it is the root. */
function commonValue(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** Reads all places. `problems` is empty only when they all hold the same MAJOR.MINOR.PATCH version. */
export function readVersions(root) {
  const documents = new Map();
  const places = [];
  const problems = [];
  for (const file of [...PACKAGE_FILES, LOCK_FILE]) {
    try {
      const document = readDocument(root, file);
      documents.set(file, document);
      places.push(...placesOf(file, document.data));
    } catch {
      problems.push(`${file}: cannot be read as JSON`);
    }
  }
  const version = commonValue(places.map((place) => place.holder?.[place.key]).filter(isVersion));
  for (const place of places) {
    const value = place.holder?.[place.key];
    if (version !== undefined && value === version) continue;
    const found = value === undefined ? 'is missing' : `is "${value}"`;
    const expected = version ?? 'a MAJOR.MINOR.PATCH version';
    problems.push(`${place.file}: ${place.label} ${found}, expected ${expected}`);
  }
  return { version, places, documents, problems };
}

/** All problems of the version places and of the changelog entry, each starting with the file name. */
export function checkVersions(root) {
  const { version, problems } = readVersions(root);
  if (version === undefined) return problems;
  let changelog = '';
  try {
    changelog = readFileSync(path.join(root, CHANGELOG_FILE), 'utf8');
  } catch {
    // A missing changelog is reported below as a missing entry.
  }
  if (getVersionEntry(changelog, version) === null) {
    return [...problems, `${CHANGELOG_FILE}: no entry for version ${version}`];
  }
  return problems;
}

/** The new content of every version file, without writing anything. */
export function renderVersionFiles({ places, documents }, version) {
  for (const place of places) place.holder[place.key] = version;
  return new Map(
    [...documents].map(([file, { data, eol, finalNewline }]) => {
      const text = JSON.stringify(data, null, 2).replaceAll('\n', eol);
      return [file, finalNewline ? `${text}${eol}` : text];
    }),
  );
}

export function writeFiles(root, files) {
  for (const [file, content] of files) writeFileSync(path.join(root, file), content);
}
