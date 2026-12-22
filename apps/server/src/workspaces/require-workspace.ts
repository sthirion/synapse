import { can, type WorkspaceAction } from '@synapse/shared';
import type { MiddlewareHandler } from 'hono';
import { ForbiddenError, WorkspaceNotFoundError } from '../errors.js';
import type { AppEnv } from '../middleware.js';

export const WORKSPACE_ID_PARAM = 'workspaceId';

/**
 * Guards one route of the workspace sub-router with one action. Runs after `requireUser`: loads the
 * workspace and the caller's membership in one lookup, answers `404 workspace_not_found` for a
 * non-member, an unknown or a malformed id alike, then `403 forbidden` when `can()` refuses the
 * action, and otherwise sets `workspace` and `role` for the handler. Nothing is cached in the
 * session, so a role change applies on the next request.
 */
export function requireWorkspace(action: WorkspaceAction): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const membership = c
      .get('workspaceLookup')
      .findMembership(c.req.param(WORKSPACE_ID_PARAM) ?? '', c.get('user').id);
    if (!membership) throw new WorkspaceNotFoundError();
    if (!can(membership.role, action, membership.kind)) throw new ForbiddenError();
    c.set('workspace', {
      id: membership.id,
      name: membership.name,
      kind: membership.kind,
      ownerUserId: membership.ownerUserId,
    });
    c.set('role', membership.role);
    await next();
  };
}
