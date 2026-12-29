import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Logger } from './logger.js';
import {
  MAX_BODY_BYTES,
  isApiPath,
  isImageUpload,
  isSafeRequestId,
  limitBody,
  loggablePath,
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

  it.each(['/api/auth/reset-password/secret-token-value/', '/api/auth/reset-password/a/b'])(
    'logs the route pattern for the mangled link %s',
    async (requestPath) => {
      expect(await loggedPath(requestPath)).toBe('/api/auth/reset-password/:token');
    },
  );

  it.each(['/api/health', '/api/auth/reset-password'])('logs %s unchanged', async (requestPath) => {
    expect(await loggedPath(requestPath)).toBe(requestPath);
  });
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

describe('loggablePath', () => {
  const token = 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c';

  it.each([
    [`/invite/${token}`, '/invite/:token'],
    [`/invite/${token}/x`, '/invite/:token'],
    ['/invite/', '/invite/:token'],
    [`/api/invitations/${token}`, '/api/invitations/:token'],
    [`/api/invitations/${token}/x`, '/api/invitations/:token'],
    ['/api/invitations/accept/x', '/api/invitations/:token'],
    ['/api/auth/reset-password/tok3n', '/api/auth/reset-password/:token'],
    ['/api/live/codes/048291', '/api/live/codes/:code'],
    ['/api/live/codes/048/291', '/api/live/codes/:code'],
    ['/j/048291', '/j/:code'],
    ['/j/048/291', '/j/:code'],
    [`/display/${token}`, '/display/:token'],
    [`/display/${token}/x`, '/display/:token'],
  ])('logs %s as %s', (path, logged) => {
    expect(loggablePath(path)).toBe(logged);
  });

  it.each([
    '/invite',
    '/invited/x',
    '/api/invitations',
    '/api/invitations/accept',
    '/api/invitations/decline',
    '/api/workspaces/6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b/invitations',
    '/api/workspaces/6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b/invitations/abc/resend',
    '/api/health',
    '/api/auth/reset-password',
    '/api/live/join',
    '/api/live/display',
    '/join',
  ])('leaves %s as it is', (path) => {
    expect(loggablePath(path)).toBe(path);
  });
});

describe('isImageUpload', () => {
  it('is true for POST to exactly /api/workspaces/<id>/images', () => {
    expect(isImageUpload('POST', '/api/workspaces/abc-123/images')).toBe(true);
  });

  it.each([
    ['GET', '/api/workspaces/abc/images'],
    ['PUT', '/api/workspaces/abc/images'],
    ['POST', '/api/workspaces/abc/images/'],
    ['POST', '/api/workspaces/abc/images/extra'],
    ['POST', '/api/workspaces/abc/presentations'],
    ['POST', '/api/workspaces//images'],
    ['POST', '/api/workspaces/a/b/images'],
    ['POST', '/x/api/workspaces/abc/images'],
    ['POST', '/api/workspaces/abc/images?x=1'],
  ])('is false for %s %s', (method, path) => {
    expect(isImageUpload(method, path)).toBe(false);
  });
});

describe('limitBody', () => {
  const build = () => {
    const app = new Hono<AppEnv>();
    app.use(limitBody());
    app.onError((error, c) => c.text(error.constructor.name, 413));
    app.post('/api/workspaces/:id/images', async (c) =>
      c.text(String((await c.req.text()).length)),
    );
    app.post('/api/workspaces/:id/other', async (c) => c.text(String((await c.req.text()).length)));
    return app;
  };
  const post = (path: string, size: number) =>
    build().request(path, { method: 'POST', body: 'x'.repeat(size) });

  it('refuses a body over 102,400 bytes on another path', async () => {
    expect((await post('/api/workspaces/w/other', MAX_BODY_BYTES + 1)).status).toBe(413);
  });

  it('accepts exactly 102,400 bytes on another path', async () => {
    expect((await post('/api/workspaces/w/other', MAX_BODY_BYTES)).status).toBe(200);
  });

  it('skips the limit for the upload route', async () => {
    expect((await post('/api/workspaces/w/images', MAX_BODY_BYTES + 1)).status).toBe(200);
  });
});
