import type { MiddlewareHandler } from 'hono';
import { UnauthenticatedError } from '../errors.js';
import type { AppEnv } from '../middleware.js';
import type { AuthGateway } from './auth.js';

/**
 * Lets a request through only with a valid session, and puts `user` and `session` on the context.
 * A missing or invalid session is always `401 unauthenticated`, never `403`. A session cookie the
 * library refreshed is appended to the handler's response.
 */
export function requireUser(auth: Pick<AuthGateway, 'getSession'>): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const found = await auth.getSession(c.req.raw.headers);
    if (!found) throw new UnauthenticatedError();
    c.set('user', found.user);
    c.set('session', found.session);
    await next();
    for (const cookie of found.headers.getSetCookie()) c.res.headers.append('Set-Cookie', cookie);
  };
}
