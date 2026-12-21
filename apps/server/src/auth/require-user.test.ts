import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@synapse/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createOutboxStore } from '../mail/outbox-transport.js';
import { createTestDatabase, createTestMail } from '../test-support.js';
import type { AuthGateway, SessionLookup } from './auth.js';
import { requireUser } from './require-user.js';

const ORIGIN = 'http://localhost:3300';

const found: SessionLookup = {
  user: { id: 'u1', email: 'ada@example.com', displayName: 'Ada', emailVerified: true },
  session: { id: 's1', userId: 'u1', expiresAt: new Date('2027-01-19T10:00:00.000Z') },
  headers: new Headers(),
};

function build(lookup: SessionLookup | null) {
  const logger = createLogger({ level: 'error', write: () => undefined });
  const config = loadConfig({ PUBLIC_ORIGIN: ORIGIN, STATIC_DIR: 'static-test' });
  const outbox = createOutboxStore();
  const getSession = vi.fn<AuthGateway['getSession']>(() => Promise.resolve(lookup));
  const handlerCalls = { count: 0 };
  const seen: { user?: unknown; session?: unknown } = {};
  const app = createApp({
    config,
    logger,
    db: createTestDatabase().db,
    mail: createTestMail(config, logger, outbox),
    outbox,
    auth: { handler: vi.fn(), getSession },
    registerRoutes: (instance) => {
      instance.get('/api/test-protected', requireUser({ getSession }), (c) => {
        handlerCalls.count += 1;
        seen.user = c.get('user');
        seen.session = c.get('session');
        return c.json({ ok: true });
      });
    },
  });
  return { app, getSession, handlerCalls, seen };
}

describe('requireUser', () => {
  it('runs the handler with the user and session on the context', async () => {
    const { app, handlerCalls, seen, getSession } = build(found);

    const response = await app.request('/api/test-protected', { headers: { Cookie: 'a=b' } });

    expect(response.status).toBe(200);
    expect(handlerCalls.count).toBe(1);
    expect(seen.user).toEqual(found.user);
    expect(seen.session).toEqual(found.session);
    expect((seen.session as { expiresAt: unknown }).expiresAt).toBeInstanceOf(Date);
    expect((getSession.mock.calls[0]?.[0] as Headers).get('cookie')).toBe('a=b');
  });

  it('answers 401 unauthenticated, never 403, and skips the handler without a session', async () => {
    const { app, handlerCalls } = build(null);

    const response = await app.request('/api/test-protected');

    expect(response.status).toBe(401);
    expect(ApiError.parse(await response.json())).toEqual({
      error: { code: 'unauthenticated', message: 'Authentication required.' },
    });
    expect(handlerCalls.count).toBe(0);
  });

  it('appends every refreshed cookie the library asked for to the response', async () => {
    const headers = new Headers();
    headers.append('Set-Cookie', 'synapse.session_token=new; Path=/');
    headers.append('Set-Cookie', 'other=1; Path=/');
    const { app } = build({ ...found, headers });

    const response = await app.request('/api/test-protected');

    expect(response.headers.getSetCookie()).toEqual([
      'synapse.session_token=new; Path=/',
      'other=1; Path=/',
    ]);
  });

  it('adds no cookie when the library has none', async () => {
    const { app } = build(found);

    const response = await app.request('/api/test-protected');

    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('lets a lookup failure through as an internal error', async () => {
    const { app, getSession } = build(found);
    getSession.mockRejectedValueOnce(new Error('db down'));

    const response = await app.request('/api/test-protected');

    expect(response.status).toBe(500);
  });
});
