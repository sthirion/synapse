import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_ROOT = fileURLToPath(new URL('../../apps/server/', import.meta.url));
/** A loopback host, so a taken port is refused on every platform. */
const HOST = '127.0.0.1';
const START_TIMEOUT_MS = 30_000;
/** Longer than the server's own wait on `SIGTERM`. */
const STOP_TIMEOUT_MS = 15_000;
/**
 * After a restart, reconnect tries are up to 5 seconds apart, so a client may need longer than the
 * default wait.
 */
export const RECONNECT_MS = 20_000;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, HOST, () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port);
        else reject(new Error('Could not determine a free port'));
      });
    });
  });
}

/**
 * Takes the port as another process would. Rejects with the port and the cause when it cannot, so
 * a test stops there instead of waiting for its time limit. The caller closes the returned server.
 */
export function blockPort(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const blocker = createServer();
    blocker.once('error', (error) =>
      reject(new Error(`The blocker could not listen on port ${port}: ${error.message}`)),
    );
    blocker.listen(port, HOST, () => resolve(blocker));
  });
}

/**
 * The built server as a process of its own, with its own port, origin, database, data folder and
 * mail outbox, for journeys that stop and start it. `dispose` stops it and removes the folder.
 */
export class OwnServer {
  readonly baseURL: string;
  private child: ChildProcess | undefined;
  private readonly kill = () => void this.child?.kill('SIGKILL');

  private constructor(
    readonly port: number,
    readonly dataDir: string,
  ) {
    this.baseURL = `http://${HOST}:${port}`;
    // Also when the worker ends without running the fixture's teardown.
    process.once('exit', this.kill);
  }

  static async create(): Promise<OwnServer> {
    const port = await freePort();
    return new OwnServer(port, await mkdtemp(path.join(tmpdir(), 'synapse-e2e-own-')));
  }

  get running(): boolean {
    const child = this.child;
    return child !== undefined && child.exitCode === null && child.signalCode === null;
  }

  /**
   * Resolves once this process listens; rejects with the cause, leaving no process behind. Sign-up
   * is open unless `signUpCode` is given, also when the shell sets `SIGNUP_CODE`.
   */
  async start({ signUpCode = '' }: { readonly signUpCode?: string } = {}): Promise<void> {
    if (this.running) throw new Error('The restart server is already running.');
    // `node` directly: a stop through npm may not reach the server, and no `.env` is read.
    const child = spawn(process.execPath, ['dist/index.js'], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        MAIL_TRANSPORT: 'outbox',
        HIBP_ENABLED: 'false',
        PUBLIC_ORIGIN: this.baseURL,
        HOST,
        PORT: String(this.port),
        DB_PATH: path.join(this.dataDir, 'synapse.db'),
        DATA_DIR: this.dataDir,
        SIGNUP_CODE: signUpCode,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    let output = '';
    let timer: NodeJS.Timeout | undefined;
    const started = new Promise<void>((resolve, reject) => {
      const fail = (cause: string) =>
        reject(new Error(`The restart server on port ${this.port} did not start: ${cause}`));
      let listening = false;
      // Both pipes are read for as long as the process lives, so it never blocks on a full one.
      const read = (chunk: Buffer) => {
        if (listening) return;
        output += chunk.toString();
        // Its own line, not an HTTP answer: another process could hold the port and answer.
        if (output.includes('"server_started"')) {
          listening = true;
          resolve();
        }
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.once('error', (error) => fail(error.message));
      child.once('close', (code) => fail(`it exited with code ${code}. ${output.slice(-2000)}`));
      timer = setTimeout(() => fail(`no answer within ${START_TIMEOUT_MS} ms.`), START_TIMEOUT_MS);
    });

    try {
      await started;
    } catch (error) {
      await this.stop();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stops the process and resolves once it has exited. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child || !this.running || child.pid === undefined) return;
    const exited = once(child, 'exit');
    const force = setTimeout(this.kill, STOP_TIMEOUT_MS);
    // On Windows a kill, elsewhere `SIGTERM`.
    child.kill();
    await exited;
    clearTimeout(force);
  }

  async dispose(): Promise<void> {
    await this.stop();
    process.off('exit', this.kill);
    await rm(this.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
