import {
  createWorkspaceRequest,
  type WorkspaceListResponse,
  type WorkspaceResponse,
} from '@synapse/shared';
import type { App } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import { requireUser } from '../auth/require-user.js';
import { RateLimitedError } from '../errors.js';
import type { Logger } from '../logger.js';
import { parseJsonBody } from './parse-body.js';
import type { CreateWorkspaceLimiter } from './limits.js';
import type { WorkspaceService } from './workspace-service.js';

export const WORKSPACES_PATH = '/api/workspaces';
export const DELETION_CHECK_PATH = '/api/me/deletion-check';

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

  // Read-only: it never creates the personal workspace.
  app.get(
    DELETION_CHECK_PATH,
    async (c, next) => {
      c.header('Cache-Control', 'no-store');
      await next();
    },
    requireUser(auth),
    (c) => c.json(service.deletionCheck(c.get('user').id)),
  );

  app.post(WORKSPACES_PATH, requireUser(auth), async (c) => {
    const { name } = await parseJsonBody(c, createWorkspaceRequest);

    const userId = c.get('user').id;
    // After validation, so a refused request never counts toward the limit.
    const attempt = createLimiter?.tryConsume(userId);
    if (attempt && !attempt.allowed) {
      logger.info('workspace_create_limited', { requestId: c.get('requestId'), userId });
      throw new RateLimitedError(attempt.retryAfterSeconds);
    }
    const workspace = service.create(userId, name);
    logger.info('workspace_created', {
      requestId: c.get('requestId'),
      userId,
      workspaceId: workspace.id,
    });
    const body: WorkspaceResponse = { workspace };
    return c.json(body, 201);
  });
}
