import { ConfigError } from './config.js';
import { startServer } from './server.js';

export interface MainOptions {
  env?: Record<string, string | undefined>;
  write?: (line: string) => void;
  setExitCode?: (code: number) => void;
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

/** Starts the server; on any startup error writes one line and sets exit code 1 (no process.exit). */
export async function main({
  env = process.env,
  write = defaultWrite,
  setExitCode = defaultSetExitCode,
}: MainOptions = {}): Promise<void> {
  try {
    await startServer({ env, write });
  } catch (error) {
    write(formatStartupFailure(error));
    setExitCode(1);
  }
}
