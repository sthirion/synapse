import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, Server as NetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ServerType } from '@hono/node-server';
import { ApiError, HealthResponse } from '@synapse/shared';
import { createApp, type App } from './app.js';
import { DEFAULT_STATIC_DIR, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createOutboxStore } from './mail/outbox-transport.js';
import { startServer } from './server.js';
import { createTestDatabase, createTestMail } from './test-support.js';
import { IMMUTABLE_CACHE_CONTROL, NO_CACHE } from './static.js';

const HOST = '127.0.0.1';
const ORIGIN = 'http://localhost:3300';
const MAX_START_ATTEMPTS = 5;
const HTML_TYPE = 'text/html; charset=utf-8';
const INDEX = '<html>index</html>';
const ASSET = 'console.log(1)';
const FAVICON = '<svg/>';
const DOWNLOAD = 'bin';
const GUIDE = 'guide text';
const API_HEALTH_FILE = 'static file that must never be served';
const SENTINEL = 'sentinel-secret-content';
const DOT_ENV = 'SECRET=1';
const DOT_GIT_CONFIG = 'git-config-content';
const NOT_FOUND_BODY = { error: { code: 'not_found', message: 'Not found.' } };
const SOCKET_TIMEOUT_MS = 4000;
const NOSNIFF = 'nosniff';

let tmp: string;
let root: string;
let emptyRoot: string;
let fileInsteadOfFolder: string;
let app: App;
let appWithoutIndex: App;
const startedServers: ServerType[] = [];

function buildApp(staticDir: string, write: (line: string) => void = () => undefined): App {
  const config = loadConfig({ STATIC_DIR: staticDir, LOG_LEVEL: 'error', PUBLIC_ORIGIN: ORIGIN });
  const logger = createLogger({ level: 'error', write });
  const outbox = createOutboxStore();
  return createApp({
    config,
    logger,
    db: createTestDatabase().db,
    mail: createTestMail(config, logger, outbox),
    outbox,
  });
}

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'synapse-static-spec-'));
  root = path.join(tmp, 'static');
  emptyRoot = path.join(tmp, 'empty');
  fileInsteadOfFolder = path.join(tmp, 'not-a-folder');
  mkdirSync(path.join(root, 'assets'), { recursive: true });
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'api'), { recursive: true });
  mkdirSync(path.join(root, '.git'), { recursive: true });
  mkdirSync(emptyRoot);
  writeFileSync(path.join(root, 'index.html'), INDEX);
  writeFileSync(path.join(root, 'favicon.svg'), FAVICON);
  writeFileSync(path.join(root, 'download.xyz'), DOWNLOAD);
  writeFileSync(path.join(root, 'assets', 'app-abc123.js'), ASSET);
  writeFileSync(path.join(root, 'docs', 'guide.txt'), GUIDE);
  writeFileSync(path.join(root, 'api', 'health'), API_HEALTH_FILE);
  writeFileSync(path.join(root, '.env'), DOT_ENV);
  writeFileSync(path.join(root, '.git', 'config'), DOT_GIT_CONFIG);
  writeFileSync(path.join(tmp, 'secret.txt'), SENTINEL);
  writeFileSync(fileInsteadOfFolder, 'x');
  app = buildApp(root);
  appWithoutIndex = buildApp(emptyRoot);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of startedServers.splice(0)) {
    if (server.listening) await closeServer(server as Server);
  }
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, HOST, resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

type LogLine = Record<string, unknown>;

interface Started {
  server: ServerType;
  port: number;
  lines: LogLine[];
}

/** The log lines of the start attempt in progress; read by the listen spy of the ordering test. */
let currentLines: LogLine[] = [];

/** Probes a free port and starts on it, retrying when another process takes it in between. */
async function startOnFreePort(
  env: Record<string, string | undefined>,
  migrationsFolder?: string,
): Promise<Started> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    const lines: LogLine[] = [];
    currentLines = lines;
    try {
      const server = await startServer({
        env: { PORT: String(port), HOST, DB_PATH: ':memory:', ...env },
        write: (line) => {
          lines.push(JSON.parse(line) as LogLine);
        },
        ...(migrationsFolder ? { migrationsFolder } : {}),
      });
      startedServers.push(server);
      return { server, port, lines };
    } catch (error) {
      const inUse = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      if (!inUse || attempt >= MAX_START_ATTEMPTS) throw error;
    }
  }
}

interface RawResponse {
  status: number;
  headers: Map<string, string>;
  body: Buffer;
}

function decodeChunked(raw: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  for (;;) {
    const lineEnd = raw.indexOf('\r\n', offset);
    if (lineEnd < 0) break;
    const size = parseInt(raw.subarray(offset, lineEnd).toString('latin1'), 16);
    if (!Number.isFinite(size) || size === 0) break;
    parts.push(raw.subarray(lineEnd + 2, lineEnd + 2 + size));
    offset = lineEnd + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

function parseRawResponse(data: Buffer, method: string): RawResponse {
  const headEnd = data.indexOf('\r\n\r\n');
  if (headEnd < 0) throw new Error('incomplete HTTP response');
  const [statusLine = '', ...headerLines] = data
    .subarray(0, headEnd)
    .toString('latin1')
    .split('\r\n');
  const headers = new Map<string, string>();
  for (const line of headerLines) {
    const colon = line.indexOf(':');
    headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  const rest = data.subarray(headEnd + 4);
  let body = rest;
  if (method === 'HEAD') body = Buffer.alloc(0);
  else if (headers.get('transfer-encoding') === 'chunked') body = decodeChunked(rest);
  return { status: Number(statusLine.split(' ')[1]), headers, body };
}

/** Sends the request target exactly as given (no URL normalization on the client side). */
function rawRequest(port: number, target: string, method = 'GET'): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, HOST);
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`no response for ${method} ${target}`));
    }, SOCKET_TIMEOUT_MS);
    socket.on('connect', () => {
      socket.write(
        `${method} ${target} HTTP/1.1\r\nHost: ${HOST}:${port}\r\nConnection: close\r\n\r\n`,
      );
    });
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      try {
        resolve(parseRawResponse(Buffer.concat(chunks), method));
      } catch (error) {
        reject(error as Error);
      }
    });
  });
}

function expectNotFoundJson(body: Buffer | string): void {
  const text = typeof body === 'string' ? body : body.toString('utf8');
  expect(ApiError.parse(JSON.parse(text) as unknown)).toEqual(NOT_FOUND_BODY);
}

describe('static handler: files and headers (AC-1, AC-2)', () => {
  it('GET / with index.html serves its bytes with no-cache, html type, CSP and request id', async () => {
    // Given
    const expected = Buffer.from(INDEX);

    // When
    const res = await app.request('/');

    // Then
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(expected);
    expect(res.headers.get('Content-Length')).toBe(String(expected.byteLength));
    expect(res.headers.get('Cache-Control')).toBe(NO_CACHE);
    expect(res.headers.get('Content-Type')).toBe(HTML_TYPE);
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
    expect(res.headers.get('X-Request-Id')).toBeTruthy();
  });

  it('GET /index.html returns the same body and headers as /', async () => {
    // Given
    const root200 = await app.request('/');

    // When
    const res = await app.request('/index.html');

    // Then
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(await root200.text());
    expect(res.headers.get('Cache-Control')).toBe(NO_CACHE);
    expect(res.headers.get('Content-Type')).toBe(HTML_TYPE);
  });

  it.each(['/', '/join/123456'])(
    'HEAD %s returns the GET headers, Content-Length and an empty body',
    async (target) => {
      // Given
      const expectedLength = String(Buffer.byteLength(INDEX));

      // When
      const res = await app.request(target, { method: 'HEAD' });

      // Then
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe(HTML_TYPE);
      expect(res.headers.get('Cache-Control')).toBe(NO_CACHE);
      expect(res.headers.get('Content-Length')).toBe(expectedLength);
      expect(await res.text()).toBe('');
    },
  );

  it('HEAD on a hashed asset returns the immutable headers, Content-Length and an empty body', async () => {
    // Given
    const expectedLength = String(Buffer.byteLength(ASSET));

    // When
    const res = await app.request('/assets/app-abc123.js', { method: 'HEAD' });

    // Then
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(res.headers.get('Content-Type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('Content-Length')).toBe(expectedLength);
    expect(await res.text()).toBe('');
  });

  it('GET /assets/app-abc123.js serves the file bytes as immutable javascript', async () => {
    // Given
    const expected = Buffer.from(ASSET);

    // When
    const res = await app.request('/assets/app-abc123.js');

    // Then
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(expected);
    expect(res.headers.get('Content-Length')).toBe(String(expected.byteLength));
    expect(res.headers.get('Cache-Control')).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(res.headers.get('Content-Type')).toBe('text/javascript; charset=utf-8');
  });

  it('GET /favicon.svg serves the file bytes without long caching', async () => {
    // Given
    const expected = Buffer.from(FAVICON);

    // When
    const res = await app.request('/favicon.svg');

    // Then
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(expected);
    expect(res.headers.get('Content-Length')).toBe(String(expected.byteLength));
    expect(res.headers.get('Cache-Control')).toBe(NO_CACHE);
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
  });

  it('GET /download.xyz serves an unknown extension as octet-stream', async () => {
    // Given
    const expected = Buffer.from(DOWNLOAD);

    // When
    const res = await app.request('/download.xyz');

    // Then
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(expected);
    expect(res.headers.get('Content-Length')).toBe(String(expected.byteLength));
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(res.headers.get('Cache-Control')).toBe(NO_CACHE);
  });

  it('GET /docs/guide.txt serves a nested file with its type', async () => {
    // Given
    const expected = Buffer.from(GUIDE);

    // When
    const res = await app.request('/docs/guide.txt');

    // Then
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(expected);
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
  });

  it.each([
    ['a served asset', '/assets/app-abc123.js', 200],
    ['a missing asset', '/assets/missing-000.js', 404],
    ['a dotfile', '/.env', 404],
  ] as const)('GET %s carries nosniff, the CSP and a request id', async (_name, target, status) => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await app.request(target);

    // Then
    expect(res.status).toBe(status);
    expect(res.headers.get('X-Content-Type-Options')).toBe(NOSNIFF);
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
    expect(res.headers.get('X-Request-Id')).toBeTruthy();
  });

  it.each(['/', '/assets/app-abc123.js', '/join/123456'])(
    'GET %s returns 404 not_found, never 500, after the STATIC_DIR folder is deleted',
    async (target) => {
      // Given
      const doomed = path.join(tmp, 'doomed-static');
      mkdirSync(path.join(doomed, 'assets'), { recursive: true });
      writeFileSync(path.join(doomed, 'index.html'), INDEX);
      writeFileSync(path.join(doomed, 'assets', 'app-abc123.js'), ASSET);
      const doomedApp = buildApp(doomed);
      rmSync(doomed, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

      // When
      const res = await doomedApp.request(target);

      // Then
      expect(res.status).toBe(404);
      expectNotFoundJson(await res.text());
    },
  );

  it.each(['/assets/missing-000.js', '/assets/'])(
    'GET %s returns 404 not_found, not index.html',
    async (target) => {
      // Given
      // the shared fixture folder is served

      // When
      const res = await app.request(target);

      // Then
      expect(res.status).toBe(404);
      expectNotFoundJson(await res.text());
    },
  );

  it.each([
    '/join/123456',
    '/join/',
    '/join/123456?ref=x',
    '/assets',
    '/docs',
    '/apix',
    '/api-docs',
    '/API/unknown',
  ])('GET %s falls back to index.html with no-cache', async (target) => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await app.request(target);

    // Then
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX);
    expect(res.headers.get('Cache-Control')).toBe(NO_CACHE);
    expect(res.headers.get('Content-Type')).toBe(HTML_TYPE);
  });

  it.each(['/', '/join/123456'])(
    'GET %s returns 404 not_found when index.html is missing',
    async (target) => {
      // Given
      // the shared fixture folder is served

      // When
      const res = await appWithoutIndex.request(target);

      // Then
      expect(res.status).toBe(404);
      expectNotFoundJson(await res.text());
    },
  );
});

describe('static handler: API paths (AC-4)', () => {
  it.each(['/api', '/api/', '/api/unknown', '/api/unknown.js', '/api%2Fhealth'])(
    'GET %s returns 404 not_found and never index.html',
    async (target) => {
      // Given
      // the shared fixture folder is served

      // When
      const res = await app.request(target);

      // Then
      expect(res.status).toBe(404);
      expectNotFoundJson(await res.text());
    },
  );

  it('HEAD /api/unknown returns 404 with an empty body', async () => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await app.request('/api/unknown', { method: 'HEAD' });

    // Then
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('');
  });

  it('GET /api/health returns the health JSON even when STATIC_DIR/api/health exists', async () => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await app.request('/api/health');

    // Then
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(API_HEALTH_FILE);
    expect(HealthResponse.parse(JSON.parse(text) as unknown).status).toBe('ok');
  });
});

describe('static handler: methods and limits (AC-5)', () => {
  const targets = ['/', '/join/123456', '/assets/app-abc123.js'];
  const methods = ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
  const cases = methods.flatMap((method) => targets.map((target) => [method, target] as const));

  it.each(cases)('%s %s returns 404 not_found with no file content', async (method, target) => {
    // Given
    const init: RequestInit = method === 'OPTIONS' ? { method } : { method, body: 'small' };

    // When
    const res = await app.request(target, init);

    // Then
    expect(res.status).toBe(404);
    const text = await res.text();
    expectNotFoundJson(text);
    expect(text).not.toContain(INDEX);
    expect(text).not.toContain(ASSET);
  });

  it('POST /join/123456 with a body over 100 KB returns 413 payload_too_large', async () => {
    // Given
    const body = 'x'.repeat(102_401);

    // When
    const res = await app.request('/join/123456', { method: 'POST', body });

    // Then
    expect(res.status).toBe(413);
    expect(ApiError.parse(await res.json()).error.code).toBe('payload_too_large');
  });

  it('POST /api/unknown with a foreign Origin returns 403 origin_rejected', async () => {
    // Given
    const headers = { Origin: 'https://evil.example' };

    // When
    const res = await app.request('/api/unknown', { method: 'POST', headers, body: 'x' });

    // Then
    expect(res.status).toBe(403);
    expect(ApiError.parse(await res.json()).error.code).toBe('origin_rejected');
  });
});

// Every other traversal and dotfile input is covered once, over real HTTP, below. These two differ:
// the app falls back to index.html, while the HTTP server rejects them with 400 first.
describe('static handler: encoded dot segments through app.request (AC-6)', () => {
  it.each(['/%2e%2e/secret.txt', '/%2E%2E/secret.txt'])(
    'GET %s falls back to index.html without the sentinel',
    async (target) => {
      // Given
      // the shared fixture folder is served

      // When
      const res = await app.request(target);

      // Then
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toBe(INDEX);
      expect(text).not.toContain(SENTINEL);
    },
  );
});

describe('static handler over real HTTP (AC-1 to AC-7)', () => {
  let port: number;
  let sharedServer: ServerType | undefined;

  beforeAll(async () => {
    const started = await startOnFreePort({ STATIC_DIR: root });
    port = started.port;
    // Shared by this block, so the per-test cleanup must not close it.
    startedServers.splice(startedServers.indexOf(started.server), 1);
    sharedServer = started.server;
  });

  afterAll(async () => {
    if (sharedServer?.listening) await closeServer(sharedServer as Server);
  });

  it('GET / over HTTP serves index.html with Content-Length and the CSP header', async () => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await rawRequest(port, '/');

    // Then
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe(INDEX);
    expect(res.headers.get('content-length')).toBe(String(Buffer.byteLength(INDEX)));
    expect(res.headers.get('cache-control')).toBe(NO_CACHE);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('GET /api/health over HTTP still wins over STATIC_DIR/api/health', async () => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await rawRequest(port, '/api/health');

    // Then
    expect(res.status).toBe(200);
    expect(HealthResponse.parse(JSON.parse(res.body.toString()) as unknown).status).toBe('ok');
  });

  it('GET /api/unknown over HTTP returns 404 not_found, not index.html', async () => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await rawRequest(port, '/api/unknown');

    // Then
    expect(res.status).toBe(404);
    expectNotFoundJson(res.body);
  });

  const spaFallback = [
    '/../secret.txt',
    '/a/../../secret.txt',
    '/%252e%252e/secret.txt',
    '/CON',
    '/NUL',
  ];

  it.each(spaFallback)(
    'GET %s sent as a raw request target returns the SPA fallback and never the sentinel',
    async (target) => {
      // Given
      // the shared fixture folder is served

      // When
      const res = await rawRequest(port, target);

      // Then
      expect(res.status).toBe(200);
      expect(res.body.toString()).toBe(INDEX);
      expect(res.body.toString()).not.toContain(SENTINEL);
    },
  );

  // @hono/node-server rejects encoded dot segments itself (400, empty body) before the app runs.
  it.each(['/%2e%2e/secret.txt', '/%2E%2E/secret.txt'])(
    'GET %s sent as a raw request target is rejected with 400 and never returns the sentinel',
    async (target) => {
      // Given
      // the shared fixture folder is served

      // When
      const res = await rawRequest(port, target);

      // Then
      expect(res.status).toBe(400);
      expect(res.body.toString()).not.toContain(SENTINEL);
    },
  );

  const notFound = [
    '/assets/..%2F..%2Fsecret.txt',
    '/assets/..%2f..%2fsecret.txt',
    '/%2e%2e%2fsecret.txt',
    '/%2E%2E%2Fsecret.txt',
    '/..%5Csecret.txt',
    '/assets/..%5c..%5csecret.txt',
    '/index.html%00.png',
    '/C:/Windows/win.ini',
    '/index.html::$DATA',
    '/index.html%3A%3A%24DATA',
    '/%3A',
    '/%E0%A4%A',
    '/%',
    '/ENV~1',
    '/GIT~1/config',
    '/index.html.',
    '/index.html%20',
    '/assets/app-abc123.js.',
    '/assets/aux',
    '/.env',
    '/.git/config',
    '/%2eenv',
    '/%2egit/config',
    '/assets/.hidden.js',
  ];

  it.each(notFound)(
    'GET %s over HTTP returns 404 not_found without any file or sentinel content',
    async (target) => {
      // Given
      // the shared fixture folder is served

      // When
      const res = await rawRequest(port, target);

      // Then
      expect(res.status).toBe(404);
      expectNotFoundJson(res.body);
      const text = res.body.toString();
      for (const secret of [SENTINEL, DOT_ENV, DOT_GIT_CONFIG, INDEX]) {
        expect(text).not.toContain(secret);
      }
    },
  );

  it('HEAD /join/123456 over HTTP returns the headers and no body', async () => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await rawRequest(port, '/join/123456', 'HEAD');

    // Then
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(Buffer.byteLength(INDEX)));
    expect(res.body.byteLength).toBe(0);
  });

  it('POST /join/123456 over HTTP returns 404 not_found', async () => {
    // Given
    // the shared fixture folder is served

    // When
    const res = await rawRequest(port, '/join/123456', 'POST');

    // Then
    expect(res.status).toBe(404);
    expectNotFoundJson(res.body);
  });
});

describe('client_not_served startup check (AC-8)', () => {
  function clientNotServed(lines: LogLine[]): LogLine[] {
    return lines.filter((line) => line['msg'] === 'client_not_served');
  }

  async function expectApiUpAndClientNotServed(started: Started): Promise<void> {
    const health = await fetch(`http://${HOST}:${started.port}/api/health`);
    expect(health.status).toBe(200);
    for (const target of ['/', '/join/123456']) {
      const res = await fetch(`http://${HOST}:${started.port}${target}`);
      expect(res.status).toBe(404);
      expectNotFoundJson(await res.text());
    }
  }

  it.each([
    ['a folder that does not exist', () => path.join(tmp, 'nope')],
    ['a regular file', () => fileInsteadOfFolder],
  ])(
    'startServer with STATIC_DIR set to %s logs one warn line before server_started and keeps the API up',
    async (_name, target) => {
      // Given
      const staticDir = target();

      // When
      const started = await startOnFreePort({ STATIC_DIR: staticDir });

      // Then
      const warnings = clientNotServed(started.lines);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ level: 'warn', reason: 'missing' });
      expect(Object.keys(warnings[0] ?? {}).sort()).toEqual(['level', 'msg', 'reason', 'time']);
      expect(JSON.stringify(warnings[0])).not.toContain(path.basename(staticDir));
      const messages = started.lines.map((line) => line['msg']);
      expect(messages.indexOf('client_not_served')).toBeLessThan(
        messages.indexOf('server_started'),
      );
      await expectApiUpAndClientNotServed(started);
    },
  );

  // The default client folder cannot be injected without a production change, so this test follows
  // whether apps/web/dist exists and always asserts something instead of skipping.
  it('startServer with STATIC_DIR unset follows the default client folder (not_configured when it is absent)', async () => {
    // Given
    const defaultBuildExists = existsSync(DEFAULT_STATIC_DIR);

    // When
    const started = await startOnFreePort({ STATIC_DIR: undefined });

    // Then
    const warnings = clientNotServed(started.lines);
    if (defaultBuildExists) {
      expect(warnings).toHaveLength(0);
      const res = await fetch(`http://${HOST}:${started.port}/api/health`);
      expect(res.status).toBe(200);
      return;
    }
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: 'warn', reason: 'not_configured' });
    expect(Object.keys(warnings[0] ?? {}).sort()).toEqual(['level', 'msg', 'reason', 'time']);
    await expectApiUpAndClientNotServed(started);
  });

  it('startServer with an existing STATIC_DIR writes no client_not_served line and serves the client', async () => {
    // Given
    // the shared fixture folder exists

    // When
    const started = await startOnFreePort({ STATIC_DIR: root });
    const res = await fetch(`http://${HOST}:${started.port}/`);

    // Then
    expect(clientNotServed(started.lines)).toHaveLength(0);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX);
  });

  it.each([
    ['without a client', () => path.join(tmp, 'nope'), '/join/123456', 1],
    ['with a served client', () => root, '/assets/app-abc123.js', 0],
  ])(
    '100 static requests %s add only their request lines',
    async (_name, staticDir, target, warningsAtStart) => {
      // Given
      const started = await startOnFreePort({ STATIC_DIR: staticDir() });
      const before = started.lines.length;

      // When
      for (let batch = 0; batch < 5; batch += 1) {
        await Promise.all(
          Array.from({ length: 20 }, async () => {
            const res = await fetch(`http://${HOST}:${started.port}${target}`);
            await res.text();
          }),
        );
      }

      // Then
      const added = started.lines.slice(before);
      expect(added).toHaveLength(100);
      expect(new Set(added.map((line) => line['msg']))).toEqual(new Set(['request']));
      expect(clientNotServed(started.lines)).toHaveLength(warningsAtStart);
    },
  );

  it('startServer checks STATIC_DIR before listen is called and logs it before server_started', async () => {
    // Given
    const linesAtListen: string[][] = [];
    const originalListen = NetServer.prototype.listen;
    vi.spyOn(NetServer.prototype, 'listen').mockImplementation(function (
      this: NetServer,
      ...args: unknown[]
    ) {
      if (this instanceof Server) {
        linesAtListen.push(currentLines.map((line) => String(line['msg'])));
      }
      return Reflect.apply(originalListen, this, args) as NetServer;
    } as never);

    // When
    await startOnFreePort({ STATIC_DIR: path.join(tmp, 'nope') });

    // Then
    expect(linesAtListen.length).toBeGreaterThan(0);
    for (const messages of linesAtListen) {
      expect(messages).toEqual(['client_not_served']);
    }
  });

  describe('with a failing migration', () => {
    const BROKEN_MIGRATION = '0000_broken';

    function writeBrokenMigrations(): string {
      const folder = mkdtempSync(path.join(tmp, 'migrations-'));
      mkdirSync(path.join(folder, 'meta'));
      const entry = { idx: 0, version: '6', when: 1_700_000_000_000, tag: BROKEN_MIGRATION };
      writeFileSync(
        path.join(folder, 'meta', '_journal.json'),
        JSON.stringify({
          version: '7',
          dialect: 'sqlite',
          entries: [{ ...entry, breakpoints: true }],
        }),
      );
      writeFileSync(path.join(folder, `${BROKEN_MIGRATION}.sql`), 'THIS IS NOT SQL;');
      return folder;
    }

    it.each([
      ['a missing STATIC_DIR', () => path.join(tmp, 'nope')],
      ['a regular file as STATIC_DIR', () => fileInsteadOfFolder],
    ])(
      'startServer with %s rejects, closes the database and writes no client_not_served line',
      async (_name, target) => {
        // Given
        const port = await freePort();
        const lines: LogLine[] = [];
        const pragma = vi.spyOn(Database.prototype, 'pragma');
        const listen = vi.spyOn(NetServer.prototype, 'listen');

        // When
        const attempt = startServer({
          env: { PORT: String(port), HOST, DB_PATH: ':memory:', STATIC_DIR: target() },
          write: (line) => {
            lines.push(JSON.parse(line) as LogLine);
          },
          migrationsFolder: writeBrokenMigrations(),
        });

        // Then
        await expect(attempt).rejects.toMatchObject({ cause: { code: 'SQLITE_ERROR' } });
        expect(lines.filter((line) => line['msg'] === 'client_not_served')).toHaveLength(0);
        expect(lines.filter((line) => line['msg'] === 'server_started')).toHaveLength(0);
        expect(listen).not.toHaveBeenCalled();
        const connection = pragma.mock.contexts.at(-1) as Database.Database;
        expect(connection.open).toBe(false);
      },
    );
  });
});
