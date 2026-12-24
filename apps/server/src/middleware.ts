import { randomUUID } from 'node:crypto';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import type { MiddlewareHandler } from 'hono';
import type { WorkspaceKind, WorkspaceRole } from '@synapse/shared';
import type { Logger } from './logger.js';
import type { WorkspaceRepository } from './workspaces/workspace-repository.js';
import { OriginRejectedError, PayloadTooLargeError } from './errors.js';
import { RESET_LINK_ROUTE_PATH } from './auth/auth.js';
import { resetLinkToken } from './auth/auth-routes.js';
import { isSafeRequestId, REQUEST_ID_HEADER } from './request-id.js';

export { isSafeRequestId, REQUEST_ID_HEADER };

export const MAX_BODY_BYTES = 102_400;

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
}

export interface AuthSession {
  id: string;
  userId: string;
  expiresAt: Date;
}

export interface AppEnv {
  Variables: {
    requestId: string;
    /** Set by `requireUser` only. */
    user: AuthUser;
    /** Set by `requireUser` only. */
    session: AuthSession;
    /** Set by the workspace sub-router only: what `requireWorkspace` reads the membership with. */
    workspaceLookup: Pick<WorkspaceRepository, 'findMembership'>;
    /** Set by `requireWorkspace` only. */
    workspace: WorkspaceContext;
    /** The caller's role in `workspace`; set by `requireWorkspace` only. */
    role: WorkspaceRole;
  };
}

export interface WorkspaceContext {
  id: string;
  name: string;
  kind: WorkspaceKind;
  ownerUserId: string;
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function resolveRequestId(incoming: string | null | undefined): string {
  return isSafeRequestId(incoming) ? incoming : randomUUID();
}

export function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

export function requestId(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const id = resolveRequestId(c.req.header(REQUEST_ID_HEADER));
    c.set('requestId', id);
    await next();
    // Set after next() so error responses built by onError carry it too.
    c.res.headers.set(REQUEST_ID_HEADER, id);
  };
}

const INVITE_PAGE_PREFIX = '/invite/';
const INVITE_PAGE_LOGGED = '/invite/:token';
const INVITATION_API_PREFIX = '/api/invitations/';
const INVITATION_API_LOGGED = '/api/invitations/:token';
/** The two invitation API paths that carry the token in the body, so the path holds no secret. */
const INVITATION_BODY_PATHS: ReadonlySet<string> = new Set([
  '/api/invitations/accept',
  '/api/invitations/decline',
]);

/** Join codes and display tokens: everything below the prefix is secret, a raw `/` included. */
const LIVE_SECRET_PATHS = [
  ['/api/live/codes/', '/api/live/codes/:code'],
  ['/j/', '/j/:code'],
  ['/display/', '/display/:token'],
] as const;

/**
 * The reset link, the invitation links, join codes and display links carry a secret in their path,
 * so they are logged as their route patterns.
 */
export function loggablePath(path: string): string {
  if (resetLinkToken(path) !== undefined) return RESET_LINK_ROUTE_PATH;
  const live = LIVE_SECRET_PATHS.find(([prefix]) => path.startsWith(prefix));
  if (live) return live[1];
  if (path.startsWith(INVITE_PAGE_PREFIX)) return INVITE_PAGE_LOGGED;
  if (path.startsWith(INVITATION_API_PREFIX) && !INVITATION_BODY_PATHS.has(path)) {
    return INVITATION_API_LOGGED;
  }
  return path;
}

export function requestLog(logger: Logger): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const start = performance.now();
    await next();
    logger.info('request', {
      requestId: c.get('requestId'),
      method: c.req.method,
      path: loggablePath(c.req.path),
      status: c.res.status,
      durationMs: Math.max(0, Math.round(performance.now() - start)),
    });
  };
}

export function securityHeaders(): MiddlewareHandler {
  return secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", 'data:'],
    },
    strictTransportSecurity: 'max-age=31536000; includeSubDomains',
    xFrameOptions: 'DENY',
  });
}

export function originCheck(publicOrigin: string): MiddlewareHandler {
  return async (c, next) => {
    if (STATE_CHANGING_METHODS.has(c.req.method) && isApiPath(c.req.path)) {
      if (c.req.header('Origin') !== publicOrigin) throw new OriginRejectedError();
    }
    await next();
  };
}

/** `POST /api/workspaces/<id>/images` only: the upload route sets its own, larger body limit. */
const IMAGE_UPLOAD_PATH = /^\/api\/workspaces\/[^/]+\/images$/;

export function isImageUpload(method: string, path: string): boolean {
  return method === 'POST' && IMAGE_UPLOAD_PATH.test(path);
}

export function limitBody(): MiddlewareHandler {
  const limit = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw new PayloadTooLargeError();
    },
  });
  return (c, next) => (isImageUpload(c.req.method, c.req.path) ? next() : limit(c, next));
}
