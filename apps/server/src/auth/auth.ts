import { betterAuth } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { INVITE_VERIFY_CALLBACK_PATTERN } from '@synapse/shared';
import type { Config } from '../config.js';
import {
  authIdentities,
  authRateLimits,
  authSessions,
  authVerifications,
  users,
} from '../db/schema.js';
import type { Database } from '../db/database.js';
import type { Logger } from '../logger.js';
import { sendWithoutWaiting } from '../mail/send-without-waiting.js';
import { renderMail } from '../mail/templates.js';
import type { MailKind, MailMessage, MailService } from '../mail/types.js';
import type { AuthSession, AuthUser } from '../middleware.js';
import { isSafeRequestId, REQUEST_ID_HEADER } from '../request-id.js';
import { createBeforeDeleteHook, type DeletionCheckSource } from './delete-user-hook.js';
import {
  AUTH_IP_ADDRESS_OPTIONS,
  DEFAULT_RATE_RULE,
  RATE_LIMIT_CUSTOM_RULES,
  type EmailSendLimiter,
  type MailPurpose,
} from './limits.js';
import { createPendingLinks, type PendingLinks } from './email-links.js';
import { createPasswordHook } from './password-hook.js';
import type { PasswordPolicy } from './password-policy.js';

export const AUTH_BASE_PATH = '/api/auth';
export const VERIFY_EMAIL_PATH = '/verify-email';
export const SESSION_COOKIE_PREFIX = 'synapse';
export const SESSION_LIFETIME_SECONDS = 2_592_000;
export const SESSION_REFRESH_SECONDS = 86_400;
export const VERIFICATION_LIFETIME_SECONDS = 86_400;
/** The library's own length checks count UTF-16 units; the shared schemas decide the real bounds. */
export const LIBRARY_PASSWORD_MIN_LENGTH = 1;
export const LIBRARY_PASSWORD_MAX_LENGTH = 1024;
export const RESET_PASSWORD_PATH = '/reset-password';
export const RESET_PASSWORD_LIFETIME_SECONDS = 1800;
/** The route with a path parameter: one non-empty segment after the prefix matches. */
export const RESET_LINK_ROUTE_PATH = `${AUTH_BASE_PATH}${RESET_PASSWORD_PATH}/:token`;
export const ACCOUNT_PATH = '/account';
/** Where the approve link and the verify link of an email change send the browser. */
export const CHANGE_EMAIL_APPROVED_PATH = `${ACCOUNT_PATH}?email=approved`;
export const CHANGE_EMAIL_CHANGED_PATH = `${ACCOUNT_PATH}?email=changed`;
/** The `requestType` claim the library puts in the two change-email tokens. */
/** The route named in the log when a mail is held back. */
function limitedRouteOf(purpose: MailPurpose, request?: Request): string {
  if (purpose === 'change-email' || !request) return purpose;
  return new URL(request.url).pathname.slice(AUTH_BASE_PATH.length + 1);
}
export const APPROVE_REQUEST_TYPE = 'change-email-confirmation';
export const VERIFY_REQUEST_TYPE = 'change-email-verification';

export interface AllowedRoute {
  method: 'GET' | 'POST';
  path: string;
}

/** The only library routes the app exposes; everything else under the mount is a 404. */
export const ALLOWED_AUTH_ROUTES: readonly AllowedRoute[] = [
  { method: 'POST', path: `${AUTH_BASE_PATH}/sign-up/email` },
  { method: 'POST', path: `${AUTH_BASE_PATH}/sign-in/email` },
  { method: 'POST', path: `${AUTH_BASE_PATH}/sign-out` },
  { method: 'POST', path: `${AUTH_BASE_PATH}/send-verification-email` },
  { method: 'GET', path: `${AUTH_BASE_PATH}/verify-email` },
  { method: 'POST', path: `${AUTH_BASE_PATH}/request-password-reset` },
  { method: 'GET', path: RESET_LINK_ROUTE_PATH },
  { method: 'POST', path: `${AUTH_BASE_PATH}${RESET_PASSWORD_PATH}` },
  { method: 'POST', path: `${AUTH_BASE_PATH}/change-password` },
  { method: 'POST', path: `${AUTH_BASE_PATH}/update-user` },
  { method: 'POST', path: `${AUTH_BASE_PATH}/change-email` },
  { method: 'POST', path: `${AUTH_BASE_PATH}/delete-user` },
];

/** Hashes the NFKC form, so visually equal passwords always match. */
export function hashPasswordNfkc(password: string): Promise<string> {
  return hashPassword(password.normalize('NFKC'));
}

export function verifyPasswordNfkc(data: { hash: string; password: string }): Promise<boolean> {
  return verifyPassword({ hash: data.hash, password: data.password.normalize('NFKC') });
}

export function buildVerificationUrl(
  publicOrigin: string,
  token: string,
  callback: string = VERIFY_EMAIL_PATH,
): string {
  return `${publicOrigin}${AUTH_BASE_PATH}/verify-email?token=${encodeURIComponent(token)}&callbackURL=${encodeURIComponent(callback)}`;
}

/** True only for the exact invite callback of one token (see `INVITE_VERIFY_CALLBACK_PATTERN`). */
export function isInviteCallback(value: string): boolean {
  return INVITE_VERIFY_CALLBACK_PATTERN.test(value);
}

/**
 * The callback of the verification mail: the request's own `callbackURL`, read from the library's
 * link, when it is exactly an invite callback; every other case (no or bad url, no or two
 * `callbackURL` parameters, any other value such as the library default `/`) is the plain callback.
 */
export function verificationCallbackOf(libraryUrl: string | undefined): string {
  if (libraryUrl === undefined) return VERIFY_EMAIL_PATH;
  let callbacks: string[];
  try {
    callbacks = new URL(libraryUrl).searchParams.getAll('callbackURL');
  } catch {
    return VERIFY_EMAIL_PATH;
  }
  const [callback] = callbacks;
  return callbacks.length === 1 && callback !== undefined && isInviteCallback(callback)
    ? callback
    : VERIFY_EMAIL_PATH;
}

/** The link in the reset mail; the library's own `url` is not used. */
export function buildResetUrl(publicOrigin: string, token: string): string {
  const callback = encodeURIComponent(RESET_PASSWORD_PATH);
  return `${publicOrigin}${AUTH_BASE_PATH}${RESET_PASSWORD_PATH}/${encodeURIComponent(token)}?callbackURL=${callback}`;
}

/** The link in a change-email mail; the library's own `url` is not used. */
export function buildChangeEmailUrl(publicOrigin: string, token: string, callback: string): string {
  return `${publicOrigin}${AUTH_BASE_PATH}/verify-email?token=${encodeURIComponent(token)}&callbackURL=${encodeURIComponent(callback)}`;
}

/**
 * The `requestType` claim of a token, read without verifying it: the library verifies the signature
 * on every link that is accepted. Anything that is not a JWT with a string claim gives undefined.
 * The claim is unsigned input: it may only pick an error location or whether the library is
 * called, and must never gate anything else.
 */
export function requestTypeOf(token: string): string | undefined {
  const parts = token.split('.');
  const payload = parts[1];
  if (parts.length !== 3 || !payload) return undefined;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const requestType = (claims as { requestType?: unknown } | null)?.requestType;
    return typeof requestType === 'string' ? requestType : undefined;
  } catch {
    return undefined;
  }
}

/** Library output goes to the app logger without its text, which can hold an email address. */
export function createLibraryLogger(logger: Logger): NonNullable<BetterAuthOptions['logger']> {
  return {
    level: 'warn',
    disableColors: true,
    log: (level) => {
      if (level === 'warn') logger.warn('auth_library_log');
      else if (level === 'error') logger.error('auth_library_log');
    },
  };
}

interface LibraryUser {
  id: string;
  email: string;
  name: string;
}

function toMessage(
  kind: MailKind,
  user: LibraryUser,
  rendered: { subject: string; text: string; html: string },
): MailMessage {
  return {
    to: user.email,
    kind,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    userId: user.id,
  };
}

export function createMailCallbacks(
  config: Config,
  mail: MailService,
  logger: Logger,
  emailSendLimiter?: EmailSendLimiter,
  pending?: PendingLinks,
) {
  /** Records a change-email link that was mailed, so that it works once and can be cancelled. */
  const remember = (token: string, userId: string): void => {
    pending?.add(token, userId, new Date(Date.now() + VERIFICATION_LIFETIME_SECONDS * 1000));
  };
  /**
   * False, after logging, when the recipient has used up this kind of mail for the hour. It is
   * asked where a mail is about to leave, so every route that sends one counts, and a request that
   * sends nothing (refused, unknown address) uses nothing.
   */
  const mayMail = (recipient: string, purpose: MailPurpose, request?: Request): boolean => {
    if (!emailSendLimiter || emailSendLimiter.tryConsume(recipient, purpose)) return true;
    const requestId = request?.headers.get(REQUEST_ID_HEADER);
    logger.info('email_send_limited', {
      ...(isSafeRequestId(requestId) ? { requestId } : {}),
      route: limitedRouteOf(purpose, request),
    });
    return false;
  };
  return {
    sendVerificationEmail: (
      {
        user,
        token,
        url: libraryUrl,
      }: {
        user: LibraryUser;
        token: string;
        url?: string;
      },
      request?: Request,
    ): Promise<void> => {
      // The library sends the second mail of an email change through this callback, to the new address.
      if (requestTypeOf(token) === VERIFY_REQUEST_TYPE) {
        if (mayMail(user.email, 'change-email', request)) {
          const changeUrl = buildChangeEmailUrl(
            config.publicOrigin,
            token,
            CHANGE_EMAIL_CHANGED_PATH,
          );
          remember(token, user.id);
          const changeMail = renderMail('en', 'change-email-verify', {
            displayName: user.name,
            url: changeUrl,
          });
          sendWithoutWaiting(mail, logger, toMessage('change-email-verify', user, changeMail));
        }
        return Promise.resolve();
      }
      if (!mayMail(user.email, 'verification', request)) return Promise.resolve();
      const url = buildVerificationUrl(
        config.publicOrigin,
        token,
        verificationCallbackOf(libraryUrl),
      );
      const rendered = renderMail('en', 'verify-email', { url });
      sendWithoutWaiting(mail, logger, toMessage('verify-email', user, rendered));
      return Promise.resolve();
    },
    sendResetPassword: (
      { user, token }: { user: LibraryUser; token: string },
      request?: Request,
    ): Promise<void> => {
      if (!mayMail(user.email, 'reset-password', request)) return Promise.resolve();
      const url = buildResetUrl(config.publicOrigin, token);
      const rendered = renderMail('en', 'reset-password', { displayName: user.name, url });
      sendWithoutWaiting(mail, logger, toMessage('reset-password', user, rendered));
      return Promise.resolve();
    },
    sendChangeEmailConfirmation: (
      {
        user,
        newEmail,
        token,
      }: {
        user: LibraryUser;
        newEmail: string;
        token: string;
      },
      request?: Request,
    ): Promise<void> => {
      if (!mayMail(user.email, 'change-email', request)) return Promise.resolve();
      remember(token, user.id);
      const url = buildChangeEmailUrl(config.publicOrigin, token, CHANGE_EMAIL_APPROVED_PATH);
      const rendered = renderMail('en', 'change-email-approve', {
        displayName: user.name,
        url,
        newEmail,
      });
      sendWithoutWaiting(mail, logger, toMessage('change-email-approve', user, rendered));
      return Promise.resolve();
    },
    afterDelete: (user: LibraryUser): Promise<void> => {
      const rendered = renderMail('en', 'account-deleted', { displayName: user.name });
      sendWithoutWaiting(mail, logger, toMessage('account-deleted', user, rendered));
      return Promise.resolve();
    },
    onExistingUserSignUp: ({ user }: { user: LibraryUser }, request?: Request): Promise<void> => {
      if (!mayMail(user.email, 'sign-up-notice', request)) return Promise.resolve();
      const rendered = renderMail('en', 'already-registered', {
        displayName: user.name,
        signInUrl: `${config.publicOrigin}/signin`,
        resetUrl: `${config.publicOrigin}/forgot-password`,
      });
      sendWithoutWaiting(mail, logger, toMessage('already-registered', user, rendered));
      return Promise.resolve();
    },
  };
}

export interface AuthLimitOptions {
  /** The per-IP library limiter; defaults to on. Only the test harness passes false. */
  rateLimitEnabled?: boolean;
  /** The per-recipient limit of every mail a caller can trigger; absent means no limit (test seam). */
  emailSendLimiter?: EmailSendLimiter | undefined;
  /**
   * Called with the new user's id once the sign-up has committed. A throw is logged (user id only)
   * and never fails the sign-up; the personal workspace is then created on the first list call.
   */
  onUserCreated?: ((userId: string) => void) | undefined;
  /** The deletion rule of the `beforeDelete` hook; absent means no workspace check (test seam). */
  deletionCheck?: DeletionCheckSource | undefined;
  /** Called once an account is deleted. A throw is logged (user id only). */
  onUserDeleted?: ((userId: string) => void) | undefined;
}

/** The `deleteUser.afterDelete` hook: runs the cleanup step, then sends the mail. */
export function createUserDeletedHook(
  logger: Logger,
  onUserDeleted: ((userId: string) => void) | undefined,
  sendMail: (user: LibraryUser) => Promise<void>,
): (user: LibraryUser) => Promise<void> {
  return (user) => {
    try {
      onUserDeleted?.(user.id);
    } catch {
      logger.warn('account_cleanup_failed', { userId: user.id });
    }
    return sendMail(user);
  };
}

/** The `user.create.after` hook: runs the workspace step and swallows (and logs) its failure. */
export function createUserCreatedHook(
  logger: Logger,
  onUserCreated: ((userId: string) => void) | undefined,
): (user: { id: string }) => Promise<void> {
  return (user) => {
    try {
      onUserCreated?.(user.id);
    } catch {
      logger.warn('personal_workspace_failed', { userId: user.id });
    }
    return Promise.resolve();
  };
}

/** Deletes the account's unused reset links; the library stores them with the user id as value. */
export function createResetTokenDiscard(db: Database): (userId: string) => void {
  return (userId) => {
    db.delete(authVerifications).where(eq(authVerifications.value, userId)).run();
  };
}

export function createAuthOptions(
  config: Config,
  db: Database,
  mail: MailService,
  logger: Logger,
  passwordPolicy: PasswordPolicy,
  limits: AuthLimitOptions = {},
): BetterAuthOptions {
  const callbacks = createMailCallbacks(
    config,
    mail,
    logger,
    limits.emailSendLimiter,
    createPendingLinks(db),
  );
  const discardResetTokens = createResetTokenDiscard(db);
  return {
    baseURL: config.publicOrigin,
    basePath: AUTH_BASE_PATH,
    secret: config.authSecret,
    trustedOrigins: [config.publicOrigin],
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema: {
        user: users,
        session: authSessions,
        account: authIdentities,
        verification: authVerifications,
        rateLimit: authRateLimits,
      },
    }),
    rateLimit: {
      // On in every environment; only the test seam in `limits` can turn it off.
      enabled: limits.rateLimitEnabled ?? true,
      storage: 'database',
      window: DEFAULT_RATE_RULE.window,
      max: DEFAULT_RATE_RULE.max,
      customRules: RATE_LIMIT_CUSTOM_RULES,
    },
    user: {
      fields: { name: 'displayName' },
      // The approve mail goes to the current address; without this callback the library would skip it.
      changeEmail: {
        enabled: true,
        sendChangeEmailConfirmation: callbacks.sendChangeEmailConfirmation,
      },
      // No `sendDeleteAccountVerification`: the library then deletes at once when the password is right.
      deleteUser: {
        enabled: true,
        afterDelete: createUserDeletedHook(logger, limits.onUserDeleted, callbacks.afterDelete),
        ...(limits.deletionCheck
          ? { beforeDelete: createBeforeDeleteHook(logger, limits.deletionCheck) }
          : {}),
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: LIBRARY_PASSWORD_MIN_LENGTH,
      maxPasswordLength: LIBRARY_PASSWORD_MAX_LENGTH,
      password: { hash: hashPasswordNfkc, verify: verifyPasswordNfkc },
      onExistingUserSignUp: callbacks.onExistingUserSignUp,
      sendResetPassword: callbacks.sendResetPassword,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_LIFETIME_SECONDS,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: ({ user }) => {
        discardResetTokens(user.id);
        return Promise.resolve();
      },
    },
    emailVerification: {
      sendVerificationEmail: callbacks.sendVerificationEmail,
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: VERIFICATION_LIFETIME_SECONDS,
    },
    session: {
      expiresIn: SESSION_LIFETIME_SECONDS,
      updateAge: SESSION_REFRESH_SECONDS,
      cookieCache: { enabled: false },
    },
    verification: { storeIdentifier: 'hashed' },
    advanced: {
      cookiePrefix: SESSION_COOKIE_PREFIX,
      useSecureCookies: config.nodeEnv === 'production',
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' },
      ipAddress: AUTH_IP_ADDRESS_OPTIONS,
      database: { generateId: 'uuid' },
    },
    databaseHooks: {
      user: {
        create: { after: createUserCreatedHook(logger, limits.onUserCreated) },
        // Following a verify link is how an address changes.
        update: {
          after: (user, context) => {
            if (context?.path === '/verify-email') discardResetTokens(user.id);
            return Promise.resolve();
          },
        },
      },
      // A signed-in password change updates the credential.
      account: {
        update: {
          after: (account, context) => {
            if (context?.path === '/change-password') discardResetTokens(account.userId);
            return Promise.resolve();
          },
        },
      },
    },
    // Runs before the endpoint hashes or stores anything, on the routes that set a password.
    hooks: { before: createPasswordHook(passwordPolicy) },
    logger: createLibraryLogger(logger),
    telemetry: { enabled: false },
  };
}

export function createAuth(
  config: Config,
  db: Database,
  mail: MailService,
  logger: Logger,
  passwordPolicy: PasswordPolicy,
  limits: AuthLimitOptions = {},
) {
  return betterAuth(createAuthOptions(config, db, mail, logger, passwordPolicy, limits));
}

export type Auth = ReturnType<typeof createAuth>;

export interface SessionLookup {
  user: AuthUser;
  session: AuthSession;
  /** Headers the library wants on the response, such as a refreshed session cookie. */
  headers: Headers;
}

/** The two things the app needs from the library; also the seam unit tests stub. */
export interface AuthGateway {
  handler(request: Request): Promise<Response>;
  /** `disableRefresh` reads the session without extending it. */
  getSession(
    headers: Headers,
    options?: { disableRefresh?: boolean },
  ): Promise<SessionLookup | null>;
}

export function createAuthGateway(auth: Auth): AuthGateway {
  return {
    handler: (request) => auth.handler(request),
    async getSession(headers, options) {
      const { headers: responseHeaders, response } = await auth.api.getSession({
        headers,
        returnHeaders: true,
        ...(options?.disableRefresh ? { query: { disableRefresh: true } } : {}),
      });
      if (!response) return null;
      return {
        user: {
          id: response.user.id,
          email: response.user.email,
          displayName: response.user.name,
          emailVerified: response.user.emailVerified,
        },
        session: {
          id: response.session.id,
          userId: response.session.userId,
          expiresAt: new Date(response.session.expiresAt),
        },
        headers: responseHeaders,
      };
    },
  };
}
