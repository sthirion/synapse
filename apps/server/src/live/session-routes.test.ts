import type { WorkspaceRole } from '@synapse/shared';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { mapError } from '../errors.js';
import { createLogger } from '../logger.js';
import type { AppEnv } from '../middleware.js';
import { ADA, AT, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { registerSessionRoutes } from './session-routes.js';
import { createLiveFixture } from './live-test-support.js';

function setup(role: WorkspaceRole = 'editor') {
  const f = createLiveFixture();
  const lines: string[] = [];
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    const mapped = mapError(error);
    return c.json(mapped.body, mapped.status);
  });
  app.use('*', async (c, next) => {
    c.set('requestId', 'r1');
    c.set('user', { id: ADA, email: 'a@example.com', displayName: 'Ada', emailVerified: true });
    c.set('workspaceLookup', {
      findMembership: () => ({
        id: WORKSPACE_ID,
        name: 'Team',
        kind: 'organization' as const,
        ownerUserId: ADA,
        role,
        createdAt: new Date(AT),
      }),
    });
    await next();
  });
  registerSessionRoutes(app, {
    service: f.sessions,
    logger: createLogger({ level: 'debug', write: (line) => lines.push(line) }),
  });
  const post = (path: string, body = '{}') => app.request(path, { method: 'POST', body });
  const presentationId = f.addPresentation();
  const start = (body?: string) => post(`/presentations/${presentationId}/sessions`, body);
  const startedId = async () =>
    ((await (await start()).json()) as { session: { id: string } }).session.id;
  return { app, lines, post, start, startedId };
}

const events = (lines: string[]) => lines.map((line) => (JSON.parse(line) as { msg: string }).msg);

describe('session routes', () => {
  it('starts with 201 and no-store, and logs ids only', async () => {
    const { start, lines } = setup();

    const response = await start();

    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(events(lines)).toEqual(['session_started']);
    expect(lines.join('')).not.toContain('Team quiz');
    expect(lines.join('')).not.toContain('000001');
  });

  it('refuses a viewer before reading the body', async () => {
    const { start } = setup('viewer');

    expect((await start('nonsense')).status).toBe(403);
  });

  it.each(['', '[]', 'null', '{"a":1}'])('refuses the start body %j', async (body) => {
    const { start } = setup();

    expect((await start(body)).status).toBe(400);
  });

  it.each(['', '?status=ended', '?status=active&page=2'])(
    'refuses the list query "%s"',
    async (query) => {
      const { app } = setup();

      expect((await app.request(`/sessions${query}`)).status).toBe(400);
    },
  );

  it('lets a viewer list, with no-store', async () => {
    const { app } = setup('viewer');

    const response = await app.request('/sessions?status=active');

    expect(await response.json()).toEqual({ sessions: [] });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('reads a session with no-store', async () => {
    const { app, startedId } = setup();

    const response = await app.request(`/sessions/${await startedId()}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it.each(['end', 'display-link'])(
    'validates the body of %s before the session',
    async (action) => {
      const { post } = setup();

      expect((await post(`/sessions/unknown/${action}`, '{"a":1}')).status).toBe(400);
      expect((await post(`/sessions/unknown/${action}`)).status).toBe(404);
    },
  );

  it('logs the end once, and not for a repeated end', async () => {
    const { post, lines, startedId } = setup();
    const id = await startedId();

    await post(`/sessions/${id}/end`);
    const again = await post(`/sessions/${id}/end`);

    expect(again.status).toBe(200);
    expect(again.headers.get('Cache-Control')).toBe('no-store');
    expect(events(lines)).toEqual(['session_started', 'session_ended']);
  });

  it('answers a display link without logging the token', async () => {
    const { post, lines, startedId } = setup();

    const response = await post(`/sessions/${await startedId()}/display-link`);

    const { url } = (await response.json()) as { url: string };
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(events(lines)).toContain('display_link_created');
    expect(lines.join('')).not.toContain(url.slice('/display/'.length));
  });
});
