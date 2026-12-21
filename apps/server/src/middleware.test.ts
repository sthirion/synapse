import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Logger } from './logger.js';
import {
  isApiPath,
  isSafeRequestId,
  originCheck,
  requestId,
  requestLog,
  resolveRequestId,
  type AppEnv,
} from './middleware.js';

describe('isSafeRequestId', () => {
  it.each(['abc-123_X', 'a', 'a'.repeat(64)])('accepts %s', (id) => {
    expect(isSafeRequestId(id)).toBe(true);
  });

  it.each(['', 'a b', '<script>', 'a;b', 'a'.repeat(65), null, undefined])('rejects %s', (id) => {
    expect(isSafeRequestId(id)).toBe(false);
  });
});

describe('resolveRequestId', () => {
  it('echoes a safe id', () => {
    expect(resolveRequestId('abc-123_X')).toBe('abc-123_X');
  });

  it('generates a UUID for an unsafe or missing id', () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(resolveRequestId('a b')).toMatch(uuid);
    expect(resolveRequestId(undefined)).toMatch(uuid);
    expect(resolveRequestId(null)).toMatch(uuid);
  });
});

describe('isApiPath', () => {
  it.each(['/api', '/api/', '/api/health'])('treats %s as an API path', (path) => {
    expect(isApiPath(path)).toBe(true);
  });

  it.each(['/apiary', '/not-api', '/', '/x/api'])('does not treat %s as an API path', (path) => {
    expect(isApiPath(path)).toBe(false);
  });
});

describe('requestLog', () => {
  const loggedPath = async (requestPath: string): Promise<unknown> => {
    const entries: Array<Record<string, unknown>> = [];
    const logger: Logger = {
      debug: () => undefined,
      info: (_msg, fields) => void entries.push(fields ?? {}),
      warn: () => undefined,
      error: () => undefined,
    };
    const app = new Hono<AppEnv>();
    app.use(requestId());
    app.use(requestLog(logger));
    app.all('*', (c) => c.text('ok'));
    await app.request(requestPath);
    return entries[0]?.path;
  };

  it('logs the reset link route pattern, never the token', async () => {
    const path = await loggedPath('/api/auth/reset-password/secret-token-value');
    expect(path).toBe('/api/auth/reset-password/:token');
  });

  it.each(['/api/health', '/api/auth/reset-password', '/api/auth/reset-password/a/b'])(
    'logs %s unchanged',
    async (requestPath) => {
      expect(await loggedPath(requestPath)).toBe(requestPath);
    },
  );
});

describe('originCheck', () => {
  const origin = 'http://localhost:3300';
  const buildApp = () => {
    const app = new Hono();
    app.use(originCheck(origin));
    app.onError((error, c) => c.json({ code: error.name }, 403));
    app.all('*', (c) => c.text('reached'));
    return app;
  };

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('passes %s with the exact origin', async (method) => {
    const response = await buildApp().request('/api/x', { method, headers: { Origin: origin } });
    expect(response.status).toBe(200);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'rejects %s with a missing origin',
    async (method) => {
      const response = await buildApp().request('/api/x', { method });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ code: 'OriginRejectedError' });
    },
  );

  it.each(['null', 'http://localhost:3301', 'https://localhost:3300', `${origin}/`])(
    'rejects POST with origin %s',
    async (value) => {
      const response = await buildApp().request('/api/x', {
        method: 'POST',
        headers: { Origin: value },
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ code: 'OriginRejectedError' });
    },
  );

  it.each(['GET', 'HEAD', 'OPTIONS'])('does not check %s', async (method) => {
    const response = await buildApp().request('/api/x', {
      method,
      headers: { Origin: 'http://evil.example' },
    });
    expect(response.status).toBe(200);
  });

  it('does not check non-API paths', async () => {
    const response = await buildApp().request('/not-api', { method: 'POST' });
    expect(response.status).toBe(200);
  });
});
