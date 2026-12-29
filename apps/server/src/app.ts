import { Hono } from 'hono';
import type { Context } from 'hono';
import { inviteTokenOfCallback, type HealthResponse, type SlideRegistry } from '@synapse/shared';
import { createAuthSessionRepository } from './auth/auth-session-repository.js';
import { endSessionsOfDeletedUser } from './live/account-deletion.js';
import type { LiveDeps } from './live/socket-server.js';
import { slideRegistry as builtInSlideRegistry } from './slides/registry.js';
import { getAppVersion } from './app-version.js';
import type { Config } from './config.js';
import { describeUnexpected, mapError } from './errors.js';
import type { Logger } from './logger.js';
import {
  limitBody,
  originCheck,
  requestId,
  requestLog,
  securityHeaders,
  type AppEnv,
} from './middleware.js';
import { createAuth, createAuthGateway, type AuthGateway } from './auth/auth.js';
import { registerAuthRoutes, type EmailLinks } from './auth/auth-routes.js';
import { createEmailLinks } from './auth/email-links-service.js';
import { EmailSendLimiter, SignInThrottle } from './auth/limits.js';
import { createConfiguredPasswordPolicy, type PasswordPolicy } from './auth/password-policy.js';
import { SignUpCodeLimiter, SignUpGate } from './auth/sign-up-gate.js';
import type { Database } from './db/database.js';
import type { OutboxStore } from './mail/outbox-transport.js';
import type { MailService } from './mail/types.js';
import { registerDevOutbox } from './routes/dev-outbox.js';
import { registerImageRoutes } from './images/image-routes.js';
import { createSharpPipeline, type ImagePipeline } from './images/image-pipeline.js';
import { ImageReferenceRegistry } from './images/image-references.js';
import { createImageRepository } from './images/image-repository.js';
import { ImageService } from './images/image-service.js';
import { createImageStore, type ImageStore } from './images/image-store.js';
import { ImageUploadLimiter } from './images/image-upload-limiter.js';
import type { JoinCodePicker } from './live/join-code.js';
import { JoinService } from './live/join-service.js';
import { FailedTryLimiter } from './live/limits.js';
import { registerLiveImageRoutes } from './live/live-image-routes.js';
import { registerLiveRoutes } from './live/live-routes.js';
import { SessionManager } from './live/session-manager.js';
import { createResponseRepository } from './live/response-repository.js';
import { createSessionRepository } from './live/session-repository.js';
import { registerSessionRoutes } from './live/session-routes.js';
import { SessionService } from './live/session-service.js';
import { PresentationCopyLimiter } from './presentations/presentation-copy-limiter.js';
import { PresentationCopyService } from './presentations/presentation-copy-service.js';
import { registerPresentationRoutes } from './presentations/presentation-routes.js';
import { createPresentationRepository } from './presentations/presentation-repository.js';
import { PresentationService } from './presentations/presentation-service.js';
import { CreateWorkspaceLimiter } from './workspaces/limits.js';
import { createInvitationMailer } from './workspaces/invitation-mailer.js';
import { InvitationIpLimiter, InvitationLimiter } from './workspaces/invitation-limits.js';
import {
  createInvitationRepository,
  type InvitationRepository,
} from './workspaces/invitation-repository.js';
import {
  registerInvitationRoutes,
  registerPublicInvitationRoutes,
} from './workspaces/invitation-routes.js';
import { InvitationService } from './workspaces/invitation-service.js';
import {
  createWorkspaceRepository,
  type WorkspaceRepository,
} from './workspaces/workspace-repository.js';
import { registerWorkspaceRoutes } from './workspaces/workspace-routes.js';
import {
  WORKSPACE_PATH,
  createWorkspaceRouter,
  registerWorkspaceSubRoutes,
  type WorkspaceRouter,
} from './workspaces/workspace-sub-routes.js';
import { WorkspaceService } from './workspaces/workspace-service.js';
import { checkStaticDir, createStaticHandler } from './static.js';

export type App = Hono<AppEnv>;

export interface CreateAppOptions {
  config: Config;
  logger: Logger;
  /** The migrated database the auth library reads and writes. */
  db: Database;
  /** Sends the auth mails; build it with the same outbox that is passed below. */
  mail: MailService;
  /** Mounts extra routes before the not-found handler (used by tests). */
  registerRoutes?: (app: App) => void;
  /**
   * The store behind GET /api/dev/outbox, shared with the outbox mail transport. Required whenever
   * the outbox transport runs, so the app never reads a store nothing writes to.
   */
  outbox?: OutboxStore;
  /** Replaces the library gateway (used by tests). */
  auth?: AuthGateway;
  /** Replaces what the routes know about mailed links (used by tests). */
  emailLinks?: EmailLinks;
  /**
   * The password rules for the library hook. Defaults to the bundled list with HIBP as configured;
   * `server.ts` builds it at startup so a missing list stops the server before it listens.
   */
  passwordPolicy?: PasswordPolicy;
  /**
   * The per-email resend limit and the sign-in lockout. Default: a new instance each, so limits are
   * on; `false` is the test seam that turns one off. `server.ts` builds them once at startup.
   */
  emailSendLimiter?: EmailSendLimiter | false;
  signInThrottle?: SignInThrottle | false;
  currentPasswordThrottle?: SignInThrottle | false;
  /** The per-IP limit of refused sign-up codes; default a new instance. */
  signUpCodeLimiter?: SignUpCodeLimiter;
  /** The per-user workspace create limit; default a new instance, `false` turns it off (tests). */
  createWorkspaceLimiter?: CreateWorkspaceLimiter | false;
  /** Replaces the sign-up hook step that creates the personal workspace (test seam). */
  onUserCreated?: (userId: string) => void;
  /**
   * Adds routes to the `/api/workspaces/:workspaceId` sub-router (declare each with
   * `requireWorkspace(action)`); the hook for later features and tests.
   */
  registerWorkspaceRoutes?: (
    router: WorkspaceRouter,
    imageReferences: ImageReferenceRegistry,
  ) => void;
  /** Replaces the workspace repository (test seam, for example one that fails mid-transfer). */
  workspaceRepository?: WorkspaceRepository;
  /** Replaces the invitation repository (test seam, for example one that fails mid-write). */
  invitationRepository?: InvitationRepository;
  /**
   * The invite and resend limits (per workspace and per address) and the per-IP limit of the
   * public invitation routes; default a new instance each, `false` turns one off (tests).
   */
  invitationLimiter?: InvitationLimiter | false;
  invitationIpLimiter?: InvitationIpLimiter | false;
  /** The clock of the invitation rules (test seam); default the system clock. */
  now?: () => Date;
  /** The image upload limits; default a new instance, `false` turns them off (tests). */
  imageUploadLimiter?: ImageUploadLimiter | false;
  /** The duplicate and copy rate limit; default a new instance, `false` turns it off (tests). */
  presentationCopyLimiter?: PresentationCopyLimiter | false;
  /**
   * The registry of providers that keep images alive without a slide. `server.ts` builds the one
   * of the process and passes it here and to the cleanup job; a feature registers its provider
   * on that instance, never on a second one. The app hands it to the `registerWorkspaceRoutes` hook
   * (second argument), where features register providers; tests pass their own and build the job on it.
   */
  imageReferences?: ImageReferenceRegistry;
  /** Replaces the decoder (test seam, for example a stub that times out). */
  imagePipeline?: ImagePipeline;
  /** Replaces the file store (test seam); default the store under `config.dataDir`. */
  imageStore?: ImageStore;
  /** The active sessions of the process; default a new instance. */
  sessionManager?: SessionManager;
  /** Replaces the random join code (test seam). */
  pickJoinCode?: JoinCodePicker;
  /**
   * The failed-try limits per IP, of lookups and joins together and of display exchanges; default a
   * new instance each, `false` turns one off (tests).
   */
  joinFailureLimiter?: FailedTryLimiter | false;
  displayFailureLimiter?: FailedTryLimiter | false;
  /** The slide types of the editor and the live engine (test seam); default the built-in ones. */
  slideRegistry?: SlideRegistry;
}

export interface AppContext {
  app: App;
  /** What `attachLiveServer` needs to serve the sockets of this app. */
  live: LiveDeps;
}

export function createApp(options: CreateAppOptions): App {
  return createAppContext(options).app;
}

export function createAppContext({
  config,
  logger,
  db,
  mail,
  registerRoutes,
  outbox,
  auth,
  passwordPolicy,
  emailSendLimiter = new EmailSendLimiter(),
  signInThrottle = new SignInThrottle(),
  currentPasswordThrottle = new SignInThrottle(),
  signUpCodeLimiter = new SignUpCodeLimiter(),
  emailLinks,
  createWorkspaceLimiter = new CreateWorkspaceLimiter(),
  onUserCreated,
  registerWorkspaceRoutes: registerWorkspaceRouterRoutes,
  workspaceRepository: workspaceRepositoryOverride,
  invitationRepository: invitationRepositoryOverride,
  invitationLimiter = new InvitationLimiter(),
  invitationIpLimiter = new InvitationIpLimiter(),
  now,
  imageUploadLimiter = new ImageUploadLimiter(),
  presentationCopyLimiter = new PresentationCopyLimiter(),
  imageReferences = new ImageReferenceRegistry(),
  imagePipeline = createSharpPipeline(),
  imageStore = createImageStore(config.dataDir),
  sessionManager = new SessionManager(() => (now?.() ?? new Date()).getTime()),
  pickJoinCode,
  joinFailureLimiter = new FailedTryLimiter(),
  displayFailureLimiter = new FailedTryLimiter(),
  slideRegistry = builtInSlideRegistry,
}: CreateAppOptions): AppContext {
  const usesOutbox = config.mail.transport === 'outbox' && config.nodeEnv !== 'production';
  if (usesOutbox && !outbox) {
    throw new Error('createApp needs the shared outbox store when the outbox transport is used.');
  }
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
    if (mapped.retryAfterSeconds !== undefined) {
      c.header('Retry-After', String(mapped.retryAfterSeconds));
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

  if (usesOutbox && outbox) registerDevOutbox(app, outbox);

  const workspaceRepository = workspaceRepositoryOverride ?? createWorkspaceRepository(db);
  const workspaceService = new WorkspaceService(workspaceRepository, {
    onRemoved: (workspaceId) => sessionManager.endWorkspace(workspaceId),
  });
  const sessionRepository = createSessionRepository(db);
  const clock = now ?? (() => new Date());
  const gateway =
    auth ??
    createAuthGateway(
      createAuth(
        config,
        db,
        mail,
        logger,
        passwordPolicy ?? createConfiguredPasswordPolicy({ config, logger }),
        {
          deletionCheck: workspaceService,
          emailSendLimiter: emailSendLimiter === false ? undefined : emailSendLimiter,
          onUserCreated:
            onUserCreated ?? ((userId) => void workspaceService.ensurePersonalWorkspace(userId)),
          onUserDeleted: (userId) =>
            endSessionsOfDeletedUser(sessionManager, sessionRepository, userId, clock()),
        },
      ),
    );
  const invitationService = new InvitationService(
    invitationRepositoryOverride ?? createInvitationRepository(db),
    createInvitationMailer(mail, logger, config.publicOrigin),
    {
      limiter: invitationLimiter === false ? undefined : invitationLimiter,
      ...(now ? { now } : {}),
    },
  );
  registerAuthRoutes(app, {
    auth: gateway,
    signUpGate: new SignUpGate({
      code: config.signUpCode,
      limiter: signUpCodeLimiter,
      isInvited: (callbackURL, email) => {
        const token = inviteTokenOfCallback(callbackURL);
        return token !== undefined && invitationService.isPendingFor(token, email);
      },
    }),
    config,
    logger,
    signInThrottle: signInThrottle === false ? undefined : signInThrottle,
    currentPasswordThrottle:
      currentPasswordThrottle === false ? undefined : currentPasswordThrottle,
    links:
      emailLinks ??
      createEmailLinks(
        config,
        db,
        mail,
        logger,
        emailSendLimiter === false ? undefined : emailSendLimiter,
      ),
  });

  registerWorkspaceRoutes(app, {
    auth: gateway,
    service: workspaceService,
    logger,
    createLimiter: createWorkspaceLimiter === false ? undefined : createWorkspaceLimiter,
  });

  // Later features add their `:workspaceId` routes through the hook; Hono copies a sub-router's
  // routes when it is mounted, so the hook must run first.
  const workspaceRouter = createWorkspaceRouter({ auth: gateway, repository: workspaceRepository });
  registerWorkspaceSubRoutes(workspaceRouter, { service: workspaceService, logger });
  registerInvitationRoutes(workspaceRouter, { service: invitationService, logger });
  const imageService = new ImageService(
    createImageRepository(db),
    imageStore,
    imagePipeline,
    logger,
    now ? { now } : {},
  );
  const presentationRepository = createPresentationRepository(db);
  const presentationService = new PresentationService(presentationRepository, {
    registry: slideRegistry,
    ...(now ? { now } : {}),
  });
  registerPresentationRoutes(workspaceRouter, {
    service: presentationService,
    copyService: new PresentationCopyService({
      repository: presentationRepository,
      workspaces: workspaceRepository,
      images: imageService,
      limiter: presentationCopyLimiter === false ? undefined : presentationCopyLimiter,
      logger,
      ...(now ? { now } : {}),
    }),
    logger,
  });
  registerImageRoutes(workspaceRouter, {
    service: imageService,
    logger,
    limiter: imageUploadLimiter === false ? undefined : imageUploadLimiter,
  });
  registerSessionRoutes(workspaceRouter, {
    service: new SessionService({
      repository: sessionRepository,
      presentations: presentationService,
      manager: sessionManager,
      pickCode: pickJoinCode,
      now,
    }),
    logger,
  });
  registerWorkspaceRouterRoutes?.(workspaceRouter, imageReferences);
  app.route(WORKSPACE_PATH, workspaceRouter);
  registerPublicInvitationRoutes(app, {
    auth: gateway,
    service: invitationService,
    logger,
    ipLimiter: invitationIpLimiter === false ? undefined : invitationIpLimiter,
  });
  registerLiveRoutes(app, {
    service: new JoinService({
      repository: sessionRepository,
      maxParticipants: config.maxParticipantsPerSession,
      now,
    }),
    logger,
    onParticipantJoined: (sessionId) => sessionManager.participantsChanged(sessionId),
    secureCookies: config.nodeEnv === 'production',
    joinLimiter: joinFailureLimiter === false ? undefined : joinFailureLimiter,
    displayLimiter: displayFailureLimiter === false ? undefined : displayFailureLimiter,
  });

  registerLiveImageRoutes(app, {
    access: { auth: gateway, memberships: workspaceRepository, repository: sessionRepository },
    images: imageService,
  });

  registerRoutes?.(app);

  const notServedReason = checkStaticDir(config.staticDir);
  if (notServedReason) logger.warn('client_not_served', { reason: notServedReason });
  const serveClient = createStaticHandler(notServedReason ? undefined : config.staticDir);
  // Defensive: maps errors here too, so the response never depends on Hono's middleware/notFound order.
  app.notFound(async (c) => {
    try {
      return await serveClient(c);
    } catch (error) {
      return respondToError(error, c);
    }
  });
  app.onError(respondToError);

  const live: LiveDeps = {
    auth: gateway,
    authSessions: createAuthSessionRepository(db),
    memberships: workspaceRepository,
    repository: sessionRepository,
    responses: createResponseRepository(db),
    manager: sessionManager,
    registry: slideRegistry,
    logger,
    publicOrigin: config.publicOrigin,
    now: () => clock().getTime(),
  };
  return { app, live };
}
