import { betterAuth } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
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
import { renderMail } from '../mail/templates.js';
import type { MailKind, MailMessage, MailService } from '../mail/types.js';
import type { AuthSession, AuthUser } from '../middleware.js';
import { DEFAULT_RATE_RULE, RATE_LIMIT_CUSTOM_RULES } from './limits.js';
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
];

/** Hashes the NFKC form, so visually equal passwords always match. */
export function hashPasswordNfkc(password: string): Promise<string> {
  return hashPassword(password.normalize('NFKC'));
}

export function verifyPasswordNfkc(data: { hash: string; password: string }): Promise<boolean> {
  return verifyPassword({ hash: data.hash, password: data.password.normalize('NFKC') });
}

export function buildVerificationUrl(publicOrigin: string, token: string): string {
  const callback = encodeURIComponent(VERIFY_EMAIL_PATH);
  return `${publicOrigin}${AUTH_BASE_PATH}/verify-email?token=${encodeURIComponent(token)}&callbackURL=${callback}`;
}

/** The link in the reset mail; the library's own `url` is not used. */
export function buildResetUrl(publicOrigin: string, token: string): string {
  const callback = encodeURIComponent(RESET_PASSWORD_PATH);
  return `${publicOrigin}${AUTH_BASE_PATH}${RESET_PASSWORD_PATH}/${encodeURIComponent(token)}?callbackURL=${callback}`;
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

/**
 * Starts a send and returns at once: the library awaits its callbacks, and an awaited send would
 * show whether the address is known. A failure is logged with the kind and user id only.
 */
function sendWithoutWaiting(mail: MailService, logger: Logger, message: MailMessage): void {
  const failed = (): void => {
    logger.warn('mail_send_failed', { kind: message.kind, userId: message.userId });
  };
  try {
    mail.send(message).catch(failed);
  } catch {
    failed();
  }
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

export function createMailCallbacks(config: Config, mail: MailService, logger: Logger) {
  return {
    sendVerificationEmail: ({
      user,
      token,
    }: {
      user: LibraryUser;
      token: string;
    }): Promise<void> => {
      const url = buildVerificationUrl(config.publicOrigin, token);
      const rendered = renderMail('en', 'verify-email', { displayName: user.name, url });
      sendWithoutWaiting(mail, logger, toMessage('verify-email', user, rendered));
      return Promise.resolve();
    },
    sendResetPassword: ({ user, token }: { user: LibraryUser; token: string }): Promise<void> => {
      const url = buildResetUrl(config.publicOrigin, token);
      const rendered = renderMail('en', 'reset-password', { displayName: user.name, url });
      sendWithoutWaiting(mail, logger, toMessage('reset-password', user, rendered));
      return Promise.resolve();
    },
    onExistingUserSignUp: ({ user }: { user: LibraryUser }): Promise<void> => {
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
}

export function createAuthOptions(
  config: Config,
  db: Database,
  mail: MailService,
  logger: Logger,
  passwordPolicy: PasswordPolicy,
  limits: AuthLimitOptions = {},
): BetterAuthOptions {
  const callbacks = createMailCallbacks(config, mail, logger);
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
    user: { fields: { name: 'displayName' } },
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
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
      database: { generateId: 'uuid' },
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
  getSession(headers: Headers): Promise<SessionLookup | null>;
}

export function createAuthGateway(auth: Auth): AuthGateway {
  return {
    handler: (request) => auth.handler(request),
    async getSession(headers) {
      const { headers: responseHeaders, response } = await auth.api.getSession({
        headers,
        returnHeaders: true,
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
