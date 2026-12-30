#!/usr/bin/env node
// Records what @story sees about its review gates (verdicts, escalations, human decisions, events)
// and its own token usage, and reports the rates. Metadata only: enums, numbers, agent and model
// names and file hashes, never findings text, code or user names. Metrics never stop a story: a bad
// argument exits 2 (a bug in the agent text), a failed write warns and exits 0.
import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, UsageError, requirePositiveIntId } from '../adlc-lib/args.mjs';
import { EXIT } from '../adlc-lib/output.mjs';
import { appendRecord, metricsFile, readRecords } from '../adlc-lib/metrics.mjs';
import { sessionTokens } from '../adlc-lib/usage.mjs';
import { runFixedCommand } from '../adlc-lib/exec.mjs';
import { PHASES, summarize, renderReport } from './report.mjs';

const AGENT_RE = /^[a-z][a-z0-9-]{0,39}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ENUMS = {
  mode: ['full', 'dev', 'qe', 'auto'],
  harness: ['copilot', 'claude'],
  phase: PHASES,
  verdict: ['APPROVE', 'REFINE', 'REJECT'],
  confidence: ['HIGH', 'MEDIUM', 'LOW'],
  escalation: ['reject', 'low-confidence', 'rating-2-retried', 'retries-exhausted', 'empty-return'],
  escalationDecision: ['rerun', 'skip', 'abort', 'refine', 'stopped'],
  checkpoint1: ['approved', 'changed', 'refine', 'abort', 'not-needed'],
  checkpoint2: ['asked'],
  kind: ['empty-return', 'ac-reworded', 'flaky', 'script-error', 'auto-stop'],
  suite: ['unit', 'integration', 'frontend', 'e2e'],
  script: ['test', 'tracker', 'scm'],
  stop: ['checkpoint', 'escalation', 'ac-mismatch', 'ci-failed', 'ci-timeout', 'merge-refused'],
};
const FILE_TREES = ['.github/agents', '.github/skills', '.github/instructions', '.claude/agents', '.claude/skills', '.claude/rules'];
const COMMANDS = ['start', 'resume', 'record', 'escalate', 'checkpoint', 'event', 'orchestrator', 'report', 'verify'];

function oneOf(value, name, allowed = ENUMS[name]) {
  if (!allowed.includes(value)) throw new UsageError(`--${name} must be one of: ${allowed.join(', ')}`);
  return value;
}

function agentName(value, flag) {
  if (!AGENT_RE.test(value ?? '')) throw new UsageError(`--${flag} must be an agent name such as code-review`);
  return value;
}

function count(value, flag) {
  if (!/^\d{1,4}$/.test(value ?? '')) throw new UsageError(`--${flag} must be a number`);
  return Number(value);
}

async function listFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const found = await Promise.all(entries.map((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)])));
  return found.flat().filter((f) => f.endsWith('.md'));
}

/** The model of each agent in the harness in use, and a short hash of every agent, skill and
 * instruction file, so a later report can compare before and after a file changed. */
async function describeFramework(cwd, harness) {
  const models = {};
  const files = {};
  for (const tree of FILE_TREES) {
    for (const file of (await listFiles(path.join(cwd, tree))).sort()) {
      const text = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');
      const relative = path.relative(cwd, file).split(path.sep).join('/');
      files[relative] = createHash('sha256').update(text).digest('hex').slice(0, 8);
      if (tree !== (harness === 'claude' ? '.claude/agents' : '.github/agents')) continue;
      const front = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
      const model = front.match(/^model:[ \t]*(?:\n[ \t]*-[ \t]*)?(.+)$/m)?.[1]?.trim();
      if (model) models[path.basename(file).replace(/(\.agent)?\.md$/, '')] = model.replace(/^["']|["']$/g, '');
    }
  }
  let version = null;
  try {
    version = JSON.parse(await readFile(path.join(cwd, '.github', 'adlc.json'), 'utf8')).version ?? null;
  } catch { /* an install without a stamp */ }
  return { version, models, files };
}

/** Compares the plan's Review Gate Status rows that carry a rating with the logged verdicts. */
export async function findUnlogged(cwd, story) {
  let plan;
  try {
    plan = await readFile(path.join(cwd, '.github', 'memorybank', 'stories', String(story), 'plan.md'), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [`no plan.md for story ${story}`];
    throw err;
  }
  const section = plan.split(/^## Review Gate Status[^\n]*$/m)[1]?.split(/^## /m)[0] ?? '';
  const rows = section.split('\n').filter((l) => l.trim().startsWith('|'))
    .map((l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim()));
  const header = (rows[0] ?? []).map((c) => c.toLowerCase());
  const at = (row, name) => row[header.indexOf(name)] ?? '';
  const verdicts = (await readRecords(cwd, story)).filter((r) => r.type === 'verdict');

  return rows.slice(2).filter((row) => /^[1-5]$/.test(at(row, 'rating'))).flatMap((row) => {
    const reviewer = at(row, 'reviewer').replace(/^@/, '').replace(/\s*\(.*$/, '');
    const confidence = at(row, 'confidence').toUpperCase();
    const logged = verdicts.some((v) => v.phase === at(row, 'phase') && v.reviewer === reviewer
      && String(v.attempt) === at(row, 'attempt') && String(v.rating) === at(row, 'rating')
      && v.verdict === at(row, 'verdict').toUpperCase() && (!ENUMS.confidence.includes(confidence) || v.confidence === confidence));
    return logged ? [] : [`${at(row, 'phase')} attempt ${at(row, 'attempt')} by ${reviewer} (rating ${at(row, 'rating')})`];
  });
}

// Where the orchestrator's next token record starts, in milliseconds (record times have whole
// seconds, too coarse to count every request exactly once). Gitignored scratch.
const windowFile = (cwd, story) => path.join(cwd, '.github', 'scratch', 'progress', String(story), 'window.json');

async function openWindow(cwd, story, from) {
  await mkdir(path.dirname(windowFile(cwd, story)), { recursive: true });
  await writeFile(windowFile(cwd, story), JSON.stringify({ from }));
}

async function windowStart(cwd, story) {
  try {
    const { from } = JSON.parse(await readFile(windowFile(cwd, story), 'utf8'));
    return Number.isFinite(from) ? from : null;
  } catch {
    return null;
  }
}

/** Logs the main session's tokens since the window opened. Nothing for an unmeasured run or
 * without usage data. */
async function logOrchestrator(cwd, story, at, env) {
  const from = await windowStart(cwd, story);
  const measured = await access(metricsFile(cwd, story)).then(() => true, () => false);
  const { tokens, warning } = measured && from !== null ? await sessionTokens({ env, from, until: at.getTime() }) : {};
  if (warning) console.error(warning);
  if (!tokens) {
    console.log('No token usage to log.');
    return;
  }
  const run = (await readRecords(cwd, story)).findLast((r) => r.type === 'run')?.run;
  const ts = at.toISOString().replace(/\.\d{3}Z$/, 'Z');
  await appendRecord(cwd, story, { type: 'orchestrator', run, ts, story: String(story), tokens });
  await openWindow(cwd, story, at.getTime() + 1);
  console.log('Logged orchestrator.');
}

async function write(cwd, story, values, command, at, { exec, env }) {
  if (command === 'orchestrator') return logOrchestrator(cwd, story, at, env);
  if (command === 'resume') {
    await openWindow(cwd, story, at.getTime());
    console.log('Resumed metrics run.');
    return;
  }

  const ts = at.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const records = await readRecords(cwd, story);
  const startRun = async (extra) => {
    const run = `${story}-${ts.replace(/[-:]/g, '')}`;
    await appendRecord(cwd, story, { type: 'run', run, ts, story: String(story), ...extra });
    return run;
  };

  if (command === 'start') {
    const mode = oneOf(values.mode, 'mode');
    const harness = oneOf(values.harness, 'harness');
    const branch = (await exec('git', ['branch', '--show-current']))?.stdout?.trim() || null;
    const run = await startRun({ mode, harness, branch, ...await describeFramework(cwd, harness) });
    await openWindow(cwd, story, at.getTime());
    console.log(`Started metrics run ${run}.`);
    return;
  }

  let record;
  if (command === 'record') {
    const producer = String(values.producer ?? '').split(',').map((p) => agentName(p, 'producer'));
    record = {
      type: 'verdict',
      phase: oneOf(values.phase, 'phase'),
      attempt: Number(oneOf(values.attempt, 'attempt', ['1', '2', '3'])),
      producer,
      reviewer: agentName(values.reviewer, 'reviewer'),
      rating: Number(oneOf(values.rating, 'rating', ['1', '2', '3', '4', '5'])),
      verdict: oneOf(values.verdict, 'verdict'),
      confidence: oneOf(values.confidence, 'confidence'),
    };
    if (values.tests !== undefined || values.trivial !== undefined) {
      record.tests = count(values.tests, 'tests');
      record.trivial = count(values.trivial, 'trivial');
      if (record.trivial > record.tests) throw new UsageError('--trivial cannot exceed --tests');
    }
  } else if (command === 'escalate') {
    record = {
      type: 'escalation',
      phase: oneOf(values.phase, 'phase'),
      reason: oneOf(values.reason, 'reason', ENUMS.escalation),
      decision: oneOf(values.decision, 'decision', ENUMS.escalationDecision),
    };
  } else if (command === 'checkpoint') {
    const number = Number(oneOf(values.number, 'number', ['1', '2']));
    record = { type: 'checkpoint', number, decision: oneOf(values.decision, 'decision', ENUMS[`checkpoint${number}`]) };
  } else {
    const kind = oneOf(values.kind, 'kind');
    record = { type: 'event', kind };
    if (kind === 'empty-return') Object.assign(record, { agent: agentName(values.agent, 'agent'), again: Boolean(values.again) });
    if (kind === 'flaky') record.suite = oneOf(values.suite, 'suite');
    if (kind === 'script-error') {
      Object.assign(record, { script: oneOf(values.script, 'script'), exit: Number(oneOf(values.exit, 'exit', ['1', '2', '3', '4', '5', '6', '7', '8', '9'])) });
    }
    if (kind === 'auto-stop') record.reason = oneOf(values.reason, 'reason', ENUMS.stop);
  }

  // A record with no run (a missed `start`) still counts.
  const run = records.findLast((r) => r.type === 'run')?.run ?? await startRun({ implicit: true });
  await appendRecord(cwd, story, { ...record, run, ts, story: String(story) });
  console.log(`Logged ${record.type}.`);
}

const OPTIONS = Object.fromEntries([
  'story', 'mode', 'harness', 'phase', 'attempt', 'producer', 'reviewer', 'rating', 'verdict', 'confidence', 'tests', 'trivial',
  'reason', 'decision', 'number', 'kind', 'agent', 'suite', 'script', 'exit', 'since',
].map((name) => [name, { type: 'string' }]));

export async function run(argv, { cwd = process.cwd(), now = () => new Date(), exec = runFixedCommand, env = process.env } = {}) {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help') {
    printHelp();
    return EXIT.OK;
  }
  try {
    if (!COMMANDS.includes(command)) throw new UsageError(`Unknown command "${command}". Available: ${COMMANDS.join(', ')}.`);
    const { values, positionals } = parseArgs(rest, { ...OPTIONS, again: { type: 'boolean' }, json: { type: 'boolean' } });
    if (positionals.length > 0) throw new UsageError(`Unexpected argument: ${positionals[0]}`);

    if (command === 'report') {
      if (values.since !== undefined && !DATE_RE.test(values.since)) throw new UsageError('--since must be yyyy-mm-dd');
      const summary = summarize(await readRecords(cwd), { since: values.since });
      console.log(values.json ? JSON.stringify(summary) : renderReport(summary));
      return EXIT.OK;
    }
    const story = requirePositiveIntId(values.story, '--story');
    if (command === 'verify') {
      const missing = await findUnlogged(cwd, story);
      if (missing.length === 0) console.log('Every rated gate row in the plan is logged.');
      else console.log(`Not logged:\n${missing.map((m) => `- ${m}`).join('\n')}`);
      return missing.length === 0 ? EXIT.OK : EXIT.ERROR;
    }
    try {
      await write(cwd, story, values, command, now(), { exec, env });
    } catch (err) {
      if (err instanceof UsageError) throw err;
      console.error(`Warning: could not log the metric (${err.message}). Continue the story.`);
    }
    return EXIT.OK;
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(err.message);
    return EXIT.USAGE;
  }
}

function printHelp() {
  console.log(`gate-log.mjs — review gate metrics

Usage:
  node gate-log.mjs start --story <id> --mode full|dev|qe|auto --harness copilot|claude
  node gate-log.mjs record --story <id> --phase <p> --attempt <1-3> --producer <agent[,agent]> --reviewer <agent> --rating <1-5> --verdict <v> --confidence <c> [--tests <n> --trivial <n>]
  node gate-log.mjs escalate --story <id> --phase <p> --reason <r> --decision <d>
  node gate-log.mjs checkpoint --story <id> --number 1|2 --decision <d>
  node gate-log.mjs event --story <id> --kind <k> [--agent <a> --again | --suite <s> | --script <s> --exit <n> | --reason <r>]
  node gate-log.mjs resume --story <id>
  node gate-log.mjs orchestrator --story <id>
  node gate-log.mjs verify --story <id>
  node gate-log.mjs report [--since <yyyy-mm-dd>] [--json]`);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) process.exitCode = await run(process.argv.slice(2));
