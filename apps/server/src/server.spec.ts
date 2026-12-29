import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ServerType } from '@hono/node-server';
import { HealthResponse } from '@synapse/shared';
import { main } from './main.js';
import { startServer } from './server.js';

const packageVersion = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

// Its own DATA_DIR: nothing may be written under apps/server/data.
const dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-server-spec-'));

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

async function freePort(host: string): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, host, resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await closeServer(probe);
  return port;
}

function capture(): { lines: Record<string, unknown>[]; write: (line: string) => void } {
  const lines: Record<string, unknown>[] = [];
  return {
    lines,
    write: (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  };
}

const MAX_START_ATTEMPTS = 5;

interface Started {
  server: ServerType;
  port: number;
  lines: Record<string, unknown>[];
}

/** Probes a free port and starts on it, retrying when another process takes it in between. */
async function startOnFreePort(
  host: string,
  extraEnv: Record<string, string> = {},
): Promise<Started> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort(host);
    const { lines, write } = capture();
    try {
      const server = await startServer({
        env: {
          PORT: String(port),
          HOST: host,
          STATIC_DIR: 'static-test',
          DB_PATH: ':memory:',
          DATA_DIR: dataDir,
          ...extraEnv,
        },
        write,
      });
      return { server, port, lines };
    } catch (error) {
      const inUse = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      if (!inUse || attempt >= MAX_START_ATTEMPTS) throw error;
    }
  }
}

async function ipv6LoopbackAvailable(): Promise<boolean> {
  try {
    await freePort('::1');
    return true;
  } catch {
    return false;
  }
}

const hasIpv6 = await ipv6LoopbackAvailable();

describe('startServer', () => {
  it('startServer with a valid config logs server_started and serves GET /api/health', async () => {
    // Given
    let started: Started | undefined;

    try {
      // When
      started = await startOnFreePort('127.0.0.1');
      const { port, lines } = started;
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);

      // Then
      expect(response.status).toBe(200);
      expect(HealthResponse.parse(await response.json())).toEqual({
        status: 'ok',
        version: packageVersion,
      });
      const logged = lines.filter((line) => line['msg'] === 'server_started');
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({
        level: 'info',
        host: '127.0.0.1',
        port,
        version: packageVersion,
        nodeEnv: 'development',
      });
    } finally {
      if (started) await closeServer(started.server as Server);
    }
  });

  it.each([
    ['no SIGNUP_CODE', {}, 'open'],
    ['an empty SIGNUP_CODE', { SIGNUP_CODE: '' }, 'open'],
    ['a SIGNUP_CODE of 12 characters', { SIGNUP_CODE: 'Zq'.repeat(6) }, 'code_required'],
    ['a SIGNUP_CODE of 100 characters', { SIGNUP_CODE: 'Zq'.repeat(50) }, 'code_required'],
  ])(
    'startServer with %s logs signUp on server_started and no code (story 149 AC-012)',
    async (_name, extraEnv: Record<string, string>, signUp) => {
      // Given
      let started: Started | undefined;

      try {
        // When
        started = await startOnFreePort('127.0.0.1', extraEnv);

        // Then
        const logged = started.lines.filter((line) => line['msg'] === 'server_started');
        expect(logged).toHaveLength(1);
        expect(logged[0]?.['signUp']).toBe(signUp);
        expect(Object.keys(logged[0] ?? {}).sort()).toEqual(
          ['host', 'level', 'msg', 'nodeEnv', 'port', 'signUp', 'time', 'version'].sort(),
        );
        expect(JSON.stringify(started.lines)).not.toContain('ZqZq');
      } finally {
        if (started) await closeServer(started.server as Server);
      }
    },
  );

  it.each([
    ['11 characters', 'Zq7-Kw9-Xv1'],
    ['101 characters', `Zq7-${'k'.repeat(97)}`],
    ['padded', ' Zq7-Kw9-Xv1-Pm3 '],
    ['only white space', '              '],
  ])(
    'main with a SIGNUP_CODE that is %s logs startup_failed without the value and opens no port (story 149 AC-010)',
    async (_name, code) => {
      // Given
      const port = await freePort('127.0.0.1');
      const { lines, write } = capture();
      const codes: number[] = [];

      // When
      await main({
        env: {
          PORT: String(port),
          HOST: '127.0.0.1',
          STATIC_DIR: 'static-test',
          DB_PATH: ':memory:',
          DATA_DIR: dataDir,
          SIGNUP_CODE: code,
        },
        write,
        setExitCode: (exitCode) => codes.push(exitCode),
      });

      // Then
      expect(codes).toEqual([1]);
      expect(lines).toEqual([
        expect.objectContaining({ msg: 'startup_failed', variables: ['SIGNUP_CODE'] }),
      ]);
      if (code.trim()) expect(JSON.stringify(lines)).not.toContain(code.trim());
      await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
    },
  );

  it('startServer when the port is in use rejects without a server_started line', async () => {
    // Given
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const { port } = blocker.address() as AddressInfo;
    const { lines, write } = capture();

    try {
      // When
      const attempt = startServer({
        env: {
          PORT: String(port),
          HOST: '127.0.0.1',
          STATIC_DIR: 'static-test',
          DB_PATH: ':memory:',
          DATA_DIR: dataDir,
        },
        write,
      });

      // Then
      await expect(attempt).rejects.toMatchObject({ code: 'EADDRINUSE' });
      expect(lines.filter((line) => line['msg'] === 'server_started')).toHaveLength(0);
    } finally {
      await closeServer(blocker);
    }
  });

  it.skipIf(!hasIpv6)(
    'startServer with the bare IPv6 host ::1 serves GET /api/health',
    async () => {
      // Given
      let started: Started | undefined;

      try {
        // When
        started = await startOnFreePort('::1');
        const response = await fetch(`http://[::1]:${started.port}/api/health`);

        // Then
        expect(response.status).toBe(200);
      } finally {
        if (started) await closeServer(started.server as Server);
      }
    },
  );
});
