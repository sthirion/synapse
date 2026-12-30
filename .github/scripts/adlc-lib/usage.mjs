// Token usage from Claude Code transcripts, for progress.mjs (one delegation) and gate-log.mjs (the
// orchestrator). The format is internal to Claude Code, so anything unexpected means "no data".
// Only numbers and model names leave this file, and warnings are fixed text: never a path, an ID,
// transcript text or an error message.
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const FIELDS = { input: 'input_tokens', output: 'output_tokens', cacheRead: 'cache_read_input_tokens', cacheWrite: 'cache_creation_input_tokens' };
export const TOKEN_KEYS = Object.keys(FIELDS);

const MODEL_RE = /^[A-Za-z0-9._:/[\]-]{1,80}$/;
const SESSION_RE = /^[\w-]+$/;
const WAIT_MS = 5000;
const POLL_MS = 250;

const warn = (what) => `Warning: could not read all token usage (${what}).`;
const UNREADABLE = warn('a transcript cannot be read; no tokens logged');
const UNKNOWN_FORMAT = warn('unknown transcript format; no tokens logged');
const NO_REPLY = warn('the final reply is not in the transcript yet; the total may be too low');

const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `read()`, or `fallback` when the path does not exist. */
async function optional(read, fallback) {
  try {
    return await read();
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return fallback;
    throw err;
  }
}

/** The project folders that may hold this session; empty without a session ID. */
async function sessionPaths(env) {
  const id = env.CLAUDE_CODE_SESSION_ID;
  if (!SESSION_RE.test(id ?? '')) return [];
  const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const projects = await optional(() => readdir(root), []);
  return projects.map((name) => ({ file: path.join(root, name, `${id}.jsonl`), dir: path.join(root, name, id, 'subagents') }));
}

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** Adds the request on this line to `requests`. One request spans several lines: it counts once,
 * at the time of its first line. */
function addRequest(requests, entry, at) {
  const { message } = entry;
  const id = message?.id ?? entry.requestId;
  const counts = TOKEN_KEYS.map((key) => message?.usage?.[FIELDS[key]]);
  if (!id || Number.isNaN(at) || !counts.every((n) => Number.isSafeInteger(n) && n >= 0)) return false;
  const model = typeof message.model === 'string' && MODEL_RE.test(message.model) ? message.model : 'unknown';
  const seen = requests.get(id) ?? { at, model, counts: counts.map(() => 0) };
  requests.set(id, { at: Math.min(seen.at, at), model: seen.model, counts: seen.counts.map((n, i) => Math.max(n, counts[i])) });
  return true;
}

const isFinalReply = (message) => (Boolean(message?.stop_reason) && message.stop_reason !== 'tool_use')
  || (Array.isArray(message?.content) && message.content.some((c) => c?.type === 'tool_use' && c.name === 'SubagentHandback'));

/** Reads one transcript into `requests`. `known`: it has usage we understand; `dated`: it has a
 * timestamp; `current`: one is at or after `since`; `recent`: the agent replied then; `final`: the
 * last of those replies is its final one. */
async function readTranscript(file, requests, { since, mainOnly = false }) {
  const text = await optional(() => readFile(file, 'utf8'), null);
  if (text === null) return null;
  const state = { known: false, dated: false, current: false, recent: false, final: false };
  for (const line of text.split('\n')) {
    const entry = parseLine(line);
    const at = Date.parse(entry?.timestamp);
    if (!Number.isNaN(at)) state.dated = true;
    if (at >= since) state.current = true;
    if (entry?.type !== 'assistant' || (mainOnly && entry.isSidechain)) continue;
    if (addRequest(requests, entry, at)) state.known = true;
    if (at >= since) Object.assign(state, { recent: true, final: isFinalReply(entry.message) });
  }
  return state;
}

/** One entry per model over the requests made from `from` to `until`; undefined when there are none. */
function total(requests, from, until = Infinity) {
  const byModel = new Map();
  for (const { at, model, counts } of requests.values()) {
    if (at < from || at > until || counts.every((n) => n === 0)) continue;
    const sum = byModel.get(model) ?? { model, ...Object.fromEntries(TOKEN_KEYS.map((k) => [k, 0])) };
    TOKEN_KEYS.forEach((key, i) => { sum[key] += counts[i]; });
    byModel.set(model, sum);
  }
  return byModel.size > 0 ? [...byModel.values()] : undefined;
}

/** The transcripts of this session's subagents of one type that belong to the delegation. `skipped`:
 * a `.meta.json` could not be read, so its agent type is not known. */
async function readDelegation(env, agent, since) {
  const requests = new Map();
  const found = [];
  const undated = [];
  let skipped = false;
  for (const { dir } of await sessionPaths(env)) {
    for (const name of await optional(() => readdir(dir), [])) {
      if (!name.endsWith('.meta.json')) continue;
      const text = await readFile(path.join(dir, name), 'utf8').catch(() => null);
      if (text === null) skipped = true;
      if (parseLine(text)?.agentType !== agent) continue;
      const state = await readTranscript(path.join(dir, name.replace(/\.meta\.json$/, '.jsonl')), requests, { since });
      if (!state) continue;
      // An earlier attempt's transcript has nothing recent, with or without usage.
      if (state.recent || (!state.known && state.current)) found.push(state);
      else if (!state.dated) undated.push(state);
    }
  }
  // Without timestamps the format is unknown: that only matters when nothing else qualifies.
  return { requests, transcripts: found.length > 0 ? found : undated, skipped };
}

/** `{ tokens?, warning? }` of the delegation that started at `since`. Waits up to 5 seconds for a
 * final reply that is not written yet. */
export async function delegationTokens({ env, agent, since, sleep = sleepFor }) {
  try {
    let read = await readDelegation(env, agent, since);
    for (let waited = 0; waited < WAIT_MS && read.transcripts.some((t) => !t.final); waited += POLL_MS) {
      await sleep(POLL_MS);
      read = await readDelegation(env, agent, since);
    }
    if (read.transcripts.length === 0) return read.skipped ? { warning: UNREADABLE } : {};
    const tokens = total(read.requests, since);
    if (!tokens) return { warning: UNKNOWN_FORMAT };
    return { tokens, warning: read.transcripts.some((t) => !t.final) ? NO_REPLY : undefined };
  } catch {
    return { warning: UNREADABLE };
  }
}

/** `{ tokens?, warning? }` of the main session's own requests from `from` to `until`. */
export async function sessionTokens({ env, from, until }) {
  try {
    const requests = new Map();
    const transcripts = [];
    for (const { file } of await sessionPaths(env)) {
      const state = await readTranscript(file, requests, { since: from, mainOnly: true });
      if (state) transcripts.push(state);
    }
    if (transcripts.length > 0 && !transcripts.some((t) => t.known)) return { warning: UNKNOWN_FORMAT };
    return { tokens: total(requests, from, until) };
  } catch {
    return { warning: UNREADABLE };
  }
}
