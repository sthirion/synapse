#!/usr/bin/env node
// Delegation log. An agent cannot reliably tell the time, so this script is the clock: @story calls
// `start` and `end` around each delegation. Logs and state live in the gitignored
// .github/scratch/progress/.
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, UsageError, requirePositiveIntId } from '../adlc-lib/args.mjs';
import { EXIT } from '../adlc-lib/output.mjs';
import { access } from 'node:fs/promises';
import { appendRecord, metricsFile } from '../adlc-lib/metrics.mjs';
import { delegationTokens } from '../adlc-lib/usage.mjs';

const AGENT_RE = /^[a-z][a-z0-9-]{0,39}$/;
const STATUSES = new Set(['done', 'empty']);
const COMMANDS = ['start', 'end', 'show'];

const isCount = (value) => Number.isFinite(value) && value >= 0;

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
    if (isCount(state.startedAt)) return state;
  } catch { /* reported below */ }
  console.error(`${path.basename(file)} was unreadable; the duration is not recorded.`);
  return null;
}

const minutesSince = (from, now) => Math.floor((now - from) / 60_000);

export async function run(argv, { cwd = process.cwd(), now = Date.now, env = process.env, sleep } = {}) {
  try {
    return await dispatch(argv, { cwd, now, env, sleep });
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(err.message);
    return EXIT.USAGE;
  }
}

async function dispatch([command, ...rest], { cwd, now, env, sleep }) {
  if (!command || command === 'help' || command === '--help') {
    printHelp();
    return EXIT.OK;
  }
  if (!COMMANDS.includes(command)) throw new UsageError(`Unknown command "${command}". Available: ${COMMANDS.join(', ')}.`);
  const { values, positionals } = parseArgs(rest, {
    story: { type: 'string' },
    agent: { type: 'string' },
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
  if (command === 'end' && !STATUSES.has(values.status)) throw new UsageError('--status must be done or empty');

  await mkdir(dir, { recursive: true });
  // One state file per agent, so agents running in parallel never overwrite each other.
  const stateFile = path.join(dir, `${agent}.json`);
  const at = now();
  const log = (line) => appendFile(logFile, `${new Date(at).toISOString().slice(11, 19)} @${agent} ${line}\n`, 'utf8');

  if (command === 'start') {
    await writeFile(stateFile, JSON.stringify({ startedAt: at }));
    await log('start');
    console.log(`Started @${agent}.`);
    return EXIT.OK;
  }

  const state = await readState(stateFile);
  const summary = state ? `after ${minutesSince(state.startedAt, at)}m` : 'with no start logged';
  await log(`end ${values.status} ${summary}`);
  await rm(stateFile, { force: true });
  if (state) {
    const delegation = { minutes: minutesSince(state.startedAt, at), status: values.status, at };
    await logDelegation(cwd, story, agent, delegation, { env, since: state.startedAt, sleep });
  }
  console.log(`Ended @${agent}: ${values.status} ${summary}.`);
  return EXIT.OK;
}

/** Adds the delegation to the story's gate metrics, only when a run is being measured (so
 * `/story refine` writes nothing to Git). pr-create is left out: it ends after the last commit,
 * and its record would leave the branch dirty. */
async function logDelegation(cwd, story, agent, { minutes, status, at }, usage) {
  if (agent === 'pr-create') return;
  try {
    await access(metricsFile(cwd, story));
    const ts = new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const { tokens, warning } = await delegationTokens({ agent, ...usage });
    if (warning) console.error(warning);
    await appendRecord(cwd, story, { type: 'delegation', ts, story: String(story), agent, minutes, status, ...(tokens && { tokens }) });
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
  console.log(`progress.mjs — log of the delegated agents and how long each ran

Usage:
  node progress.mjs start --story <id> --agent <name>
  node progress.mjs end --story <id> --agent <name> --status done|empty
  node progress.mjs show --story <id> [--tail <n>]

Exit codes: 0 logged, 2 usage error.`);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) process.exitCode = await run(process.argv.slice(2));
