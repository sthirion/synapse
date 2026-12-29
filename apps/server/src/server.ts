import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import type { ServerType } from '@hono/node-server';
import type { SlideRegistry } from '@synapse/shared';
import type Database from 'better-sqlite3';
import { getAppVersion } from './app-version.js';
import { createAppContext } from './app.js';
import { installGracefulStop } from './graceful-stop.js';
import { restoreSessions } from './live/restore-sessions.js';
import { attachLiveServer } from './live/socket-server.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { openSqlite } from './db/sqlite.js';
import { EmailSendLimiter, SignInThrottle } from './auth/limits.js';
import { createConfiguredPasswordPolicy } from './auth/password-policy.js';
import { SignUpCodeLimiter, signUpModeOf } from './auth/sign-up-gate.js';
import { createImageCleanupJob } from './images/image-cleanup-job.js';
import { configureSharp } from './images/image-pipeline.js';
import { ImageReferenceRegistry } from './images/image-references.js';
import { createImageRepository } from './images/image-repository.js';
import { createImageStore } from './images/image-store.js';
import { ImageUploadLimiter } from './images/image-upload-limiter.js';
import { createSessionImageReferenceProvider } from './live/image-references.js';
import { FailedTryLimiter } from './live/limits.js';
import { SessionManager } from './live/session-manager.js';
import { PresentationCopyLimiter } from './presentations/presentation-copy-limiter.js';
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
  /** The slide types (test seam); default the built-in ones. */
  slideRegistry?: SlideRegistry;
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
  slideRegistry,
}: StartServerOptions = {}): Promise<ServerType> {
  const config = loadConfig(env);
  const logger: Logger = createLogger({ level: config.logLevel, ...(write ? { write } : {}) });
  configureSharp();
  const imageStore = createImageStore(config.dataDir);

  return new Promise((resolve, reject) => {
    let sqlite: Database.Database | undefined;
    try {
      // Before the database and the port: an images folder that cannot be written stops startup.
      imageStore.ensureReady();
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
    const sessionManager = new SessionManager();
    function fail(error: unknown): void {
      // The restored sessions have timers that would write to a closed database.
      sessionManager.shutdown();
      database.close();
      reject(error);
    }
    function onListenError(error: Error): void {
      fail(error);
    }
    let server: ServerType;
    // One registry for the process: the app and the cleanup job share it, and features register
    // their image reference providers on it.
    const imageReferences = new ImageReferenceRegistry();
    imageReferences.registerImageReferenceProvider(
      createSessionImageReferenceProvider(createDatabase(database)),
    );
    const cleanupJob = createImageCleanupJob({
      repository: createImageRepository(createDatabase(database)),
      store: imageStore,
      registry: imageReferences,
      logger,
    });
    try {
      // One store for the process: the mail transport writes to it and the dev route reads from it.
      const outbox = createOutboxStore();
      const mail = createMailService(createMailTransport(config, logger, outbox), logger);
      // Loaded once here: a missing common-password list stops startup before any port opens.
      const passwordPolicy = createConfiguredPasswordPolicy({ config, logger });
      const { app, live } = createAppContext({
        ...(slideRegistry ? { slideRegistry } : {}),
        config,
        logger,
        db: createDatabase(database),
        mail,
        outbox,
        passwordPolicy,
        // In memory, one of each for the process; a restart starts their counts from zero.
        emailSendLimiter: new EmailSendLimiter(),
        signInThrottle: new SignInThrottle(),
        signUpCodeLimiter: new SignUpCodeLimiter(),
        createWorkspaceLimiter: new CreateWorkspaceLimiter(),
        invitationLimiter: new InvitationLimiter(),
        invitationIpLimiter: new InvitationIpLimiter(),
        imageUploadLimiter: new ImageUploadLimiter(),
        presentationCopyLimiter: new PresentationCopyLimiter(),
        imageReferences,
        imageStore,
        sessionManager,
        joinFailureLimiter: new FailedTryLimiter(),
        displayFailureLimiter: new FailedTryLimiter(),
      });
      // Before the port opens, so no client meets a session that is about to be restored.
      restoreSessions(live);
      server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
        server.off('error', onListenError);
        cleanupJob.start();
        logger.info('server_started', {
          host: config.host,
          port: config.port,
          version: getAppVersion(),
          nodeEnv: config.nodeEnv,
          signUp: signUpModeOf(config.signUpCode),
        });
        resolve(server);
      });
      // `serve` builds a plain HTTP/1 server here; the sockets share its port.
      attachLiveServer(server as Server, live);
      installGracefulStop(server as Server, {
        logger,
        stopWork: () => {
          const passInFlight = cleanupJob.isRunning();
          // A running pass returns first; it checks the stop flag between steps.
          const stopping = cleanupJob.stop();
          return passInFlight ? stopping : undefined;
        },
        closeDatabase: () => {
          if (database.open) database.close();
        },
      });
    } catch (error) {
      fail(error);
      return;
    }
    server.once('error', onListenError);
  });
}
