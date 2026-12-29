/**
 * The load server as a process of its own, with a free port, a temporary database and data folder
 * and the default limits. Same approach as `support/own-server.ts`, but it reads the log for the
 * whole run.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import { addError, classifyLogLine } from './load-report.mjs';

const HOST = '127.0.0.1';
const ENTRY = fileURLToPath(new URL('./load-server.mjs', import.meta.url));
const SERVER_ROOT = fileURLToPath(new URL('../../apps/server/', import.meta.url));
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };
/** Settings a shell could carry in that would change the limits or what is served. */
const NOT_PASSED_ON = /^(SESSION_MAX_PARTICIPANTS|STATIC_DIR|AUTH_SECRET|SIGNUP_CODE|MAIL_|SMTP_)/i;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, HOST, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** An error with a `code`, which is what the report prints. */
function startError(code) {
  return Object.assign(new Error(code), { code });
}

/** `errors` receives one entry per server log line of level `error`, by event name only. */
export async function startLoadServer(errors) {
  const port = await freePort();
  const dataDir = await mkdtemp(path.join(tmpdir(), 'synapse-load-'));
  const baseURL = `http://${HOST}:${port}`;
  const inherited = Object.entries(process.env).filter(([name]) => !NOT_PASSED_ON.test(name));
  const child = spawn(process.execPath, [ENTRY], {
    cwd: SERVER_ROOT,
    env: {
      ...Object.fromEntries(inherited),
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      MAIL_TRANSPORT: 'outbox',
      HIBP_ENABLED: 'false',
      PUBLIC_ORIGIN: baseURL,
      HOST,
      PORT: String(port),
      DB_PATH: path.join(dataDir, 'synapse.db'),
      DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stopping = false;
  const closed = once(child, 'close');
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const kill = () => void child.kill('SIGKILL');
  // Also when the script ends without reaching `dispose`, for example on Ctrl+C.
  const lastResort = () => {
    kill();
    try {
      rmSync(dataDir, REMOVE_OPTIONS);
    } catch {
      process.stderr.write('A temporary load test folder could not be removed.\n');
    }
  };
  process.once('exit', lastResort);

  const stop = async () => {
    stopping = true;
    if (!exited()) child.kill();
    const force = setTimeout(kill, STOP_TIMEOUT_MS);
    await closed;
    clearTimeout(force);
  };
  const dispose = async () => {
    await stop();
    await rm(dataDir, REMOVE_OPTIONS);
    process.off('exit', lastResort);
  };

  // Drained so that a full pipe never blocks the server; it is not printed, as it can hold paths.
  child.stderr.resume();
  let timer;
  const started = new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).on('line', (line) => {
      const { started, errorKind } = classifyLogLine(line);
      if (started) resolve();
      if (errorKind) addError(errors, errorKind);
    });
    child.once('close', () => {
      if (!stopping) addError(errors, 'server_exited');
      reject(startError('server_start_failed'));
    });
    child.once('error', reject);
    timer = setTimeout(() => reject(startError('server_start_timeout')), START_TIMEOUT_MS);
  });

  try {
    await started;
  } catch (error) {
    await dispose();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return { baseURL, dbPath: path.join(dataDir, 'synapse.db'), stop, dispose };
}
