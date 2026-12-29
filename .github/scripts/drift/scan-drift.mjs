#!/usr/bin/env node
// Scans the codebase for dependency and pattern drift and updates the pattern registry.
// Config: .github/scripts/drift/drift.config.json. State: .github/memorybank/patterns/drift-state.json
// Usage: node scan-drift.mjs [--json] [--dry-run] | --check [--annotate github|ado]
//   --json     print a machine-readable report (used by @drift)
//   --dry-run  report only; don't write the registry or the state file
//   --check    for CI: write nothing, list the drift since the last committed scan, exit 1 if any
//   --annotate with --check: print the list as CI warnings and exit 0 (for pull requests)
// Exit code 2: bad arguments, or (without --check) no files under the config roots; nothing is written.

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import {
  loadConfig, walkFiles, rootWarnings, collectLibraries, majorOf, toRepoPath, inPaths, git, blameDates, utcDate,
  readTable, writeTable, PATTERN_COLUMNS, LIBRARY_COLUMNS, configPath, registryPath, statePath,
} from './drift-lib.mjs';

const argv = process.argv.slice(2);
const args = new Set(argv);
const asJson = args.has('--json');
const check = args.has('--check');
const dryRun = check || args.has('--dry-run');
const annotate = args.has('--annotate') ? argv[argv.indexOf('--annotate') + 1] : null;
if (args.has('--annotate') && (!check || !['github', 'ado'].includes(annotate))) {
  console.error('--annotate goes with --check and takes github or ado.');
  process.exit(2);
}
const today = utcDate();
const MAX_FILE_BYTES = 1024 * 1024;

if (!existsSync(registryPath)) {
  console.error(`Registry not found: ${toRepoPath(registryPath)}`);
  process.exit(1);
}

const config = loadConfig();
const files = walkFiles(config.roots, config.excludeDirs);
const warnings = rootWarnings(config.roots, files);
for (const warning of warnings) console.warn(`WARNING: ${warning}`); // stderr, so --json stays parseable
// A scan that sees no code must not record an empty baseline, or mark every library Removed.
// --check writes nothing and reports the warning with the rest, so a new project's pipeline passes.
if (!check && files.length === 0) {
  console.error(`No files under roots [${config.roots.join(', ')}] - set roots in ${toRepoPath(configPath)}`);
  process.exit(2);
}
// Uncommitted work is counted by the scan but not part of the commit it records.
const dirty = (git(['status', '--porcelain', '--untracked-files=all', '--', ...config.roots]) ?? '')
  .split('\n').filter(Boolean).map((line) => line.slice(3));
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : null;
const baseline = state === null;
const head = git(['rev-parse', 'HEAD'])?.trim() ?? null;
const since = state?.lastScan ?? null;

// --- Libraries ---
const libs = collectLibraries(files);
const prevLibs = state?.libraries ?? {};
const libInfo = (key, lib) => ({ key, ecosystem: lib.ecosystem, name: lib.name, version: lib.version, manifest: lib.manifest });
const added = baseline ? [] : [...libs].filter(([key]) => !(key in prevLibs)).map(([key, lib]) => libInfo(key, lib));
const removed = Object.entries(prevLibs)
  .filter(([key]) => !libs.has(key))
  .map(([key, lib]) => ({ key, version: lib.version, manifest: lib.manifest }));
const majorBumped = [...libs]
  .filter(([key, lib]) => {
    const before = prevLibs[key] && majorOf(prevLibs[key].version);
    const after = majorOf(lib.version);
    return before && after && before !== after;
  })
  .map(([key, lib]) => ({ key, from: prevLibs[key].version, to: lib.version, manifest: lib.manifest }));

// --- Patterns ---
const textCache = new Map();
const blameCache = new Map();
const linesOf = (file) => {
  if (!textCache.has(file)) {
    textCache.set(file, statSync(file).size > MAX_FILE_BYTES ? [] : readFileSync(file, 'utf8').split(/\r?\n/));
  }
  return textCache.get(file);
};
const datesOf = (file) => {
  if (!blameCache.has(file)) blameCache.set(file, blameDates(file));
  return blameCache.get(file);
};

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#|<!--)/;

// Zero-based line numbers where each match of a global regex starts.
function matchStartLines(text, re) {
  const lines = [];
  let line = 0;
  let cursor = 0;
  for (const m of text.matchAll(re)) {
    let nl;
    while ((nl = text.indexOf('\n', cursor)) !== -1 && nl < m.index) {
      line++;
      cursor = nl + 1;
    }
    lines.push(line);
  }
  return lines;
}

const patternResults = config.patterns.map((p) => {
  const flags = (p.flags ?? '').replace(/[^imsu]/g, '');
  const re = new RegExp(p.regex, p.multiline ? `${flags}g` : flags);
  const fileRe = p.fileRegex ? new RegExp(p.fileRegex, `${flags.replace('m', '')}m`) : null;
  const extensions = p.extensions ?? null;
  const result = { name: p.name, scope: p.scope ?? 'any', files: 0, occurrences: 0, oldest: null, newest: null, skills: p.skills ?? [], matchedFiles: [] };
  for (const file of files) {
    if (extensions && !extensions.some((ext) => file.endsWith(ext))) continue;
    if (!inPaths(p.paths, toRepoPath(file))) continue;
    const lines = linesOf(file);
    if (fileRe && !fileRe.test(lines.join('\n'))) continue;
    const scanned = p.ignoreComments ? lines.map((line) => (COMMENT_LINE.test(line) ? '' : line)) : lines;
    const hits = p.multiline
      ? matchStartLines(scanned.join('\n'), re)
      : scanned.flatMap((line, i) => (re.test(line) ? [i] : []));
    if (hits.length === 0) continue;
    result.files++;
    result.occurrences += hits.length;
    result.matchedFiles.push(toRepoPath(file));
    const dates = datesOf(file);
    for (const i of hits) {
      const d = dates?.[i];
      if (!d) continue;
      if (!result.oldest || d < result.oldest) result.oldest = d;
      if (!result.newest || d > result.newest) result.newest = d;
    }
  }
  return result;
});

// --- Registry ---
let content = readFileSync(registryPath, 'utf8');
const autoRemoved = [];

const prevPatternRows = new Map(readTable(content, 'patterns', PATTERN_COLUMNS).map((r) => [r.Pattern, r]));
const patternRows = patternResults.map((r) => {
  const prev = prevPatternRows.get(r.name);
  let status = prev?.Status || 'Candidate';
  if (status === 'Deprecated' && r.files === 0) {
    status = 'Removed';
    autoRemoved.push(r.name);
  }
  r.status = status;
  r.previousFiles = prev && prev.Files !== '' && !Number.isNaN(Number(prev.Files)) ? Number(prev.Files) : null;
  return {
    Pattern: r.name,
    Scope: r.scope,
    Status: status,
    Files: r.files,
    Occurrences: r.occurrences,
    'Oldest use': r.oldest ?? '—',
    'Newest use': r.newest ?? '—',
    Skills: r.skills.length ? r.skills.map((s) => `\`${s}\``).join(', ') : prev?.Skills || '—',
    Notes: prev?.Notes ?? '',
  };
});
const configured = new Set(patternResults.map((r) => r.name));
for (const [name, row] of prevPatternRows) if (!configured.has(name)) patternRows.push(row);

const prevLibRows = new Map(readTable(content, 'libraries', LIBRARY_COLUMNS).map((r) => [`${r.Ecosystem}:${r.Library}`, r]));
const libraryRows = [...libs]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([key, lib]) => {
    const prev = prevLibRows.get(key);
    let status = prev?.Status || (baseline ? 'Active' : 'Candidate');
    if (status === 'Removed') status = 'Candidate';
    return { Library: lib.name, Ecosystem: lib.ecosystem, Version: lib.version, Status: status, 'First seen': prev?.['First seen'] || today, Notes: prev?.Notes ?? '' };
  });
for (const [key, row] of prevLibRows) {
  if (libs.has(key)) continue;
  if (row.Status === 'Deprecated') autoRemoved.push(key);
  libraryRows.push({ ...row, Status: row.Status === 'Ignored' ? 'Ignored' : 'Removed' });
}

content = writeTable(content, 'patterns', PATTERN_COLUMNS, patternRows);
content = writeTable(content, 'libraries', LIBRARY_COLUMNS, libraryRows);
content = content.replace(/^Last scan:.*$/m, `Last scan: ${today}${head ? ` (\`${head.slice(0, 7)}\`)` : ''}`);

if (!dryRun) {
  writeFileSync(registryPath, content);
  const libraries = Object.fromEntries([...libs].map(([key, lib]) => [key, { version: lib.version, manifest: lib.manifest }]));
  writeFileSync(statePath, `${JSON.stringify({ lastScan: { date: today, commit: head }, libraries }, null, 2)}\n`);
}

// --- Report ---
const changedFiles = since?.commit && head
  ? git(['diff', '--name-only', `${since.commit}..${head}`, '--', ...config.roots])?.split('\n').filter(Boolean) ?? null
  : null;
const libStatus = (key) => libraryRows.find((r) => `${r.Ecosystem}:${r.Library}` === key)?.Status;
const candidates = [
  ...patternRows.filter((r) => r.Status === 'Candidate').map((r) => ({ kind: 'pattern', name: r.Pattern })),
  ...libraryRows.filter((r) => r.Status === 'Candidate').map((r) => ({ kind: 'library', name: `${r.Ecosystem}:${r.Library}` })),
];
// A detector with `library: "ecosystem:name"` counts that library's usage; without one the count is
// unknown, which is not the same as zero.
function libraryUsage(key) {
  const names = new Set(config.patterns.filter((p) => p.library === key).map((p) => p.name));
  const linked = patternResults.filter((r) => names.has(r.name));
  if (linked.length === 0) return { files: null, detector: 'none' };
  const matchedFiles = [...new Set(linked.flatMap((r) => r.matchedFiles))].sort();
  const previous = linked.map((r) => r.previousFiles);
  return {
    files: matchedFiles.length,
    previousFiles: previous.includes(null) ? null : previous.reduce((a, b) => a + b, 0),
    newest: linked.map((r) => r.newest).filter(Boolean).sort().at(-1) ?? null,
    matchedFiles: matchedFiles.slice(0, 200),
    detector: linked.map((r) => r.name).join(', '),
  };
}

const deprecatedInUse = [
  ...patternResults.filter((r) => r.status === 'Deprecated').map((r) => ({ kind: 'pattern', name: r.name, files: r.files, previousFiles: r.previousFiles, newest: r.newest, matchedFiles: r.matchedFiles })),
  ...[...libs].filter(([key]) => libStatus(key) === 'Deprecated').map(([key, lib]) => ({ kind: 'library', name: key, manifest: lib.manifest, ...libraryUsage(key) })),
];

const report = {
  warnings,
  dirty,
  baseline,
  dryRun,
  since,
  head,
  changedFiles,
  libraries: { total: libs.size, added, removed, majorBumped },
  patterns: patternResults.map(({ matchedFiles, ...r }) => ({ ...r, matchedFiles: matchedFiles.slice(0, 200) })),
  candidates,
  deprecatedInUse,
  autoRemoved,
};

// What a human has to look at, compared with the committed registry and state.
function driftFindings() {
  const scan = 'run @drift /scan';
  const found = warnings.map((w) => w);
  for (const [key] of libs) if (!prevLibRows.has(key)) found.push(`Library ${key} is not in the registry: ${scan}`);
  for (const l of majorBumped) found.push(`Library ${l.key} moved to a new major version (${l.from} -> ${l.to}): ${scan}`);
  for (const [key, row] of prevLibRows) if (row.Status === 'Active' && !libs.has(key)) found.push(`Library ${key} is gone but still Active: ${scan}`);
  for (const p of patternResults) {
    if (p.status === 'Deprecated' && p.previousFiles !== null && p.files > p.previousFiles) {
      found.push(`Deprecated pattern "${p.name}" is used in more files (${p.previousFiles} -> ${p.files}): replace the new uses, or ${scan}`);
    }
  }
  for (const d of deprecatedInUse.filter((u) => u.kind === 'library')) {
    if (d.previousFiles != null && d.files > d.previousFiles) {
      found.push(`Deprecated library ${d.name} is used in more files (${d.previousFiles} -> ${d.files}): replace the new uses, or ${scan}`);
    }
  }
  const cutoff = utcDate(new Date(Date.now() - config.candidateMaxAgeDays * 86_400_000));
  for (const [key, row] of prevLibRows) {
    if (row.Status === 'Candidate' && libs.has(key) && row['First seen'] < cutoff) {
      found.push(`Library ${key} has been a Candidate since ${row['First seen']}: decide it with @drift /scan`);
    }
  }
  return found;
}

if (check) {
  if (baseline) {
    console.log('No committed scan yet, so there is nothing to compare with: run @drift /scan.');
  } else {
    const found = driftFindings();
    console.log(found.length === 0 ? `No drift since ${since?.date ?? 'the last scan'}.` : `Drift since ${since?.date ?? 'the last scan'}: ${found.length} item(s).`);
    for (const item of found) {
      const line = item.replace(/[\r\n]+/g, ' '); // a manifest must not be able to start a CI command line
      if (annotate === 'github') console.log(`::warning title=ADLC drift::${line.replace(/%/g, '%25')}`);
      else if (annotate === 'ado') console.log(`##vso[task.logissue type=warning]ADLC drift: ${line}`);
      else console.log(`- ${line}`);
    }
    if (found.length > 0 && !annotate) process.exitCode = 1;
  }
} else if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Scanned ${files.length} files under ${config.roots.join(', ')}${dryRun ? ' (dry run)' : ''}.`);
  console.log(baseline ? `Baseline: recorded ${libs.size} libraries as Active.` : `Since ${since?.date ?? 'last scan'}: ${changedFiles?.length ?? '?'} files changed.`);
  if (dirty.length > 0) console.log(`Includes ${dirty.length} uncommitted file(s) under the roots.`);
  for (const l of added) console.log(`  + library ${l.key} ${l.version} (${l.manifest})`);
  for (const l of removed) console.log(`  - library ${l.key}`);
  for (const l of majorBumped) console.log(`  ^ library ${l.key} ${l.from} -> ${l.to}`);
  for (const p of patternResults) console.log(`  ${p.name.padEnd(40)} ${String(p.files).padStart(4)} files  ${p.status}`);
  for (const d of deprecatedInUse) console.log(`  ! deprecated ${d.kind} still in use: ${d.name}${d.kind === 'library' ? ` (${d.files === null ? 'usage not counted' : `${d.files} files`})` : ''}`);
  for (const r of autoRemoved) console.log(`  ✓ deprecated ${r} no longer in use; marked Removed`);
}
