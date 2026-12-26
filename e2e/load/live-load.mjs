/**
 * Load test of one session with 500 participants on the built server:
 * `npm run build`, then `node e2e/load/live-load.mjs`. Exits 0 when every target but the ack time
 * is met and nothing failed. This file starts a run; import `load-report.mjs` for the pure parts.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { arch, cpus, release, totalmem, type } from 'node:os';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import {
  addError,
  buildProblem,
  formatReport,
  outcomeOf,
  runWithTimeLimit,
} from './load-report.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function git(...args) {
  // git's own messages are dropped: they can hold a local path.
  const stdio = ['ignore', 'pipe', 'ignore'];
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio }).trim();
}

function runContext() {
  const changed = git('status', '--porcelain') !== '';
  const processors = cpus();
  return {
    date: new Date().toISOString(),
    commit: `${git('rev-parse', '--short', 'HEAD')}${changed ? ' plus uncommitted changes' : ''}`,
    machine: {
      cpu: processors[0].model.trim(),
      cores: processors.length,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      os: `${type()} ${release()} ${arch()}`,
    },
    node: process.version,
  };
}

async function main() {
  const problem = buildProblem(ROOT);
  if (problem) {
    process.stderr.write(`${problem}\n`);
    return 1;
  }
  // Imported only now: these need the build and would otherwise fail without naming it.
  const { startLoadServer } = await import('./load-server-process.mjs');
  const { codeOf, createLoadSession } = await import('./load-session.mjs');

  const context = runContext();
  const measurements = {
    measured: false,
    participants: { joined: 0, connected: 0 },
    answers: { acknowledged: 0, stored: 0 },
    answerSpreadMs: null,
    ackTimesMs: [],
    changeTimesMs: [],
    errors: {},
  };
  let server;
  let session;
  const stop = async () => {
    session?.close();
    await server?.stop();
  };

  const { timedOut } = await runWithTimeLimit({
    async run() {
      try {
        server = await startLoadServer(measurements.errors);
        session = createLoadSession(server, measurements);
        await session.run();
      } catch (error) {
        addError(measurements.errors, `run_failed:${codeOf(error)}`);
      }
      return 0;
    },
    stop,
  });
  if (timedOut) addError(measurements.errors, 'time_limit_exceeded');
  // Stopped before the report, so that every server log line has been read.
  await stop();

  const { report, exitCode } = outcomeOf(context, measurements);
  const text = formatReport(report);
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`text\n${text}\`\`\`\n`);
  }
  await server?.dispose();
  return exitCode;
}

// Ctrl+C ends through `exit`, which stops the server and removes its folder.
process.once('SIGINT', () => process.exit(130));
process.once('SIGTERM', () => process.exit(143));

let exitCode;
try {
  exitCode = await main();
} catch (error) {
  // A code only: a message or a stack can hold a local path, and the logs are public.
  process.stderr.write(`The load test failed: ${error?.code ?? error?.name ?? 'unknown'}\n`);
  exitCode = 1;
}
// Not left to the event loop: after the time limit the abandoned run still holds timers.
process.stdout.write('', () => process.exit(exitCode));
