import {
  acceptInvitationRequest,
  declineInvitationRequest,
  inviteMemberRequest,
  type AcceptInvitationResponse,
  type InvitationListResponse,
  type InvitationResponse,
} from '@synapse/shared';
import type { Context, MiddlewareHandler } from 'hono';
import type { App } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import { requireUser } from '../auth/require-user.js';
import { RateLimitedError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { AppEnv } from '../middleware.js';
import { clientIpKey, type InvitationIpLimiter } from './invitation-limits.js';
import type { InvitationService } from './invitation-service.js';
import { parseJsonBody } from './parse-body.js';
import { requireWorkspace } from './require-workspace.js';
import type { WorkspaceRouter } from './workspace-sub-routes.js';

export const INVITATIONS_PATH = '/invitations';
export const PUBLIC_INVITATIONS_PATH = '/api/invitations';

export interface InvitationRoutesOptions {
  service: InvitationService;
  logger: Logger;
}

const caller = (c: Context<AppEnv>) => ({
  id: c.get('user').id,
  displayName: c.get('user').displayName,
});

/**
 * The four workspace routes, registered on the sub-router before it is mounted; each declares
 * `members.manage`, so the guard answers 404 and 403 before the body is read.
 */
export function registerInvitationRoutes(
  router: WorkspaceRouter,
  { service, logger }: InvitationRoutesOptions,
): void {
  router.get(INVITATIONS_PATH, requireWorkspace('members.manage'), (c) => {
    c.header('Cache-Control', 'no-store');
    const body: InvitationListResponse = { invitations: service.list(c.get('workspace').id) };
    return c.json(body);
  });

  router.post(INVITATIONS_PATH, requireWorkspace('members.manage'), async (c) => {
    const { email, role } = await parseJsonBody(c, inviteMemberRequest);
    const workspace = c.get('workspace');
    const invitation = service.invite(workspace, caller(c), email, role);
    logger.info('invitation_created', {
      requestId: c.get('requestId'),
      userId: c.get('user').id,
      workspaceId: workspace.id,
      invitationId: invitation.id,
    });
    const body: InvitationResponse = { invitation };
    return c.json(body, 201);
  });

  // No body is read: a body, if sent, is ignored.
  router.post(
    `${INVITATIONS_PATH}/:invitationId/resend`,
    requireWorkspace('members.manage'),
    (c) => {
      const workspace = c.get('workspace');
      const invitation = service.resend(workspace, caller(c), c.req.param('invitationId'));
      logger.info('invitation_resent', {
        requestId: c.get('requestId'),
        userId: c.get('user').id,
        workspaceId: workspace.id,
        invitationId: invitation.id,
      });
      const body: InvitationResponse = { invitation };
      return c.json(body);
    },
  );

  router.delete(`${INVITATIONS_PATH}/:invitationId`, requireWorkspace('members.manage'), (c) => {
    const workspace = c.get('workspace');
    const invitationId = service.revoke(workspace, c.req.param('invitationId'));
    logger.info('invitation_revoked', {
      requestId: c.get('requestId'),
      userId: c.get('user').id,
      workspaceId: workspace.id,
      invitationId,
    });
    return c.body(null, 204);
  });
}

export interface PublicInvitationRoutesOptions extends InvitationRoutesOptions {
  auth: Pick<AuthGateway, 'getSession'>;
  /** Absent means no limit (test seam). */
  ipLimiter?: InvitationIpLimiter | undefined;
}

/** Counts every request that reaches it (the origin check has passed) against the client IP key. */
function limitPerIp(ipLimiter: InvitationIpLimiter | undefined): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const attempt = ipLimiter?.tryConsume(clientIpKey(c.req.raw.headers));
    if (attempt && !attempt.allowed) throw new RateLimitedError(attempt.retryAfterSeconds);
    await next();
  };
}

/**
 * The public routes by token. The per-IP limit runs first: before the session check and before the
 * body is read. Every unusable token gives the same `404 invitation_not_found`.
 */
export function registerPublicInvitationRoutes(
  app: App,
  { auth, service, logger, ipLimiter }: PublicInvitationRoutesOptions,
): void {
  const limit = limitPerIp(ipLimiter);

  app.get(`${PUBLIC_INVITATIONS_PATH}/:token`, limit, (c) => {
    // Set after the lookup: a header set before a throw would also land on the 404 (AC-16).
    const preview = service.preview(c.req.param('token'));
    c.header('Cache-Control', 'no-store');
    return c.json(preview);
  });

  app.post(`${PUBLIC_INVITATIONS_PATH}/accept`, limit, requireUser(auth), async (c) => {
    const { token } = await parseJsonBody(c, acceptInvitationRequest);
    const userId = c.get('user').id;
    const { workspaceId, invitationId } = service.accept(token, c.get('user'));
    logger.info('invitation_accepted', {
      requestId: c.get('requestId'),
      userId,
      workspaceId,
      invitationId,
    });
    const body: AcceptInvitationResponse = { workspaceId };
    return c.json(body);
  });

  app.post(`${PUBLIC_INVITATIONS_PATH}/decline`, limit, async (c) => {
    const { token } = await parseJsonBody(c, declineInvitationRequest);
    const { workspaceId, invitationId } = service.decline(token);
    logger.info('invitation_declined', {
      requestId: c.get('requestId'),
      workspaceId,
      invitationId,
    });
    return c.body(null, 204);
  });
}
