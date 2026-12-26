import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ApiError, HealthResponse } from '@synapse/shared';
import { createApp, type App } from './app.js';
import { loadConfig } from './config.js';
import {
  ForbiddenError,
  NotFoundError,
  OriginRejectedError,
  PayloadTooLargeError,
  UnauthenticatedError,
  ValidationError,
} from './errors.js';
import { createLogger } from './logger.js';
import { createOutboxStore } from './mail/outbox-transport.js';
import { createTestDatabase, createTestMail } from './test-support.js';
import type { LogLevel } from './config.js';

const ORIGIN = 'http://localhost:3300';
const SECRET = 'tok-SECRET-1';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const packageVersion = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

interface Harness {
  app: App;
  lines: Record<string, unknown>[];
  handlerCalls: { count: number };
}

function createHarness(logLevel: LogLevel = 'info'): Harness {
  const lines: Record<string, unknown>[] = [];
  const handlerCalls = { count: 0 };
  const logger = createLogger({
    level: logLevel,
    write: (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  });
  const config = loadConfig({
    PUBLIC_ORIGIN: ORIGIN,
    LOG_LEVEL: logLevel,
    STATIC_DIR: 'static-test',
  });
  const outbox = createOutboxStore();
  const app = createApp({
    config,
    logger,
    db: createTestDatabase().db,
    mail: createTestMail(config, logger, outbox),
    outbox,
    registerRoutes: (instance) => {
      instance.all('/api/test-echo', async (c) => {
        handlerCalls.count += 1;
        const text = await c.req.text();
        return c.json({ length: text.length });
      });
      instance.get('/test-open', (c) => {
        handlerCalls.count += 1;
        return c.text('open');
      });
      instance.get('/api/test-throw/:kind', (c) => {
        const kind = c.req.param('kind');
        switch (kind) {
          case 'validation':
            throw new ValidationError([{ path: 'name', message: 'Required.' }]);
          case 'unauthenticated':
            throw new UnauthenticatedError();
          case 'forbidden':
            throw new ForbiddenError();
          case 'origin':
            throw new OriginRejectedError();
          case 'notfound':
            throw new NotFoundError();
          case 'toolarge':
            throw new PayloadTooLargeError();
          case 'plain':
            throw new Error(`SELECT * FROM users /srv/app/secret.ts ${SECRET}`);
          case 'string':
            throw `raw ${SECRET}`;
          default:
            return c.text('ok');
        }
      });
    },
  });
  return { app, lines, handlerCalls };
}

type ResponseCase = [string, (app: App) => Promise<Response>, number];
const responseCases: ResponseCase[] = [
  ['200', (app) => app.request('/api/health'), 200],
  ['403', (app) => app.request('/api/test-echo', { method: 'POST' }), 403],
  ['404', (app) => app.request('/nope'), 404],
  [
    '413',
    (app) =>
      post(app, '/api/test-echo', {
        body: 'x',
        headers: { Origin: ORIGIN, 'Content-Length': '102401' },
      }),
    413,
  ],
  ['500', (app) => app.request('/api/test-throw/plain'), 500],
];

const post = (app: App, path: string, init: RequestInit = {}): Promise<Response> =>
  app.request(path, { method: 'POST', headers: { Origin: ORIGIN }, ...init });

describe('GET /api/health', () => {
  it('GET /api/health returns 200 with status and package version', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await app.request('/api/health');

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const body: unknown = await response.json();
    expect(HealthResponse.safeParse(body).success).toBe(true);
    // Compared unparsed, so that an extra field fails too.
    expect(body).toEqual({ status: 'ok', version: packageVersion });
  });

  it('HEAD /api/health returns 200 with an empty body', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await app.request('/api/health', { method: 'HEAD' });

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it('POST /api/health with allowed origin returns 404 not_found', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await post(app, '/api/health');

    // Then
    expect(response.status).toBe(404);
    expect(ApiError.parse(await response.json()).error.code).toBe('not_found');
  });
});

describe('request id', () => {
  it.each(responseCases)(
    '%s response carries a generated X-Request-Id UUID',
    async (_name, send, status) => {
      // Given
      const { app } = createHarness();

      // When
      const response = await send(app);

      // Then
      expect(response.status).toBe(status);
      expect(response.headers.get('X-Request-Id')).toMatch(UUID_PATTERN);
    },
  );

  it.each(['abc_DEF-123', 'a'.repeat(64)])(
    'GET /api/health with safe X-Request-Id %s echoes it',
    async (id) => {
      // Given
      const { app } = createHarness();

      // When
      const response = await app.request('/api/health', { headers: { 'X-Request-Id': id } });

      // Then
      expect(response.headers.get('X-Request-Id')).toBe(id);
    },
  );

  it.each(['', 'a'.repeat(65), 'has space', 'semi;colon', 'quote"d', 'caf\u00e9'])(
    'GET /api/health with unsafe X-Request-Id %j replaces it with a UUID',
    async (id) => {
      // Given
      const { app } = createHarness();

      // When
      const response = await app.request('/api/health', { headers: { 'X-Request-Id': id } });

      // Then
      const returned = response.headers.get('X-Request-Id');
      expect(returned).not.toBe(id);
      expect(returned).toMatch(UUID_PATTERN);
    },
  );

  it('GET /api/health logs the same request id as the response header', async () => {
    // Given
    const { app, lines } = createHarness();

    // When
    const response = await app.request('/api/health', { headers: { 'X-Request-Id': 'req-1' } });

    // Then
    expect(response.headers.get('X-Request-Id')).toBe('req-1');
    expect(lines.find((line) => line['msg'] === 'request')?.['requestId']).toBe('req-1');
  });
});

describe('security headers', () => {
  const expected: Record<string, string> = {
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; img-src 'self' data:",
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };

  it.each(responseCases)(
    '%s response carries the exact security headers',
    async (_name, send, status) => {
      // Given
      const { app } = createHarness();

      // When
      const response = await send(app);

      // Then
      expect(response.status).toBe(status);
      for (const [name, value] of Object.entries(expected)) {
        expect(response.headers.get(name), name).toBe(value);
      }
      expect(response.headers.get('X-Powered-By')).toBeNull();
    },
  );
});

describe('request log', () => {
  it('POST /api/test-echo with query, cookie, authorization and body writes one request line without secrets', async () => {
    // Given
    const { app, lines } = createHarness();

    // When
    const response = await post(app, `/api/test-echo?token=${SECRET}`, {
      headers: {
        Origin: ORIGIN,
        Cookie: `session=${SECRET}`,
        Authorization: `Bearer ${SECRET}`,
      },
      body: JSON.stringify({ password: SECRET }),
    });

    // Then
    expect(response.status).toBe(200);
    const requestLines = lines.filter((line) => line['msg'] === 'request');
    expect(requestLines).toHaveLength(1);
    const line = requestLines[0]!;
    expect(line).toMatchObject({
      level: 'info',
      method: 'POST',
      path: '/api/test-echo',
      status: 200,
    });
    expect(line['requestId']).toBe(response.headers.get('X-Request-Id'));
    expect(line['durationMs']).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(lines)).not.toContain(SECRET);
  });

  it.each(responseCases.filter(([, , status]) => status !== 200))(
    'request line on %s response records the final status',
    async (_name, send, status) => {
      // Given
      const { app, lines } = createHarness();

      // When
      await send(app);

      // Then
      expect(lines.filter((line) => line['msg'] === 'request')).toMatchObject([{ status }]);
    },
  );

  it.each(['warn', 'error'] as const)(
    'GET /api/health at LOG_LEVEL %s writes no request line',
    async (level) => {
      // Given
      const { app, lines } = createHarness(level);

      // When
      await app.request('/api/health');

      // Then
      expect(lines.filter((line) => line['msg'] === 'request')).toHaveLength(0);
    },
  );

  it.each(['warn', 'error'] as const)(
    'GET /api/test-throw/plain at LOG_LEVEL %s writes no request line but still logs unhandled_error',
    async (level) => {
      // Given
      const { app, lines } = createHarness(level);

      // When
      const response = await app.request('/api/test-throw/plain');

      // Then
      expect(response.status).toBe(500);
      expect(lines.filter((line) => line['msg'] === 'request')).toHaveLength(0);
      expect(lines.filter((line) => line['msg'] === 'unhandled_error')).toHaveLength(1);
    },
  );
});

describe('origin check', () => {
  const rejectedCases: [string, Record<string, string>][] = [
    ['a missing origin', {}],
    ['a null origin', { Origin: 'null' }],
    ['a wrong host', { Origin: 'http://evil.example' }],
    ['a wrong port', { Origin: 'http://localhost:3301' }],
    ['a wrong scheme', { Origin: 'https://localhost:3300' }],
    ['a trailing slash', { Origin: `${ORIGIN}/` }],
  ];

  describe.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s /api/test-echo', (method) => {
    it.each(rejectedCases)('with %s returns 403 origin_rejected', async (_name, headers) => {
      // Given
      const { app, handlerCalls } = createHarness();

      // When
      const response = await app.request('/api/test-echo', { method, headers });

      // Then
      expect(response.status).toBe(403);
      expect(ApiError.parse(await response.json()).error.code).toBe('origin_rejected');
      expect(handlerCalls.count).toBe(0);
    });

    it('with the exact origin runs the handler and returns 200', async () => {
      // Given
      const { app, handlerCalls } = createHarness();

      // When
      const response = await app.request('/api/test-echo', {
        method,
        headers: { Origin: ORIGIN },
      });

      // Then
      expect(response.status).toBe(200);
      expect(handlerCalls.count).toBe(1);
    });
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])(
    '%s /api/test-echo with a foreign origin is not checked',
    async (method) => {
      // Given
      const { app, handlerCalls } = createHarness();

      // When
      const response = await app.request('/api/test-echo', {
        method,
        headers: { Origin: 'http://evil.example' },
      });

      // Then
      expect(response.status).toBe(200);
      expect(handlerCalls.count).toBe(1);
    },
  );

  it('POST /test-open with a foreign origin is not checked and returns 404', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await app.request('/test-open', {
      method: 'POST',
      headers: { Origin: 'http://evil.example' },
    });

    // Then
    expect(response.status).toBe(404);
    expect(ApiError.parse(await response.json()).error.code).toBe('not_found');
  });
});

describe('body limit', () => {
  it('POST /api/test-echo with 102400 bytes reads the whole body and returns 200', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await post(app, '/api/test-echo', { body: 'x'.repeat(102_400) });

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ length: 102_400 });
  });

  it('POST /api/test-echo with 102401 bytes returns 413 payload_too_large', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await post(app, '/api/test-echo', { body: 'x'.repeat(102_401) });

    // Then
    expect(response.status).toBe(413);
    expect(ApiError.parse(await response.json()).error.code).toBe('payload_too_large');
  });

  it('POST /api/nope with Content-Length 102401 returns 413 before routing', async () => {
    // Given
    const { app, handlerCalls } = createHarness();

    // When
    const response = await post(app, '/api/nope', {
      body: 'x',
      headers: { Origin: ORIGIN, 'Content-Length': '102401' },
    });

    // Then
    expect(response.status).toBe(413);
    expect(ApiError.parse(await response.json()).error.code).toBe('payload_too_large');
    expect(handlerCalls.count).toBe(0);
  });

  const chunkedBody = (sizes: number[]): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const size of sizes) controller.enqueue(new TextEncoder().encode('x'.repeat(size)));
        controller.close();
      },
    });

  it('POST /api/test-echo with a chunked 102401 byte body returns 413 payload_too_large', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await post(app, '/api/test-echo', {
      body: chunkedBody([51_200, 51_200, 1]),
      duplex: 'half',
    } as RequestInit);

    // Then
    expect(response.status).toBe(413);
    expect(ApiError.parse(await response.json()).error.code).toBe('payload_too_large');
  });

  it('POST /api/test-echo with a chunked 102400 byte body returns 200', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await post(app, '/api/test-echo', {
      body: chunkedBody([51_200, 51_200]),
      duplex: 'half',
    } as RequestInit);

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ length: 102_400 });
  });

  it('POST /api/test-echo with an over-limit body from a foreign origin returns 403 before the route runs', async () => {
    // Given
    const { app, handlerCalls } = createHarness();

    // When
    const response = await app.request('/api/test-echo', {
      method: 'POST',
      headers: { Origin: 'http://evil.example' },
      body: 'x'.repeat(102_401),
    });

    // Then
    expect(response.status).toBe(403);
    expect(ApiError.parse(await response.json()).error.code).toBe('origin_rejected');
    expect(handlerCalls.count).toBe(0);
  });
});

describe('unknown routes', () => {
  it.each(['/api', '/api/nope', '/', '/some/page'])(
    'GET %s returns 404 not_found',
    async (path) => {
      // Given
      const { app } = createHarness();

      // When
      const response = await app.request(path);

      // Then
      expect(response.status).toBe(404);
      expect(ApiError.parse(await response.json())).toEqual({
        error: { code: 'not_found', message: 'Not found.' },
      });
    },
  );
});

describe('error mapping', () => {
  it.each([
    ['validation', 400, 'validation_failed', 'Request is invalid.'],
    ['unauthenticated', 401, 'unauthenticated', 'Authentication required.'],
    ['forbidden', 403, 'forbidden', 'Forbidden.'],
    ['origin', 403, 'origin_rejected', 'Origin not allowed.'],
    ['notfound', 404, 'not_found', 'Not found.'],
    ['toolarge', 413, 'payload_too_large', 'Payload too large.'],
  ])(
    'GET /api/test-throw/%s returns %i with code %s and fixed message',
    async (kind, status, code, message) => {
      // Given
      const { app, lines } = createHarness();

      // When
      const response = await app.request(`/api/test-throw/${kind}`);

      // Then
      expect(response.status).toBe(status);
      expect(response.headers.get('content-type')).toContain('application/json');
      const body = ApiError.parse(await response.json());
      expect(body.error.code).toBe(code);
      expect(body.error.message).toBe(message);
      expect(lines.filter((line) => line['msg'] === 'unhandled_error')).toHaveLength(0);
    },
  );

  it('GET /api/test-throw/validation returns the field details', async () => {
    // Given
    const { app } = createHarness();

    // When
    const response = await app.request('/api/test-throw/validation');

    // Then
    expect(ApiError.parse(await response.json()).error.details).toEqual([
      { path: 'name', message: 'Required.' },
    ]);
  });

  it.each(['unauthenticated', 'forbidden', 'origin', 'notfound', 'toolarge'])(
    'GET /api/test-throw/%s returns no details',
    async (kind) => {
      // Given
      const { app } = createHarness();

      // When
      const response = await app.request(`/api/test-throw/${kind}`);

      // Then
      expect(ApiError.parse(await response.json()).error.details).toBeUndefined();
    },
  );

  describe.each(['plain', 'string'])('GET /api/test-throw/%s (unexpected throw)', (kind) => {
    it('returns a generic 500 without leaking internals', async () => {
      // Given
      const { app } = createHarness();

      // When
      const response = await app.request(`/api/test-throw/${kind}`);

      // Then
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        error: { code: 'internal_error', message: 'An unexpected error occurred.' },
      });
      for (const leak of ['SELECT', 'secret.ts', SECRET, 'stack', 'at ']) {
        expect(text).not.toContain(leak);
      }
    });

    it('logs one unhandled_error line carrying the request id', async () => {
      // Given
      const { app, lines } = createHarness();

      // When
      const response = await app.request(`/api/test-throw/${kind}`);

      // Then
      const logged = lines.filter((line) => line['msg'] === 'unhandled_error');
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({
        level: 'error',
        requestId: response.headers.get('X-Request-Id'),
      });
    });
  });

  it('GET /api/test-throw/plain logs the error name, message and stack', async () => {
    // Given
    const { app, lines } = createHarness();

    // When
    await app.request('/api/test-throw/plain');

    // Then
    const logged = lines.find((line) => line['msg'] === 'unhandled_error');
    const error = logged?.['error'] as Record<string, unknown>;
    expect(error['name']).toBe('Error');
    expect(typeof error['message']).toBe('string');
    expect(typeof error['stack']).toBe('string');
  });

  it('GET /api/test-throw/string logs only the type of the thrown value', async () => {
    // Given
    const { app, lines } = createHarness();

    // When
    await app.request('/api/test-throw/string');

    // Then
    const logged = lines.find((line) => line['msg'] === 'unhandled_error');
    expect(logged?.['error']).toEqual({ name: 'NonError', type: 'string' });
    expect(JSON.stringify(lines)).not.toContain(SECRET);
  });
});
