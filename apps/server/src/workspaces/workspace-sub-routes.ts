import {
  changeRoleRequest,
  deleteWorkspaceRequest,
  renameWorkspaceRequest,
  transferOwnershipRequest,
  type MemberListResponse,
  type MemberResponse,
  type WorkspaceResponse,
} from '@synapse/shared';
import { Hono } from 'hono';
import type { AuthGateway } from '../auth/auth.js';
import { requireUser } from '../auth/require-user.js';
import type { Logger } from '../logger.js';
import type { AppEnv } from '../middleware.js';
import { parseJsonBody } from './parse-body.js';
import { requireWorkspace } from './require-workspace.js';
import type { WorkspaceRepository } from './workspace-repository.js';
import type { WorkspaceService } from './workspace-service.js';

/** Every route with a `:workspaceId` lives on this router, mounted at `WORKSPACE_PATH`. */
export type WorkspaceRouter = Hono<AppEnv>;

export const WORKSPACE_PATH = '/api/workspaces/:workspaceId';

export interface WorkspaceSubRoutesOptions {
  auth: Pick<AuthGateway, 'getSession'>;
  repository: Pick<WorkspaceRepository, 'findMembership'>;
  service: WorkspaceService;
  logger: Logger;
}

/**
 * Creates the sub-router with its middleware: `requireUser`, then the membership lookup the guard
 * uses. It sets no `onError`, so errors reach the app's handler and logging unchanged.
 */
export function createWorkspaceRouter({
  auth,
  repository,
}: Pick<WorkspaceSubRoutesOptions, 'auth' | 'repository'>): WorkspaceRouter {
  const router = new Hono<AppEnv>();
  router.use('*', requireUser(auth));
  router.use('*', async (c, next) => {
    c.set('workspaceLookup', repository);
    await next();
  });
  return router;
}

/** Adds the workspace management and member routes; each declares one action. */
export function registerWorkspaceSubRoutes(
  router: WorkspaceRouter,
  { service, logger }: Pick<WorkspaceSubRoutesOptions, 'service' | 'logger'>,
): void {
  router.get('/', requireWorkspace('workspace.view'), (c) => {
    c.header('Cache-Control', 'no-store');
    const body: WorkspaceResponse = {
      workspace: service.get(c.get('user').id, c.get('workspace').id),
    };
    return c.json(body);
  });

  router.patch('/', requireWorkspace('workspace.rename'), async (c) => {
    const { name } = await parseJsonBody(c, renameWorkspaceRequest);
    const userId = c.get('user').id;
    const workspaceId = c.get('workspace').id;
    const body: WorkspaceResponse = { workspace: service.rename(userId, workspaceId, name) };
    logger.info('workspace_renamed', { requestId: c.get('requestId'), userId, workspaceId });
    return c.json(body);
  });

  router.delete('/', requireWorkspace('workspace.delete'), async (c) => {
    const { confirmName } = await parseJsonBody(c, deleteWorkspaceRequest);
    service.remove(c.get('workspace'), confirmName);
    logger.info('workspace_deleted', {
      requestId: c.get('requestId'),
      userId: c.get('user').id,
      workspaceId: c.get('workspace').id,
    });
    return c.body(null, 204);
  });

  // Declares `workspace.view` so the owner gets 409 owner_cannot_leave, not 403; the service
  // applies the personal and owner rules.
  router.post('/leave', requireWorkspace('workspace.view'), (c) => {
    const userId = c.get('user').id;
    service.leave(c.get('workspace'), userId, c.get('role'));
    logger.info('workspace_left', {
      requestId: c.get('requestId'),
      userId,
      workspaceId: c.get('workspace').id,
    });
    return c.body(null, 204);
  });

  router.post('/transfer', requireWorkspace('workspace.transfer'), async (c) => {
    const { userId: targetUserId } = await parseJsonBody(c, transferOwnershipRequest);
    const userId = c.get('user').id;
    const workspace = service.transfer(c.get('workspace'), userId, targetUserId);
    logger.info('workspace_transferred', {
      requestId: c.get('requestId'),
      userId,
      workspaceId: workspace.id,
      targetUserId,
    });
    const body: WorkspaceResponse = { workspace };
    return c.json(body);
  });

  router.get('/members', requireWorkspace('members.view'), (c) => {
    c.header('Cache-Control', 'no-store');
    const body: MemberListResponse = { members: service.listMembers(c.get('workspace').id) };
    return c.json(body);
  });

  router.patch('/members/:userId', requireWorkspace('members.manage'), async (c) => {
    const { role } = await parseJsonBody(c, changeRoleRequest);
    const userId = c.get('user').id;
    const member = service.changeRole(c.get('workspace'), userId, c.req.param('userId'), role);
    logger.info('member_role_changed', {
      requestId: c.get('requestId'),
      userId,
      workspaceId: c.get('workspace').id,
      targetUserId: member.userId,
    });
    const body: MemberResponse = { member };
    return c.json(body);
  });

  router.delete('/members/:userId', requireWorkspace('members.manage'), (c) => {
    const userId = c.get('user').id;
    const targetUserId = service.removeMember(c.get('workspace'), userId, c.req.param('userId'));
    logger.info('member_removed', {
      requestId: c.get('requestId'),
      userId,
      workspaceId: c.get('workspace').id,
      targetUserId,
    });
    return c.body(null, 204);
  });
}
