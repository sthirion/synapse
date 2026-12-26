import { spawnSync } from 'node:child_process';

/** Runs a program without a shell, so that no argument is ever interpreted as a command. */
export function runCommand(command, args, { cwd, input } = {}) {
  const result = spawnSync(command, args, { cwd, input, encoding: 'utf8' });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.error?.message ?? result.stderr ?? '',
  };
}
