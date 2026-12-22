import {
  createWorkspaceRequest,
  type WorkspaceListResponse,
  type WorkspaceResponse,
} from '@synapse/shared';
import type { App } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import { requireUser } from '../auth/require-user.js';
import { RateLimitedError, ValidationError, toDetails } from '../errors.js';
import type { Logger } from '../logger.js';
import type { CreateWorkspaceLimiter } from './limits.js';
import type { WorkspaceService } from './workspace-service.js';

export const WORKSPACES_PATH = '/api/workspaces';

export interface WorkspaceRoutesOptions {
  auth: Pick<AuthGateway, 'getSession'>;
  service: WorkspaceService;
  logger: Logger;
  /** Absent means no limit (test seam). */
  createLimiter?: CreateWorkspaceLimiter | undefined;
}

export function registerWorkspaceRoutes(
  app: App,
  { auth, service, logger, createLimiter }: WorkspaceRoutesOptions,
): void {
  app.get(
    WORKSPACES_PATH,
    async (c, next) => {
      c.header('Cache-Control', 'no-store');
      await next();
    },
    requireUser(auth),
    (c) => {
      const body: WorkspaceListResponse = { workspaces: service.listForUser(c.get('user').id) };
      return c.json(body);
    },
  );

  app.post(WORKSPACES_PATH, requireUser(auth), async (c) => {
    let json: unknown;
    try {
      json = JSON.parse(await c.req.text());
    } catch {
      throw new ValidationError([{ path: '', message: 'Body must be valid JSON.' }]);
    }
    const parsed = createWorkspaceRequest.safeParse(json);
    if (!parsed.success) throw new ValidationError(toDetails(parsed.error));

    const userId = c.get('user').id;
    // After validation, so a refused request never counts toward the limit.
    const attempt = createLimiter?.tryConsume(userId);
    if (attempt && !attempt.allowed) {
      logger.info('workspace_create_limited', { requestId: c.get('requestId'), userId });
      throw new RateLimitedError(attempt.retryAfterSeconds);
    }
    const workspace = service.create(userId, parsed.data.name);
    logger.info('workspace_created', {
      requestId: c.get('requestId'),
      userId,
      workspaceId: workspace.id,
    });
    const body: WorkspaceResponse = { workspace };
    return c.json(body, 201);
  });
}
