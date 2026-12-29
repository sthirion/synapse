#!/usr/bin/env node
// Progress log and time/step budget for one delegated subagent. An agent cannot reliably tell the
// time or count its own tool calls, so this script is the clock: @story calls `start` and `end`
// around each delegation, the subagent calls `step` after each step, and `step` says when the
// budget is spent (exit 4). Logs and state live in the gitignored .github/scratch/progress/.
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, UsageError, requirePositiveIntId } from '../adlc-lib/args.mjs';
import { EXIT } from '../adlc-lib/output.mjs';
import { access } from 'node:fs/promises';
import { appendRecord, metricsFile } from '../adlc-lib/metrics.mjs';

export const BUDGET_REACHED = 4;
const BUDGETS_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'budgets.json');
const FALLBACK = { minutes: 20, steps: 50 };
const AGENT_RE = /^[a-z][a-z0-9-]{0,39}$/;
// Nothing a shell could act on inside double quotes; the auto-approve rule uses the same set.
const NOTE_RE = /^[\w ,.:()/#'+-]{1,120}$/;
const STATUSES = new Set(['done', 'partial', 'empty']);
const COMMANDS = ['start', 'step', 'end', 'show'];

const isCount = (value) => Number.isFinite(value) && value >= 0;

/** The agent's budget: its own entry over `default` over the built-in values. `steps: 0` marks an
 * agent that logs no steps (no terminal), so only its duration is recorded. */
async function loadBudget(budgetsPath, agent) {
  let config = {};
  try {
    config = JSON.parse((await readFile(budgetsPath, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`Could not read ${path.basename(budgetsPath)} (${err.message}); using the default budget.`);
  }
  const merged = { ...FALLBACK, ...config.default, ...config.agents?.[agent] };
  return {
    minutes: isCount(merged.minutes) && merged.minutes > 0 ? merged.minutes : FALLBACK.minutes,
    steps: isCount(merged.steps) ? merged.steps : FALLBACK.steps,
  };
}

async function readState(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const state = JSON.parse(text);
    if (isCount(state.startedAt) && isCount(state.steps)) return state;
  } catch { /* reported below */ }
  console.error(`${path.basename(file)} was unreadable; restarting the clock.`);
  return null;
}

const minutesSince = (from, now) => Math.floor((now - from) / 60_000);

export async function run(argv, { cwd = process.cwd(), now = Date.now, budgetsPath = BUDGETS_PATH } = {}) {
  try {
    return await dispatch(argv, { cwd, now, budgetsPath });
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(err.message);
    return EXIT.USAGE;
  }
}

async function dispatch([command, ...rest], { cwd, now, budgetsPath }) {
  if (!command || command === 'help' || command === '--help') {
    printHelp();
    return EXIT.OK;
  }
  if (!COMMANDS.includes(command)) throw new UsageError(`Unknown command "${command}". Available: ${COMMANDS.join(', ')}.`);
  const { values, positionals } = parseArgs(rest, {
    story: { type: 'string' },
    agent: { type: 'string' },
    note: { type: 'string' },
    status: { type: 'string' },
    tail: { type: 'string' },
  });
  if (positionals.length > 0) throw new UsageError(`Unexpected argument: ${positionals[0]}`);
  const story = requirePositiveIntId(values.story, '--story');
  const dir = path.join(cwd, '.github', 'scratch', 'progress', String(story));
  const logFile = path.join(dir, 'progress.log');

  if (command === 'show') return show(logFile, values.tail);

  const { agent } = values;
  if (!AGENT_RE.test(agent ?? '')) throw new UsageError('--agent must be an agent name such as code-backend');
  if (command === 'step' && !NOTE_RE.test(values.note ?? '')) {
    throw new UsageError("--note must be 1-120 characters: letters, digits, spaces and , . : ( ) / # ' + - _");
  }
  if (command === 'end' && !STATUSES.has(values.status)) throw new UsageError('--status must be done, partial or empty');

  await mkdir(dir, { recursive: true });
  // One state file per agent, so agents running in parallel never overwrite each other.
  const stateFile = path.join(dir, `${agent}.json`);
  const at = now();
  const log = (line) => appendFile(logFile, `${new Date(at).toISOString().slice(11, 19)} @${agent} ${line}\n`, 'utf8');
  const budget = await loadBudget(budgetsPath, agent);

  if (command === 'start') {
    await writeFile(stateFile, JSON.stringify({ startedAt: at, steps: 0 }));
    await log(`start (budget ${budget.minutes}m, ${budget.steps} steps)`);
    console.log(`Started @${agent}: ${budget.minutes}m, ${budget.steps} steps.`);
    return EXIT.OK;
  }

  let state = await readState(stateFile);
  if (command === 'step') {
    if (!state) {
      state = { startedAt: at, steps: 0 };
      await log('start (implicit: no start was logged)');
    }
    state.steps += 1;
    await writeFile(stateFile, JSON.stringify(state));
    await log(`#${state.steps} ${values.note}`);
    const elapsed = minutesSince(state.startedAt, at);
    const spent = `elapsed ${elapsed}m of ${budget.minutes}m, step ${state.steps} of ${budget.steps}`;
    if (elapsed >= budget.minutes || (budget.steps > 0 && state.steps >= budget.steps)) {
      await log(`budget reached (${spent})`);
      console.log(`BUDGET REACHED (${spent}): stop now and return your report with Status: PARTIAL.`);
      return BUDGET_REACHED;
    }
    console.log(spent);
    return EXIT.OK;
  }

  const summary = state
    ? `after ${minutesSince(state.startedAt, at)}m, ${state.steps} steps`
    : 'with no start logged';
  await log(`end ${values.status} ${summary}`);
  await rm(stateFile, { force: true });
  if (state) await logDelegation(cwd, story, agent, { minutes: minutesSince(state.startedAt, at), steps: state.steps, status: values.status, at });
  console.log(`Ended @${agent}: ${values.status} ${summary}.`);
  if (state?.steps === 0 && budget.steps > 0) console.log(`Warning: @${agent} logged no step, so its budget was not applied.`);
  return EXIT.OK;
}

/** Adds the delegation to the story's gate metrics, only when a run is being measured (so
 * `/story refine` writes nothing to Git). pr-create is left out: it ends after the last commit,
 * and its record would leave the branch dirty. */
async function logDelegation(cwd, story, agent, { minutes, steps, status, at }) {
  if (agent === 'pr-create') return;
  try {
    await access(metricsFile(cwd, story));
    const ts = new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
    await appendRecord(cwd, story, { type: 'delegation', ts, story: String(story), agent, minutes, steps, status });
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`Warning: could not log the delegation metric (${err.message}).`);
  }
}

async function show(logFile, tail) {
  if (tail !== undefined && !/^[1-9]\d{0,3}$/.test(tail)) throw new UsageError('--tail must be a positive number');
  let text;
  try {
    text = await readFile(logFile, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    console.log('No progress logged for this story.');
    return EXIT.OK;
  }
  const lines = text.trimEnd().split('\n');
  console.log(lines.slice(tail ? -Number(tail) : 0).join('\n'));
  return EXIT.OK;
}

function printHelp() {
  console.log(`progress.mjs — progress log and budget for a delegated agent

Usage:
  node progress.mjs start --story <id> --agent <name>
  node progress.mjs step --story <id> --agent <name> --note "<what was just done>"
  node progress.mjs end --story <id> --agent <name> --status done|partial|empty
  node progress.mjs show --story <id> [--tail <n>]

Exit codes: 0 logged, 2 usage error, 4 budget reached (the step is still logged).`);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) process.exitCode = await run(process.argv.slice(2));
