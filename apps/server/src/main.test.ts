import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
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

describe('stop signals', () => {
  async function started() {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const lines: string[] = [];
    const signals = new EventEmitter();
    const exit = vi.fn<(code: number) => void>();
    await main({
      env: {
        PORT: String(port),
        HOST: '127.0.0.1',
        STATIC_DIR: tmpdir(),
        DB_PATH: ':memory:',
        DATA_DIR: mkdtempSync(path.join(tmpdir(), 'synapse-stop-')),
        LOG_LEVEL: 'info',
      },
      write: (line) => lines.push(line),
      signals,
      exit,
    });
    const logged = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    return { signals, exit, logged };
  }

  it.each(['SIGTERM', 'SIGINT'])('stops cleanly and exits 0 on %s', async (signal) => {
    const s = await started();

    s.signals.emit(signal);
    await vi.waitFor(() => expect(s.exit).toHaveBeenCalledWith(0));

    const stop = s.logged().filter((entry) => String(entry['msg']).startsWith('server_stop'));
    expect(stop.map((entry) => [entry['msg'], entry['signal']])).toEqual([
      ['server_stopping', signal],
      ['server_stopped', signal],
    ]);
  });

  it('ignores a second signal while stopping', async () => {
    const s = await started();

    s.signals.emit('SIGTERM');
    s.signals.emit('SIGINT');
    await vi.waitFor(() => expect(s.exit).toHaveBeenCalled());

    expect(s.exit).toHaveBeenCalledOnce();
    expect(s.logged().filter((entry) => entry['msg'] === 'server_stopping')).toHaveLength(1);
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
