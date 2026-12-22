import { serve } from '@hono/node-server';
import type { ServerType } from '@hono/node-server';
import type Database from 'better-sqlite3';
import { getAppVersion } from './app-version.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { openSqlite } from './db/sqlite.js';
import { EmailSendLimiter, SignInThrottle } from './auth/limits.js';
import { createConfiguredPasswordPolicy } from './auth/password-policy.js';
import { createLogger } from './logger.js';
import { createDatabase } from './db/database.js';
import { createMailService, createMailTransport } from './mail/mail-service.js';
import { createOutboxStore } from './mail/outbox-transport.js';
import type { Logger } from './logger.js';
import { CreateWorkspaceLimiter } from './workspaces/limits.js';
import { InvitationIpLimiter, InvitationLimiter } from './workspaces/invitation-limits.js';
import { createWorkspaceRepository } from './workspaces/workspace-repository.js';
import { WorkspaceService } from './workspaces/workspace-service.js';

export interface StartServerOptions {
  env?: Record<string, string | undefined>;
  /** Receives log lines; defaults to process.stdout. */
  write?: (line: string) => void;
  /** Folder with the Drizzle migrations; defaults to the package's `drizzle/` folder. */
  migrationsFolder?: string;
}

/**
 * Loads the configuration, opens and migrates the database, then starts listening. Throws on a
 * configuration error before any port opens; rejects on a database, migration or listen error
 * (such as EADDRINUSE), closing the database first. The database closes when the server closes.
 */
export function startServer({
  env = process.env,
  write,
  migrationsFolder,
}: StartServerOptions = {}): Promise<ServerType> {
  const config = loadConfig(env);
  const logger: Logger = createLogger({ level: config.logLevel, ...(write ? { write } : {}) });

  return new Promise((resolve, reject) => {
    let sqlite: Database.Database | undefined;
    try {
      sqlite = openSqlite(config.dbPath);
      runMigrations(sqlite, migrationsFolder);
      const created = new WorkspaceService(
        createWorkspaceRepository(createDatabase(sqlite)),
      ).backfillPersonalWorkspaces();
      logger.info('personal_workspaces_backfilled', { created });
    } catch (error) {
      sqlite?.close();
      reject(error);
      return;
    }
    const database = sqlite;
    function onListenError(error: Error): void {
      database.close();
      reject(error);
    }
    let server: ServerType;
    try {
      // One store for the process: the mail transport writes to it and the dev route reads from it.
      const outbox = createOutboxStore();
      const mail = createMailService(createMailTransport(config, logger, outbox), logger);
      // Loaded once here: a missing common-password list stops startup before any port opens.
      const passwordPolicy = createConfiguredPasswordPolicy({ config, logger });
      const app = createApp({
        config,
        logger,
        db: createDatabase(database),
        mail,
        outbox,
        passwordPolicy,
        // In memory, one of each for the process; a restart starts their counts from zero.
        emailSendLimiter: new EmailSendLimiter(),
        signInThrottle: new SignInThrottle(),
        createWorkspaceLimiter: new CreateWorkspaceLimiter(),
        invitationLimiter: new InvitationLimiter(),
        invitationIpLimiter: new InvitationIpLimiter(),
      });
      server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
        server.off('error', onListenError);
        logger.info('server_started', {
          host: config.host,
          port: config.port,
          version: getAppVersion(),
          nodeEnv: config.nodeEnv,
        });
        resolve(server);
      });
    } catch (error) {
      database.close();
      reject(error);
      return;
    }
    server.once('error', onListenError);
    server.once('close', () => {
      if (database.open) database.close();
    });
  });
}
