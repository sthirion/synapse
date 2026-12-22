import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { ConfigError } from './config.js';
import { formatStartupFailure, main } from './main.js';

describe('main', () => {
  it('writes one startup_failed line naming the variable and sets exit code 1', async () => {
    const lines: string[] = [];
    const codes: number[] = [];
    await main({
      env: { PORT: 'abc', LOG_LEVEL: 'error' },
      write: (line) => lines.push(line),
      setExitCode: (code) => codes.push(code),
    });
    expect(codes).toEqual([1]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('abc');
    const entry = JSON.parse(lines[0] ?? '') as Record<string, unknown>;
    expect(entry).toMatchObject({ level: 'error', msg: 'startup_failed', variables: ['PORT'] });
    expect(entry.error).toMatchObject({ name: 'ConfigError' });
    expect(entry.error).not.toHaveProperty('stack');
  });

  it('writes startup_failed and exits 1 when the port is in use', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const { port } = blocker.address() as AddressInfo;
    const lines: string[] = [];
    const codes: number[] = [];
    try {
      await main({
        env: { PORT: String(port), HOST: '127.0.0.1', STATIC_DIR: tmpdir(), LOG_LEVEL: 'error' },
        write: (line) => lines.push(line),
        setExitCode: (code) => codes.push(code),
      });
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
    expect(codes).toEqual([1]);
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '') as {
      msg: string;
      error: { name: string; stack: string };
    };
    expect(entry.msg).toBe('startup_failed');
    expect(entry.error.name).toBe('Error');
    expect(typeof entry.error.stack).toBe('string');
    expect(lines.join('')).not.toContain('server_started');
  });
});

describe('formatStartupFailure', () => {
  it('includes variables only for a ConfigError', () => {
    const config = JSON.parse(
      formatStartupFailure(new ConfigError(['PORT'], ['PORT bad'])),
    ) as object;
    expect(config).toHaveProperty('variables', ['PORT']);
    const other = JSON.parse(formatStartupFailure(new Error('x'))) as object;
    expect(other).not.toHaveProperty('variables');
  });

  it('describes a non-Error value by type only', () => {
    const entry = JSON.parse(formatStartupFailure('boom')) as { error: object };
    expect(entry.error).toEqual({ name: 'NonError', type: 'string' });
    expect(formatStartupFailure('boom')).not.toContain('boom');
  });
});
