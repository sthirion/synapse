// Human-readable test inventory, read statically from the test files (no runner, no build):
// the test titles with their describe/class path, per suite and file. Used by
// `test.mjs list` for the PR's "Tests added" section and for export (md, csv, json). The test
// code stays the source of truth; this is a view of it, never a stored copy.

const JS_EXT = /\.(?:[cm]?[jt]sx?)$/;
const JS_CALL_RE =
  /^(\s*)(describe|context|suite|it|test|Scenario)((?:\.(?:describe|only|skip|todo|fixme|serial|parallel|concurrent|fails))*)(?:\.each\s*(?:\([^)]*\)|`[^`]*`))?\s*\(\s*(['"`])((?:\\.|(?!\4).)*)\4/;
const CS_ATTR_RE = /^\s*\[(?:Fact|Theory|Test|TestCase|TestMethod|DataTestMethod)\b/;
const CS_METHOD_RE = /^\s*(?:public|internal|private|protected)?\s*(?:static\s+)?(?:async\s+)?(?:Task|ValueTask|void)\s+(\w+)\s*\(/;
const CS_CLASS_RE = /^\s*(?:public\s+|internal\s+)?(?:sealed\s+|abstract\s+|static\s+|partial\s+)*class\s+(\w+)/;
const JAVA_TEST_RE = /^\s*@(?:Test|ParameterizedTest|RepeatedTest)\b/;
const JAVA_DISPLAY_RE = /^\s*@DisplayName\(\s*"((?:\\.|[^"])*)"\s*\)/;
const JAVA_METHOD_RE = /^\s*(?:public\s+|protected\s+|private\s+)?(?:static\s+)?void\s+(\w+)\s*\(/;
const JAVA_CLASS_RE = /^\s*(?:public\s+|final\s+|abstract\s+)*class\s+(\w+)/;
const TAG_RE = /(?:^|\s)(@[\w-]+)/g;

const unescape = (s) => s.replace(/\\(.)/g, '$1');

/** Tests in one file's source: [{ path: string[], title, tags: string[] }]. */
export function parseTests(file, source) {
  const lines = String(source).split(/\r?\n/);
  if (JS_EXT.test(file)) return parseJs(lines);
  if (file.endsWith('.cs')) return parseAnnotated(lines, { attr: CS_ATTR_RE, method: CS_METHOD_RE, klass: CS_CLASS_RE });
  if (file.endsWith('.java') || file.endsWith('.kt')) return parseAnnotated(lines, { attr: JAVA_TEST_RE, method: JAVA_METHOD_RE, klass: JAVA_CLASS_RE, display: JAVA_DISPLAY_RE });
  return [];
}

// Nesting follows indentation (formatted code): a describe owns the lines indented below it.
function parseJs(lines) {
  const stack = [];
  const tests = [];
  for (const line of lines) {
    const m = line.match(JS_CALL_RE);
    if (!m) continue;
    const [, indent, fn, modifiers, , rawTitle] = m;
    while (stack.length && stack.at(-1).indent >= indent.length) stack.pop();
    const title = unescape(rawTitle);
    const isGroup = ['describe', 'context', 'suite'].includes(fn) || modifiers.includes('.describe');
    if (isGroup) stack.push({ indent: indent.length, title });
    else tests.push({ path: stack.map((s) => s.title), title, tags: tagsOf([...stack.map((s) => s.title), title]) });
  }
  return tests;
}

function parseAnnotated(lines, { attr, method, klass, display }) {
  const tests = [];
  let className = null;
  let pending = false;
  let displayName = null;
  for (const line of lines) {
    const c = line.match(klass);
    if (c) className = c[1];
    if (attr.test(line)) pending = true;
    const d = display && line.match(display);
    if (d) displayName = unescape(d[1]);
    const m = pending && line.match(method);
    if (m) {
      tests.push({ path: className ? [className] : [], title: displayName ?? m[1], tags: [] });
      pending = false;
      displayName = null;
    }
  }
  return tests;
}

function tagsOf(titles) {
  const tags = new Set();
  for (const t of titles) for (const m of t.matchAll(TAG_RE)) tags.add(m[1]);
  return [...tags];
}

/** rows: [{ suite, file, path, title, tags }] → text in the requested format. */
export function renderInventory(rows, format = 'md') {
  if (format === 'json') return JSON.stringify(rows, null, 2);
  if (format === 'csv') {
    const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    return [['suite', 'file', 'describe', 'test', 'tags'], ...rows.map((r) => [r.suite, r.file, r.path.join(' > '), r.title, r.tags.join(' ')])]
      .map((cols) => cols.map((c) => cell(String(c))).join(','))
      .join('\n');
  }
  const md = (v) => String(v).replace(/\|/g, '\\|');
  const out = ['| Suite | File | Test |', '| --- | --- | --- |'];
  for (const r of rows) out.push(`| ${md(r.suite)} | \`${md(r.file)}\` | ${md([...r.path, r.title].join(' › '))} |`);
  return out.join('\n');
}
