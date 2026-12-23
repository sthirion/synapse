import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ServerType } from '@hono/node-server';
import { HealthResponse } from '@synapse/shared';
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
async function startOnFreePort(host: string): Promise<Started> {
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
