// node-test runner adapter for scripts/test/test.mjs: Node's built-in test runner. Shipped with every
// Node stack (modules/shared/node). Only Node built-ins are imported: it sits next to the dispatcher only
// after create-adlc assembles the target, so everything else comes in through `ctx`.
//
// The same file is also the reporter Node loads (the default export), so the results come from the
// runner's events and not from parsing its console output. Node has no "related tests" of its own:
// impacted test files are found by following relative imports between the files in the repository.
import path from 'node:path';

export const id = 'node-test';

/** `--scope all` needs a file list: without one Node runs its own discovery, past testFileGlobs. */
export const selectsAll = true;

export const filterHint = 'The filter is a test-name regex (--test-name-pattern), e.g. --filter "renders the title".';

export const emptyHint = 'the selected files define no test';

// The reason Node 20 gives for a test the name pattern left out; later versions do not report it at all.
const FILTERED_OUT = 'test name does not match pattern';
const FILTER_RE = /^[\w.~=|!(), -]+$/;
const PATH_VALUE_RE = /^[\w./-]+$/;
const CODE_RE = /\.[cm]?[jt]sx?$/;
const EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.json'];
const SPECIFIER_RE = /(?:\bfrom|\bimport\s*\(|\bimport|\brequire\s*\()\s*(['"`])(\.{1,2}(?:\/[^'"`$\r\n]*)?)\1/g;
// Node 21 and later read the file arguments as glob patterns.
const FIRST_GLOB_MAJOR = 21;
const STDERR_LINES = 100;
// The most characters Windows accepts on one command line.
const WINDOWS_COMMAND_LINE = 32767;

const slash = (p) => String(p).replace(/\\/g, '/');

/** The repository file a relative specifier points to, or null. `.js` also finds its TypeScript source. */
function resolveImport(from, specifier, files) {
  const joined = path.posix.join(path.posix.dirname(from), specifier.split(/[?#]/)[0]).replace(/\/+$/, '');
  const base = joined === '.' ? '' : joined;
  const candidates = [
    base,
    ...EXTENSIONS.map((ext) => `${base}${ext}`),
    ...EXTENSIONS.map((ext) => path.posix.join(base, `index${ext}`)),
  ];
  const script = /\.([cm]?)js(x?)$/.exec(base);
  if (script) {
    const stem = base.slice(0, script.index);
    candidates.push(`${stem}.${script[1]}ts${script[2]}`, `${stem}.tsx`);
  }
  return candidates.find((c) => files.has(c)) ?? null;
}

/** Map<imported file, Set<files that import it>> over every JavaScript and TypeScript file given. */
async function importersOf(files, readFile) {
  const known = new Set(files);
  const importers = new Map();
  for (const from of files.filter((f) => CODE_RE.test(f) && !f.split('/').includes('node_modules'))) {
    let source;
    try { source = await readFile(from); } catch { continue; } // deleted but still in the index
    for (const [, , specifier] of source.matchAll(SPECIFIER_RE)) {
      const target = resolveImport(from, specifier, known);
      if (!target) continue;
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(from);
    }
  }
  return importers;
}

/** Every file that imports `file`, directly or through other files. */
function dependants(file, importers) {
  const seen = new Set([file]);
  const queue = [file];
  while (queue.length > 0) {
    for (const next of importers.get(queue.pop()) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  seen.delete(file);
  return seen;
}

function selection(files, note = '') {
  const sorted = [...new Set(files)].sort();
  return { files: sorted, selectedCount: sorted.length, unit: 'test files', note };
}

export async function selectTests(ctx, suite, scope, changed) {
  const isTest = (f) => ctx.matches(suite.testFileGlobs, f);
  const changedFiles = [...changed.files.keys()];
  const changedTests = changedFiles.filter(isTest);
  if (scope === 'created') return selection(changedTests);
  const sources = changedFiles.filter((f) => ctx.matches(suite.sourceGlobs, f) && !isTest(f));
  if (scope !== 'all' && sources.length === 0) return selection(scope === 'related' ? changedTests : []);

  const listed = await ctx.listFiles();
  // An empty listing means git failed; selecting nothing from it would pass without running anything.
  if (listed.length === 0) throw new Error('git ls-files listed no files; the tests cannot be selected');
  const present = [];
  for (const file of new Set(listed)) {
    if (!isTest(file)) continue;
    try { await ctx.readFile(file); } catch { continue; } // deleted in this change
    present.push(file);
  }
  if (scope === 'all') {
    const all = selection(present);
    return { files: all.files, selectedCount: all.files.length > 0 ? 'all' : 0, mode: 'all', note: '' };
  }

  const importers = await importersOf(listed, ctx.readFile);
  const impacted = new Set();
  const untested = [];
  for (const source of sources) {
    const tests = [...dependants(source, importers)].filter(isTest);
    if (tests.length === 0) untested.push(source);
    for (const t of tests) impacted.add(t);
  }
  const fallback = suite.relatedFallback === 'all' && untested.length > 0;
  const found = fallback ? present : [...impacted].filter((f) => present.includes(f));
  const files = scope === 'related' ? [...found, ...changedTests] : found.filter((f) => !changedTests.includes(f));
  const more = untested.length > 1 ? ` and ${untested.length - 1} more` : '';
  const how = fallback
    ? `no test imports ${untested[0]}${more}; selected every test file of the suite (relatedFallback)`
    : 'impacted tests resolved by following relative imports';
  return selection(files, `${how}${scope === 'impacted' ? ', without the changed test files' : ''}`);
}

/** The argument that makes Node run exactly this repository file, started in the project folder. A name
 * that starts with "-" goes in as an absolute path so it cannot act as an option. */
export function testFileArg(file, project, repoRoot, nodeMajor) {
  let arg = path.posix.relative(project, file);
  if (arg.startsWith('-')) arg = `${slash(repoRoot)}/${file}`;
  else if (!arg.startsWith('../')) arg = `./${arg}`;
  if (nodeMajor < FIRST_GLOB_MAJOR) return arg;
  // Braces expand before a [x] class could protect them, so they match as "any one character".
  return arg.replace(/[[\]*?()]/g, '[$&]').replace(/[{}]/g, '?');
}

export function buildCommand(ctx, suite, selected, opts) {
  if (opts.filter && !FILTER_RE.test(opts.filter)) throw new Error('--filter contains characters that are not allowed');
  const value = suite.project ?? '.';
  if (typeof value !== 'string' || !PATH_VALUE_RE.test(value) || value.includes('..')) throw new Error('suite "project" contains characters that are not allowed');
  const project = value.replace(/\/+$/, '') || '.';
  const root = slash(ctx.cwd).replace(/\/+$/, '');
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const args = [
    '--test',
    '--test-reporter=spec', '--test-reporter-destination=stdout',
    `--test-reporter=${import.meta.url}`, `--test-reporter-destination=${slash(ctx.resultsDir)}/results.json`,
  ];
  if (opts.filter) args.push(`--test-name-pattern=${opts.filter}`);
  args.push(...selected.files.map((f) => testFileArg(f, project, root, nodeMajor)));
  // Three more per argument for its quotes and the space before it.
  const length = args.reduce((sum, arg) => sum + arg.length + 3, process.execPath.length + 2);
  if ((ctx.platform ?? process.platform) === 'win32' && length > WINDOWS_COMMAND_LINE) {
    throw new Error(`${selected.files.length} test files do not fit on one Windows command line (about ${length} of ${WINDOWS_COMMAND_LINE} characters); split the suite with narrower testFileGlobs`);
  }
  const names = selected.mode === 'all' ? [] : selected.files;
  return {
    command: process.execPath,
    args,
    cwd: project === '.' ? root : `${root}/${project}`,
    // Set when test.mjs itself runs under `node --test`; a nested run would report to that parent.
    env: { NODE_TEST_CONTEXT: undefined },
    filterShown: [...names, opts.filter ? `-t ${opts.filter}` : ''].filter(Boolean).join(' '),
  };
}

const withoutFrames = (text) => String(text ?? '').split(/\r?\n/).filter((l) => !/^\s+at .*(node_modules|node:|<anonymous>)/.test(l)).join('\n');

/** A file that failed to load only says "test failed"; the reason is what it wrote to stderr. */
function fileMessage(stderr, error) {
  const lines = withoutFrames(stderr.join('')).split('\n').filter((l) => l.trim());
  const start = lines.findIndex((l) => /^\s*(\w*Error\b|error:)/.test(l));
  return lines.slice(Math.max(start, 0)).join('\n') || `${error?.message ?? 'test failed'}${error?.exitCode ? ` (exit ${error.exitCode})` : ''}`;
}

function testMessage(error) {
  const cause = error?.cause;
  const text = typeof cause === 'string' ? cause : cause?.stack ?? cause?.message ?? error?.message;
  return withoutFrames(text);
}

/** Node's test events -> counts + failures. Suites and the per-file entry Node adds for a file are not
 * tests of their own, so they count only when they fail for a reason no test inside them reports.
 * A todo test counts as skipped, as with the other runners. */
export function collectResults(events) {
  const chains = new Map();
  const stderr = new Map();
  const result = { passed: 0, failed: 0, skipped: 0, failures: [] };
  const marked = (v) => v !== undefined && v !== false;
  for (const { type, data } of events) {
    if (!data?.file) continue;
    const key = path.resolve(data.entryFile ?? data.file);
    if (type === 'test:stderr') {
      const lines = stderr.get(key) ?? [];
      if (lines.length < STDERR_LINES) stderr.set(key, [...lines, data.message]);
      continue;
    }
    if (type === 'test:start') {
      chains.set(key, [...(chains.get(key) ?? []).slice(0, data.nesting), data.name]);
      continue;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (data.skip === FILTERED_OUT) continue;
    const isFile = data.nesting === 0 && path.resolve(data.name) === path.resolve(data.file);
    const isSuite = data.details?.type === 'suite';
    if (marked(data.skip) || marked(data.todo)) {
      if (!isFile) result.skipped += 1;
    } else if (type === 'test:pass') {
      if (!isFile && !isSuite) result.passed += 1;
    } else if (data.details?.error?.failureType !== 'subtestsFailed') {
      result.failed += 1;
      const error = data.details?.error;
      result.failures.push({
        file: path.resolve(data.file),
        names: isFile ? [] : [...(chains.get(key) ?? []).slice(0, data.nesting), data.name],
        message: isFile ? fileMessage(stderr.get(key) ?? [], error) : testMessage(error),
      });
    }
  }
  return result;
}

export default async function* reporter(source) {
  const events = [];
  for await (const event of source) events.push(event);
  yield JSON.stringify(collectResults(events));
}

export function parseReport(report, cwd) {
  const root = `${slash(cwd).replace(/\/+$/, '')}/`;
  const rel = (p) => (slash(p).startsWith(root) ? slash(p).slice(root.length) : slash(p));
  const failures = report.failures.map((f) => ({ name: [rel(f.file), ...f.names].join(' > '), message: f.message }));
  const { passed, failed, skipped } = report;
  return { passed, failed, skipped, total: passed + failed + skipped, failures };
}

export async function parseResults(ctx) {
  const found = await ctx.findFiles(ctx.resultsDir, 'results.json');
  if (!found.length) return null;
  try {
    return parseReport(JSON.parse(await ctx.readAbs(found[0])), ctx.cwd);
  } catch {
    return null;
  }
}
