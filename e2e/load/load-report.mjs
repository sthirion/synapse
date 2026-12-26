/**
 * The pure parts of the load test: targets, percentiles, the pass or fail decision, the report, the
 * build check and the run time limit. Importing this module starts nothing.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';

export const LOAD_SLIDE_TYPE = 'load-answer';
export const PARTICIPANTS = 500;
export const CHANGES = 20;
export const MAX_ANSWER_SPREAD_MS = 2000;
export const MAX_CHANGE_P95_MS = 1000;
/** A design target that is reported but never fails the run. */
export const ACK_P95_TARGET_MS = 300;
export const RUN_LIMIT_MS = 5 * 60_000;

const MET = 'met';
const MISSED = 'missed';

/** Nearest rank over the sorted values; `null` without values. */
export function percentile(values, percent) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(Math.ceil((percent * sorted.length) / 100), 1) - 1];
}

/** Adds `count` errors of `kind`; a count of 0 adds nothing. */
export function addError(errors, kind, count = 1) {
  if (count > 0) errors[kind] = (errors[kind] ?? 0) + count;
}

/**
 * Compares what each participant sent with the stored rows of the answer slide.
 * `sent`: `{ participantId, option }`; `rows`: `{ participantId, option, submittedAt }` (ms).
 */
export function checkAnswers(sent, rows) {
  const stored = new Map(rows.map((row) => [row.participantId, row.option]));
  const senders = new Set(sent.map(({ participantId }) => participantId));
  const times = rows.map((row) => row.submittedAt);
  return {
    stored: rows.length,
    notStored: sent.filter(({ participantId }) => !stored.has(participantId)).length,
    wrongOption: sent.filter(
      ({ participantId, option }) =>
        stored.has(participantId) && stored.get(participantId) !== option,
    ).length,
    unexpected: rows.filter((row) => !senders.has(row.participantId)).length,
    spreadMs: times.length === 0 ? null : Math.max(...times) - Math.min(...times),
  };
}

/** Adds what `checkAnswers` found wrong, one kind of error each. */
export function addAnswerErrors(errors, { notStored, wrongOption, unexpected }) {
  addError(errors, 'answer_not_stored', notStored);
  addError(errors, 'answer_wrong_option', wrongOption);
  addError(errors, 'answer_unexpected', unexpected);
}

/** Whether there is something to measure: everybody is in the lobby and nothing has failed. */
export function setupComplete({ hostConnected, participants, errors }) {
  return (
    hostConnected &&
    participants.joined === PARTICIPANTS &&
    participants.connected === PARTICIPANTS &&
    !Object.values(errors).some((count) => count > 0)
  );
}

const EVENT_NAME = /^[a-z0-9_]{1,64}$/;

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/**
 * What one server log line means to the run: whether the server has started, and the kind of error
 * for a line of level `error`, by event name only.
 */
export function classifyLogLine(line) {
  const entry = parseLine(line);
  const started = entry?.msg === 'server_started';
  if (entry?.level !== 'error') return { started, errorKind: undefined };
  const name = typeof entry.msg === 'string' && EVENT_NAME.test(entry.msg) ? entry.msg : 'unknown';
  return { started, errorKind: `server_error:${name}` };
}

function spreadResult(spreadMs) {
  if (spreadMs === null) return 'not measured';
  return spreadMs <= MAX_ANSWER_SPREAD_MS ? MET : `load too slow: ${spreadMs} ms`;
}

function within(values, maximum) {
  const p95 = percentile(values, 95);
  return p95 !== null && p95 <= maximum ? MET : MISSED;
}

/**
 * The result per target. `measurements`: `{ answers: { acknowledged, stored }, answerSpreadMs,
 * ackTimesMs, changeTimesMs, errors }`. Every target but the ack time fails the run when missed.
 */
export function evaluate({ answers, answerSpreadMs, ackTimesMs, changeTimesMs, errors }) {
  const results = {
    answers:
      answers.acknowledged === PARTICIPANTS && answers.stored === PARTICIPANTS ? MET : MISSED,
    answerSpread: spreadResult(answerSpreadMs),
    ackP95: within(ackTimesMs, ACK_P95_TARGET_MS),
    changeP95: within(changeTimesMs, MAX_CHANGE_P95_MS),
    errors: Object.values(errors).some((count) => count > 0) ? MISSED : MET,
  };
  const failing = ['answers', 'answerSpread', 'changeP95', 'errors'];
  const passed = failing.every((target) => results[target] === MET);
  return { passed, results: { ...results, overall: passed ? 'passed' : 'failed' } };
}

/** Only these fields reach a report: the repository and its logs are public. */
function header({ date, commit, machine, node }, { joined, connected }) {
  const { cpu, cores, memoryGb, os } = machine;
  return {
    date,
    commit,
    machine: { cpu, cores, memoryGb, os },
    node,
    participants: { joined, connected },
  };
}

/** `context`: `{ date, commit, machine: { cpu, cores, memoryGb, os }, node }`. */
export function buildReport(context, measurements) {
  const { participants, answers, answerSpreadMs, ackTimesMs, changeTimesMs, errors } = measurements;
  return {
    ...header(context, participants),
    answers: { acknowledged: answers.acknowledged, stored: answers.stored },
    answerSpreadMs,
    ackMs: { p50: percentile(ackTimesMs, 50), p95: percentile(ackTimesMs, 95) },
    changeMs: {
      p50: percentile(changeTimesMs, 50),
      p95: percentile(changeTimesMs, 95),
      max: percentile(changeTimesMs, 100),
    },
    errors: { ...errors },
    results: evaluate(measurements).results,
  };
}

/** A join, a connection or an earlier step failed: counts and error codes, no measurements. */
export function setupFailureOutcome(context, { participants, errors }) {
  const report = {
    ...header(context, participants),
    errors: { ...errors },
    results: { setup: 'failed', overall: 'failed' },
  };
  return { report, exitCode: 1 };
}

/** The report and the exit code of a finished run; `measurements.measured` says how far it got. */
export function outcomeOf(context, measurements) {
  if (!measurements.measured) return setupFailureOutcome(context, measurements);
  const report = buildReport(context, measurements);
  return { report, exitCode: report.results.overall === 'passed' ? 0 : 1 };
}

const milliseconds = (value) => (value === null ? 'not measured' : `${value.toFixed(1)} ms`);

function measurementLines({ answers, answerSpreadMs, ackMs, changeMs }) {
  return [
    `Answers acknowledged: ${answers.acknowledged}, stored: ${answers.stored}`,
    `Answer spread: ${answerSpreadMs === null ? 'not measured' : `${answerSpreadMs} ms`}`,
    `Ack time: p50 ${milliseconds(ackMs.p50)}, p95 ${milliseconds(ackMs.p95)} (target ${ACK_P95_TARGET_MS} ms)`,
    `Slide change: p50 ${milliseconds(changeMs.p50)}, p95 ${milliseconds(changeMs.p95)}, max ${milliseconds(changeMs.max)}`,
  ];
}

const TARGET_NAMES = {
  setup: 'Setup',
  answers: `${PARTICIPANTS} answers acknowledged and stored`,
  answerSpread: `Answer spread at most ${MAX_ANSWER_SPREAD_MS} ms`,
  ackP95: `Ack p95 at most ${ACK_P95_TARGET_MS} ms (does not fail the run)`,
  changeP95: `Slide change p95 at most ${MAX_CHANGE_P95_MS} ms`,
  errors: 'No errors',
  overall: 'Overall',
};

export function formatReport(report) {
  const { machine, participants, errors, results } = report;
  const errorLines = Object.entries(errors).map(([kind, count]) => `  ${kind}: ${count}`);
  return [
    'Load test report',
    `Date: ${report.date}`,
    `Commit: ${report.commit}`,
    `Machine: ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.os}`,
    `Node: ${report.node}`,
    `Participants joined: ${participants.joined}, connected: ${participants.connected} (of ${PARTICIPANTS})`,
    ...(report.answers ? measurementLines(report) : []),
    `Errors: ${errorLines.length === 0 ? 'none' : ''}`.trimEnd(),
    ...errorLines,
    'Results:',
    ...Object.entries(results).map(([target, result]) => `  ${TARGET_NAMES[target]}: ${result}`),
    '',
  ].join('\n');
}

const BUILD_OUTPUT = ['apps/server/dist/server.js', 'packages/shared/dist/index.js'];

/** Why the load test cannot run in the repository at `root`, or `undefined` when it is built. */
export function buildProblem(root) {
  const built = BUILD_OUTPUT.every((file) => existsSync(path.join(root, file)));
  return built ? undefined : 'The server is not built. Run "npm run build" first.';
}

const TIMED_OUT = Symbol('timed out');

/**
 * Runs `run`, which resolves to the exit code. After `limitMs` it calls `stop` instead of waiting
 * any longer and resolves with a non-zero code.
 */
export async function runWithTimeLimit({ run, stop, limitMs = RUN_LIMIT_MS }) {
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), limitMs);
  });
  try {
    const result = await Promise.race([run(), limit]);
    if (result !== TIMED_OUT) return { timedOut: false, exitCode: result };
    await stop();
    return { timedOut: true, exitCode: 1 };
  } finally {
    clearTimeout(timer);
  }
}
