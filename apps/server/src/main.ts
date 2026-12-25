import { ConfigError, loadConfig } from './config.js';
import { STOPPED_EVENT } from './graceful-stop.js';
import { createLogger, type Logger } from './logger.js';
import { startServer } from './server.js';

export const STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

export interface MainOptions {
  env?: Record<string, string | undefined>;
  write?: (line: string) => void;
  setExitCode?: (code: number) => void;
  /** Where the stop signals arrive; default the process. */
  signals?: { on(signal: string, listener: () => void): unknown };
  /** Ends the process after a clean stop; default `process.exit`. */
  exit?: (code: number) => void;
}

const defaultWrite = (line: string): void => {
  process.stdout.write(line);
};
const defaultSetExitCode = (code: number): void => {
  process.exitCode = code;
};

export function formatStartupFailure(error: unknown): string {
  const entry: Record<string, unknown> = {
    time: new Date().toISOString(),
    level: 'error',
    msg: 'startup_failed',
  };
  if (error instanceof ConfigError) {
    entry.error = { name: error.name, message: error.message };
    entry.variables = error.variables;
  } else if (error instanceof Error) {
    entry.error = { name: error.name, message: error.message, stack: error.stack };
  } else {
    entry.error = { name: 'NonError', type: typeof error };
  }
  return `${JSON.stringify(entry)}\n`;
}

const defaultExit = (code: number): void => {
  process.exit(code);
};

interface StopOnSignalsOptions {
  server: { close(): unknown; once(event: string, listener: () => void): unknown };
  logger: Logger;
  signals: NonNullable<MainOptions['signals']>;
  exit: (code: number) => void;
}

/** The first stop signal closes the server cleanly and exits 0; later ones are ignored. */
function stopOnSignals({ server, logger, signals, exit }: StopOnSignalsOptions): void {
  let stopping = false;
  for (const signal of STOP_SIGNALS) {
    // `on`, not `once`: without a listener a second signal would kill the process.
    signals.on(signal, () => {
      if (stopping) return;
      stopping = true;
      const started = Date.now();
      logger.info('server_stopping', { signal });
      // Exits only once the database has closed, also when a cleanup pass was still running.
      server.once(STOPPED_EVENT, () => {
        logger.info('server_stopped', { signal, durationMs: Date.now() - started });
        exit(0);
      });
      server.close();
    });
  }
}

/** Starts the server; on any startup error writes one line and sets exit code 1 (no process.exit). */
export async function main({
  env = process.env,
  write = defaultWrite,
  setExitCode = defaultSetExitCode,
  signals = process,
  exit = defaultExit,
}: MainOptions = {}): Promise<void> {
  try {
    const server = await startServer({ env, write });
    const logger = createLogger({ level: loadConfig(env).logLevel, write });
    stopOnSignals({ server, logger, signals, exit });
  } catch (error) {
    write(formatStartupFailure(error));
    setExitCode(1);
  }
}
