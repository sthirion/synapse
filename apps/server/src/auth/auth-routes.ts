import { z } from 'zod';
import type { Context } from 'hono';
import {
  requestPasswordResetRequest,
  resendVerificationRequest,
  resetPasswordRequest,
  signInRequest,
  signUpRequest,
  type ApiError,
  type ApiErrorDetail,
  type MeResponse,
} from '@synapse/shared';
import type { Config } from '../config.js';
import {
  NotFoundError,
  PASSWORD_REJECTED_MESSAGE,
  PasswordRejectedError,
  ValidationError,
} from '../errors.js';
import type { Logger } from '../logger.js';
import type { App } from '../app.js';
import type { AppEnv } from '../middleware.js';
import {
  ALLOWED_AUTH_ROUTES,
  AUTH_BASE_PATH,
  RESET_LINK_ROUTE_PATH,
  RESET_PASSWORD_PATH,
  VERIFY_EMAIL_PATH,
  type AllowedRoute,
  type AuthGateway,
} from './auth.js';
import type { EmailSendLimiter, SignInThrottle } from './limits.js';
import { PASSWORD_REJECTED_CODES, PASSWORD_ROUTES, type PasswordField } from './password-hook.js';
import { requireUser } from './require-user.js';

export const ME_PATH = '/api/me';
export const MAX_VERIFICATION_TOKEN_LENGTH = 2048;
export const VERIFY_ERROR_CODES = ['TOKEN_EXPIRED', 'INVALID_TOKEN', 'USER_NOT_FOUND'] as const;

const SIGN_OUT_PATH = `${AUTH_BASE_PATH}/sign-out`;
const SIGN_UP_PATH = `${AUTH_BASE_PATH}/sign-up/email`;
const SIGN_IN_PATH = `${AUTH_BASE_PATH}/sign-in/email`;
const RESEND_PATH = `${AUTH_BASE_PATH}/send-verification-email`;
const VERIFY_PATH = `${AUTH_BASE_PATH}/verify-email`;
const REQUEST_RESET_PATH = `${AUTH_BASE_PATH}/request-password-reset`;
const RESET_PATH = `${AUTH_BASE_PATH}${RESET_PASSWORD_PATH}`;
const RESET_LINK_PREFIX = `${RESET_PATH}/`;
const INVALID_TOKEN_REDIRECT = `${VERIFY_EMAIL_PATH}?error=INVALID_TOKEN`;
const RESET_INVALID_TOKEN_REDIRECT = `${RESET_PASSWORD_PATH}?error=INVALID_TOKEN`;
export const MAX_RESET_TOKEN_LENGTH = 256;
const RESET_TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
/** Routes whose mail is limited per target email, with the name written to the log. */
const EMAIL_LIMITED_ROUTES = new Map([
  [RESEND_PATH, 'send-verification-email'],
  [REQUEST_RESET_PATH, 'request-password-reset'],
]);
const LIBRARY_CODE_PATTERN = /^[A-Z0-9_]{1,64}$/;
const JSON_CONTENT_TYPE = 'application/json';

/** Sign-out has no shared schema: it takes no input, so only an empty object is allowed. */
const signOutRequest = z.strictObject({});

const BODY_SCHEMAS: Record<string, z.ZodType> = {
  [SIGN_UP_PATH]: signUpRequest,
  [SIGN_IN_PATH]: signInRequest,
  [RESEND_PATH]: resendVerificationRequest,
  [SIGN_OUT_PATH]: signOutRequest,
  [REQUEST_RESET_PATH]: requestPasswordResetRequest,
  [RESET_PATH]: resetPasswordRequest,
};

/** The one path segment after the reset link prefix, or undefined for any other path. */
export function resetLinkToken(pathname: string): string | undefined {
  if (!pathname.startsWith(RESET_LINK_PREFIX)) return undefined;
  const segment = pathname.slice(RESET_LINK_PREFIX.length);
  return segment === '' || segment.includes('/') ? undefined : segment;
}

/**
 * Case-sensitive match on the raw URL path, with no trailing-slash or percent-decoding rules. Every
 * route is an exact match except the reset link, which takes exactly one segment after its prefix.
 */
export function findAllowedRoute(method: string, pathname: string): AllowedRoute | undefined {
  return ALLOWED_AUTH_ROUTES.find((route) => {
    if (route.method !== method) return false;
    if (route.path === RESET_LINK_ROUTE_PATH) return resetLinkToken(pathname) !== undefined;
    return route.path === pathname;
  });
}

/** Routes where a length-only password failure is answered as `password_rejected`. */
const LENGTH_MAPPED_FIELDS: ReadonlyMap<string, PasswordField> = new Map([
  [SIGN_UP_PATH, 'password'],
  [RESET_PATH, 'newPassword'],
]);

function isJsonContentType(contentType: string | null | undefined): boolean {
  const mediaType = (contentType ?? '').split(';')[0]?.trim().toLowerCase();
  return mediaType === JSON_CONTENT_TYPE;
}

function toDetails(error: z.ZodError): ApiErrorDetail[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    // The key name of an unknown field is client input, so it is not echoed.
    message: issue.code === 'unrecognized_keys' ? 'Unrecognized field.' : issue.message,
  }));
}

function wholeBodyFailure(message: string): ValidationError {
  return new ValidationError([{ path: '', message }]);
}

/**
 * Validates the body of an allowlisted POST with its strict shared schema and returns the parsed
 * values, which are all the library receives. Throws `ValidationError` without echoing any input.
 */
export function parseAuthBody(
  pathname: string,
  contentType: string | null | undefined,
  text: string,
): unknown {
  const schema = BODY_SCHEMAS[pathname];
  if (!schema) throw new NotFoundError();
  if (pathname === SIGN_OUT_PATH && text.trim() === '') return {};
  if (!isJsonContentType(contentType)) {
    throw wholeBodyFailure('Content-Type must be application/json.');
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw wholeBodyFailure('Body must be valid JSON.');
  }
  const result = schema.safeParse(json);
  if (!result.success) {
    const field = LENGTH_MAPPED_FIELDS.get(pathname);
    const reason = field ? lengthReasonOf(result.error, field) : undefined;
    if (field && reason) throw new PasswordRejectedError(reason, field);
    throw new ValidationError(toDetails(result.error));
  }
  return result.data;
}

/**
 * The reason when the password length is the only thing wrong with the body. Recognised by the
 * `params.reason` of the shared schema's custom issue, never by its message text.
 */
export function lengthReasonOf(
  error: z.ZodError,
  field: PasswordField = 'password',
): 'too_short' | 'too_long' | undefined {
  const [issue, ...others] = error.issues;
  if (!issue || others.length > 0 || issue.code !== 'custom') return undefined;
  if (issue.path.length !== 1 || issue.path[0] !== field) return undefined;
  const reason: unknown = issue.params?.['reason'];
  return reason === 'too_short' || reason === 'too_long' ? reason : undefined;
}

/** The fixed callback is the only value accepted, so no query value can steer the redirect. */
export function parseVerifyQuery(search: URLSearchParams): { token: string } | undefined {
  const tokens = search.getAll('token');
  const callbacks = search.getAll('callbackURL');
  const [token] = tokens;
  if (tokens.length !== 1 || callbacks.length !== 1 || callbacks[0] !== VERIFY_EMAIL_PATH) {
    return undefined;
  }
  if (!token || token.length > MAX_VERIFICATION_TOKEN_LENGTH) return undefined;
  return { token };
}

/**
 * The token of a followed reset link, when it is well formed and the one fixed callback is given
 * exactly once. Anything else is answered with the error redirect and never reaches the library.
 */
export function parseResetLink(
  token: string,
  search: URLSearchParams,
): { token: string } | undefined {
  const callbacks = search.getAll('callbackURL');
  if (callbacks.length !== 1 || callbacks[0] !== RESET_PASSWORD_PATH) return undefined;
  if (token.length > MAX_RESET_TOKEN_LENGTH || !RESET_TOKEN_PATTERN.test(token)) return undefined;
  return { token };
}

/**
 * The relative redirect for the library's (absolute) answer to a reset link: the token page for the
 * token that was asked about, the error page otherwise. No other location can leave this route.
 */
export function resetRedirectFor(
  location: string | null,
  token: string,
  publicOrigin: string,
): string {
  if (location === null) return RESET_INVALID_TOKEN_REDIRECT;
  let target: URL;
  try {
    target = new URL(location, publicOrigin);
  } catch {
    return RESET_INVALID_TOKEN_REDIRECT;
  }
  if (target.origin !== publicOrigin || target.pathname !== RESET_PASSWORD_PATH) {
    return RESET_INVALID_TOKEN_REDIRECT;
  }
  const entries = [...target.searchParams.entries()];
  const [entry] = entries;
  if (entries.length === 1 && entry?.[0] === 'token' && entry[1] === token) {
    return `${RESET_PASSWORD_PATH}?token=${encodeURIComponent(token)}`;
  }
  return RESET_INVALID_TOKEN_REDIRECT;
}

const MESSAGES = {
  invalid_token: 'The reset link is invalid or has expired.',
  invalid_credentials: 'Invalid email or password.',
  email_not_verified: 'Email address not verified.',
  validation_failed: 'Request is invalid.',
  origin_rejected: 'Origin not allowed.',
  rate_limited: 'Too many requests.',
  internal_error: 'An unexpected error occurred.',
} as const;

export interface RewrittenError {
  status: 400 | 401 | 403 | 429 | 500;
  body: ApiError;
  /** False when the library status and code are not in the mapping (answered as 500). */
  mapped: boolean;
}

const VALIDATION_CODES = new Set([
  'INVALID_EMAIL',
  'INVALID_PASSWORD',
  'PASSWORD_TOO_SHORT',
  'PASSWORD_TOO_LONG',
  'VALIDATION_ERROR',
]);
const ORIGIN_CODES = new Set(['INVALID_ORIGIN', 'INVALID_CALLBACK_URL', 'MISSING_OR_NULL_ORIGIN']);

function rewritten(
  status: RewrittenError['status'],
  code: keyof typeof MESSAGES,
  mapped = true,
): RewrittenError {
  const error: ApiError['error'] = { code, message: MESSAGES[code] };
  if (code === 'validation_failed') error.details = [];
  return { status, body: { error }, mapped };
}

const REASON_BY_LIBRARY_CODE = new Map(
  Object.entries(PASSWORD_REJECTED_CODES).map(([reason, code]) => [code, reason]),
);

/**
 * Maps a library failure to the public error; nothing from the library body reaches the client.
 * `field` is the body field that carried the password, for a `password_rejected` answer.
 */
export function rewriteLibraryError(
  status: number,
  libraryCode: string | undefined,
  field: PasswordField = 'password',
  path?: string,
): RewrittenError {
  if (status === 429) return rewritten(429, 'rate_limited');
  const reason = libraryCode === undefined ? undefined : REASON_BY_LIBRARY_CODE.get(libraryCode);
  if (status === 400 && reason !== undefined) {
    return {
      status: 400,
      body: {
        error: {
          code: 'password_rejected',
          message: PASSWORD_REJECTED_MESSAGE,
          details: [{ path: field, message: reason }],
        },
      },
      mapped: true,
    };
  }
  // The message is reset-specific, so only the reset route may answer it.
  if (
    status === 400 &&
    path === RESET_PATH &&
    (libraryCode === 'INVALID_TOKEN' || libraryCode === 'USER_NOT_FOUND')
  ) {
    return rewritten(400, 'invalid_token');
  }
  if (status === 401 && libraryCode === 'INVALID_EMAIL_OR_PASSWORD') {
    return rewritten(401, 'invalid_credentials');
  }
  if (status === 403 && libraryCode === 'EMAIL_NOT_VERIFIED') {
    return rewritten(403, 'email_not_verified');
  }
  if (status === 400 && libraryCode !== undefined && VALIDATION_CODES.has(libraryCode)) {
    return rewritten(400, 'validation_failed');
  }
  if (status === 403 && libraryCode !== undefined && ORIGIN_CODES.has(libraryCode)) {
    return rewritten(403, 'origin_rejected');
  }
  return rewritten(500, 'internal_error', false);
}

function jsonResponse(body: unknown, status: number, headers: Headers): Response {
  headers.set('Content-Type', 'application/json; charset=UTF-8');
  return new Response(JSON.stringify(body), { status, headers });
}

async function readLibraryCode(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    const code = (body as { code?: unknown } | null)?.code;
    return typeof code === 'string' && LIBRARY_CODE_PATTERN.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

export const RETRY_AFTER_DEFAULT_SECONDS = 60;
export const RETRY_AFTER_MAX_SECONDS = 3600;

/**
 * The library sends `X-Retry-After`; a plain `Retry-After` is honoured when that one is missing.
 * Only a whole number from 1 to 3600 is kept, anything else becomes the default.
 */
export function retryAfterSeconds(headers: Headers): string {
  const candidate = headers.get('X-Retry-After') ?? headers.get('Retry-After');
  if (candidate === null || !/^\d{1,5}$/.test(candidate)) {
    return String(RETRY_AFTER_DEFAULT_SECONDS);
  }
  const seconds = Number(candidate);
  return seconds >= 1 && seconds <= RETRY_AFTER_MAX_SECONDS
    ? String(seconds)
    : String(RETRY_AFTER_DEFAULT_SECONDS);
}

function keepCookiesAndRetryAfter(from: Response, to: Headers): void {
  for (const cookie of from.headers.getSetCookie()) to.append('Set-Cookie', cookie);
  if (from.status === 429) {
    to.set('Retry-After', retryAfterSeconds(from.headers));
    return;
  }
  const retryAfter = from.headers.get('Retry-After');
  if (retryAfter !== null) to.set('Retry-After', retryAfter);
}

function isAllowedVerifyLocation(location: string | null): location is string {
  if (location === VERIFY_EMAIL_PATH) return true;
  return VERIFY_ERROR_CODES.some((code) => location === `${VERIFY_EMAIL_PATH}?error=${code}`);
}

export interface AuthRoutesOptions {
  auth: AuthGateway;
  config: Config;
  logger: Logger;
  /** Per target email limit of the resend route; absent means no limit (test seam). */
  emailSendLimiter?: EmailSendLimiter | undefined;
  /** Per account sign-in lockout; absent means no lockout (test seam). */
  signInThrottle?: SignInThrottle | undefined;
}

function emailOf(parsed: unknown): string | undefined {
  const email = (parsed as { email?: unknown } | null)?.email;
  return typeof email === 'string' ? email : undefined;
}

export function registerAuthRoutes(
  app: App,
  { auth, config, logger, emailSendLimiter, signInThrottle }: AuthRoutesOptions,
): void {
  /** Answers for library calls that threw; already logged, so `finish` leaves them alone. */
  const thrown = new WeakSet<Response>();

  const callLibrary = async (c: Context<AppEnv>, request: Request): Promise<Response> => {
    try {
      return await auth.handler(request);
    } catch (error) {
      logger.error('auth_library_error', {
        requestId: c.get('requestId'),
        status: 500,
        libraryCode: 'THROWN',
        errorName: error instanceof Error ? error.name : 'NonError',
      });
      const failure = jsonResponse(
        rewritten(500, 'internal_error', false).body,
        500,
        new Headers(),
      );
      thrown.add(failure);
      return failure;
    }
  };

  const finish = async (
    c: Context<AppEnv>,
    response: Response,
    field?: PasswordField,
    path?: string,
  ): Promise<Response> => {
    if (response.status < 400 || thrown.has(response)) return response;
    const libraryCode = await readLibraryCode(response);
    const result = rewriteLibraryError(response.status, libraryCode, field, path);
    if (!result.mapped) {
      logger.error('auth_library_error', {
        requestId: c.get('requestId'),
        status: response.status,
        libraryCode,
      });
    }
    const headers = new Headers();
    keepCookiesAndRetryAfter(response, headers);
    return jsonResponse(result.body, result.status, headers);
  };

  const libraryUrl = (pathname: string, search = ''): string =>
    `${config.publicOrigin}${pathname}${search}`;

  const verifyEmail = async (c: Context<AppEnv>, url: URL): Promise<Response> => {
    const query = parseVerifyQuery(url.searchParams);
    if (!query) return c.redirect(INVALID_TOKEN_REDIRECT, 302);
    const search = `?token=${encodeURIComponent(query.token)}&callbackURL=${encodeURIComponent(VERIFY_EMAIL_PATH)}`;
    const headers = new Headers(c.req.raw.headers);
    const response = await callLibrary(
      c,
      new Request(libraryUrl(VERIFY_PATH, search), { headers }),
    );
    if (response.status < 300 || response.status >= 400) return finish(c, response);
    // Only the fixed target and the three documented error codes can leave this route.
    const location = response.headers.get('Location');
    const safe = new Headers(response.headers);
    safe.set('Location', isAllowedVerifyLocation(location) ? location : INVALID_TOKEN_REDIRECT);
    return new Response(null, { status: response.status, headers: safe });
  };

  const resetLink = async (c: Context<AppEnv>, token: string, url: URL): Promise<Response> => {
    const query = parseResetLink(token, url.searchParams);
    if (!query) return c.redirect(RESET_INVALID_TOKEN_REDIRECT, 302);
    const search = `?callbackURL=${encodeURIComponent(RESET_PASSWORD_PATH)}`;
    const headers = new Headers(c.req.raw.headers);
    const response = await callLibrary(
      c,
      new Request(libraryUrl(`${RESET_LINK_PREFIX}${query.token}`, search), { headers }),
    );
    if (response.status < 300 || response.status >= 400) return finish(c, response);
    // Only the relative token or error location is sent; the library's headers are not.
    const location = resetRedirectFor(
      response.headers.get('Location'),
      query.token,
      config.publicOrigin,
    );
    return new Response(null, { status: 302, headers: { Location: location } });
  };

  /** Answers before the library when a limiter refuses; the answer never reveals the limiter. */
  const checkLimiters = (c: Context<AppEnv>, path: string, email: string): Response | undefined => {
    const limitedRoute = EMAIL_LIMITED_ROUTES.get(path);
    if (limitedRoute !== undefined && emailSendLimiter && !emailSendLimiter.tryConsume(email)) {
      logger.info('email_send_limited', { requestId: c.get('requestId'), route: limitedRoute });
      return jsonResponse({}, 200, new Headers());
    }
    // A refused reservation (locked, or failures plus attempts in flight at the maximum) gets
    // exactly the answer of a wrong password. A taken one is settled by `trackSignIn`.
    if (path === SIGN_IN_PATH && signInThrottle && !signInThrottle.reserve(email)) {
      return jsonResponse(rewritten(401, 'invalid_credentials').body, 401, new Headers());
    }
    return undefined;
  };

  /**
   * Settles the reservation exactly once: a wrong password counts, a correct one, verified or not,
   * resets, and every other answer (or a failure here) just gives the reservation back.
   */
  const trackSignIn = async (
    c: Context<AppEnv>,
    email: string,
    response: Response,
  ): Promise<void> => {
    if (!signInThrottle) return;
    let settle = (): void => signInThrottle.release(email);
    try {
      if (response.status === 200) {
        settle = () => signInThrottle.recordSuccess(email);
      } else if (response.status === 401 || response.status === 403) {
        const code = await readLibraryCode(response.clone());
        if (response.status === 403 && code === 'EMAIL_NOT_VERIFIED') {
          settle = () => signInThrottle.recordSuccess(email);
        } else if (response.status === 401 && code === 'INVALID_EMAIL_OR_PASSWORD') {
          settle = () => {
            if (signInThrottle.recordFailure(email) === 'locked') {
              logger.info('sign_in_locked', { requestId: c.get('requestId') });
            }
          };
        }
      }
    } finally {
      settle();
    }
  };

  const postRoute = async (c: Context<AppEnv>, route: AllowedRoute): Promise<Response> => {
    const text = await c.req.text();
    const parsed = parseAuthBody(route.path, c.req.header('Content-Type'), text);
    const email = emailOf(parsed);
    if (email !== undefined) {
      const early = checkLimiters(c, route.path, email);
      if (early) return early;
    }
    // From here a sign-in holds a reservation; `trackSignIn` settles it, or the `finally` does when
    // building or calling the library request throws first.
    const reserved = email !== undefined && route.path === SIGN_IN_PATH ? email : undefined;
    let tracked = false;
    let response: Response;
    try {
      const headers = new Headers(c.req.raw.headers);
      headers.delete('Content-Length');
      headers.delete('Transfer-Encoding');
      headers.set('Content-Type', JSON_CONTENT_TYPE);
      const request = new Request(libraryUrl(route.path), {
        method: 'POST',
        headers,
        body: JSON.stringify(parsed),
      });
      response = await callLibrary(c, request);
      if (reserved !== undefined) {
        tracked = true;
        await trackSignIn(c, reserved, response);
      }
    } finally {
      if (reserved !== undefined && !tracked) signInThrottle?.release(reserved);
    }
    if (response.status >= 400) {
      const field = PASSWORD_ROUTES.get(route.path.slice(AUTH_BASE_PATH.length));
      return finish(c, response, field, route.path);
    }
    // The library success bodies hold the session token or a synthetic user: the client gets `{}`.
    const successHeaders = new Headers(response.headers);
    successHeaders.delete('Content-Length');
    return jsonResponse({}, response.status, successHeaders);
  };

  app.all(`${AUTH_BASE_PATH}/*`, (c) => {
    const url = new URL(c.req.url);
    const route = findAllowedRoute(c.req.method, url.pathname);
    if (!route) throw new NotFoundError();
    if (route.method === 'POST') return postRoute(c, route);
    const token = route.path === RESET_LINK_ROUTE_PATH ? resetLinkToken(url.pathname) : undefined;
    return token === undefined ? verifyEmail(c, url) : resetLink(c, token, url);
  });

  app.get(
    ME_PATH,
    async (c, next) => {
      c.header('Cache-Control', 'no-store');
      await next();
    },
    requireUser(auth),
    (c) => {
      const user = c.get('user');
      const body: MeResponse = {
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          emailVerified: user.emailVerified,
        },
        sessionExpiresAt: c.get('session').expiresAt.toISOString(),
      };
      return c.json(body);
    },
  );
}
