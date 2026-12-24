import {
  emptyRequest,
  listSessionsQuery,
  type DisplayLinkResponse,
  type SessionListResponse,
  type SessionResponse,
} from '@synapse/shared';
import type { Context } from 'hono';
import { ValidationError, toDetails } from '../errors.js';
import type { Logger } from '../logger.js';
import type { AppEnv } from '../middleware.js';
import { parseJsonBody } from '../workspaces/parse-body.js';
import { requireWorkspace } from '../workspaces/require-workspace.js';
import type { WorkspaceRouter } from '../workspaces/workspace-sub-routes.js';
import type { SessionService } from './session-service.js';

export interface SessionRoutesOptions {
  service: SessionService;
  logger: Logger;
}

/** The host routes of a session; `Cache-Control` is set on successful answers only. */
export function registerSessionRoutes(
  router: WorkspaceRouter,
  { service, logger }: SessionRoutesOptions,
): void {
  const ids = (c: Context<AppEnv>, sessionId: string) => ({
    requestId: c.get('requestId'),
    userId: c.get('user').id,
    workspaceId: c.get('workspace').id,
    sessionId,
  });

  router.post(
    '/presentations/:presentationId/sessions',
    requireWorkspace('session.run'),
    async (c) => {
      await parseJsonBody(c, emptyRequest);
      const session = service.start(
        c.get('workspace').id,
        c.get('user').id,
        c.req.param('presentationId'),
      );
      logger.info('session_started', ids(c, session.id));
      c.header('Cache-Control', 'no-store');
      const body: SessionResponse = { session };
      return c.json(body, 201);
    },
  );

  router.get('/sessions', requireWorkspace('workspace.view'), (c) => {
    const query = listSessionsQuery.safeParse(c.req.query());
    if (!query.success) throw new ValidationError(toDetails(query.error));
    const body: SessionListResponse = { sessions: service.listActive(c.get('workspace').id) };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.get('/sessions/:sessionId', requireWorkspace('session.run'), (c) => {
    const body: SessionResponse = {
      session: service.get(c.get('workspace').id, c.get('user').id, c.req.param('sessionId')),
    };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.post('/sessions/:sessionId/end', requireWorkspace('session.run'), async (c) => {
    await parseJsonBody(c, emptyRequest);
    const { session, ended } = service.end(
      c.get('workspace').id,
      c.get('user').id,
      c.req.param('sessionId'),
    );
    if (ended) logger.info('session_ended', ids(c, session.id));
    c.header('Cache-Control', 'no-store');
    const body: SessionResponse = { session };
    return c.json(body);
  });

  router.post('/sessions/:sessionId/display-link', requireWorkspace('session.run'), async (c) => {
    await parseJsonBody(c, emptyRequest);
    const sessionId = c.req.param('sessionId');
    const url = service.createDisplayLink(c.get('workspace').id, c.get('user').id, sessionId);
    logger.info('display_link_created', ids(c, sessionId));
    c.header('Cache-Control', 'no-store');
    const body: DisplayLinkResponse = { url };
    return c.json(body);
  });
}
