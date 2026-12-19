import { serve } from '@hono/node-server';
import type { ServerType } from '@hono/node-server';
import { getAppVersion } from './app-version.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import type { Logger } from './logger.js';

export interface StartServerOptions {
  env?: Record<string, string | undefined>;
  /** Receives log lines; defaults to process.stdout. */
  write?: (line: string) => void;
}

/**
 * Loads the configuration and starts listening. Throws on a configuration error before any port
 * opens; rejects on a listen error such as EADDRINUSE.
 */
export function startServer({
  env = process.env,
  write,
}: StartServerOptions = {}): Promise<ServerType> {
  const config = loadConfig(env);
  const logger: Logger = createLogger({ level: config.logLevel, ...(write ? { write } : {}) });
  const app = createApp({ config, logger });

  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
      server.off('error', reject);
      logger.info('server_started', {
        host: config.host,
        port: config.port,
        version: getAppVersion(),
        nodeEnv: config.nodeEnv,
      });
      resolve(server);
    });
    server.once('error', reject);
  });
}
