import { describe, expect, it } from 'vitest';
import { runCommand } from './run-command.mjs';

const node = (script: string, args: string[] = [], options?: { input?: string }) =>
  runCommand(process.execPath, ['-e', script, ...args], options);

describe('runCommand', () => {
  it('passes an argument with shell syntax through unchanged', () => {
    const argument = '$(id) && "x"';

    const result = node('process.stdout.write(process.argv[1])', [argument]);

    expect(result).toEqual({ status: 0, stdout: argument, stderr: '' });
  });

  it('passes on stdin, stderr and a non-zero status', () => {
    const script = 'process.stdin.pipe(process.stderr); process.exitCode = 3;';

    const result = node(script, [], { input: 'notes' });

    expect(result).toEqual({ status: 3, stdout: '', stderr: 'notes' });
  });

  it('reports an unknown program as a failure with a message', () => {
    const result = runCommand('synapse-no-such-program', []);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('ENOENT');
  });
});
