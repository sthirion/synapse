import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { onCleanup } from './restart-spec-support.js';

/** Shared by the specs that run the server as a process (excluded from the build). */

const START_MS = 90_000;
const SERVER_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export interface Child {
  process: ChildProcess;
  output: () => string;
  /** Resolves once a line holds the text; rejects when the process ends without it. */
  printed: (text: string) => Promise<void>;
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/** The server of `test/fixtures/server-child.ts`; it is killed by the restart cleanup. */
export function spawnServer(env: Record<string, string>): Child {
  const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/server-child.ts'], {
    cwd: SERVER_ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const waiters = new Set<() => void>();
  const record = (chunk: Buffer): void => {
    output += chunk.toString();
    for (const check of [...waiters]) check();
  };
  child.stdout.on('data', record);
  child.stderr.on('data', record);
  // `close`, so all output has been read.
  const exit = new Promise<Awaited<Child['exit']>>((resolve) =>
    child.once('close', (code, signal) => resolve({ code, signal })),
  );
  onCleanup(async () => {
    child.kill('SIGKILL');
    await exit;
  });
  const printed = (text: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no "${text}" within ${START_MS} ms; output: ${output}`)),
        START_MS,
      );
      const check = (): void => {
        if (!output.includes(text)) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve();
      };
      waiters.add(check);
      void exit.then(() => {
        clearTimeout(timer);
        reject(new Error(`the server ended without "${text}"; output: ${output}`));
      });
      check();
    });
  return { process: child, output: () => output, printed, exit };
}
