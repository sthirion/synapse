import { Hono } from 'hono';
import type { Context } from 'hono';
import type { HealthResponse } from '@synapse/shared';
import { getAppVersion } from './app-version.js';
import type { Config } from './config.js';
import { NotFoundError, describeUnexpected, mapError } from './errors.js';
import type { Logger } from './logger.js';
import {
  limitBody,
  originCheck,
  requestId,
  requestLog,
  securityHeaders,
  type AppEnv,
} from './middleware.js';

export type App = Hono<AppEnv>;

export interface CreateAppOptions {
  config: Config;
  logger: Logger;
  /** Mounts extra routes before the not-found handler (used by tests). */
  registerRoutes?: (app: App) => void;
}

export function createApp({ config, logger, registerRoutes }: CreateAppOptions): App {
  const app = new Hono<AppEnv>();
  const version = getAppVersion();

  const respondToError = (error: unknown, c: Context<AppEnv>): Response => {
    const mapped = mapError(error);
    if (mapped.unexpected) {
      logger.error('unhandled_error', {
        requestId: c.get('requestId'),
        error: describeUnexpected(error),
      });
    }
    return c.json(mapped.body, mapped.status);
  };

  app.use(requestId());
  app.use(requestLog(logger));
  app.use(securityHeaders());
  app.use(originCheck(config.publicOrigin));
  app.use(limitBody());
  // Hono's onError only receives Error instances; this maps any other thrown value.
  app.use(async (c, next) => {
    try {
      await next();
    } catch (error) {
      c.res = respondToError(error, c);
    }
  });

  app.get('/api/health', (c) => {
    const body: HealthResponse = { status: 'ok', version };
    return c.json(body);
  });

  registerRoutes?.(app);

  app.notFound((c) => respondToError(new NotFoundError(), c));
  app.onError(respondToError);

  return app;
}
