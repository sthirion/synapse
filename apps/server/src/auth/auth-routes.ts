import { z } from 'zod';
import type { Context } from 'hono';
import {
  approveEmailChangeRequest,
  changeEmailRequest,
  confirmEmailRequest,
  changePasswordRequest,
  deleteAccountRequest,
  requestPasswordResetRequest,
  resendVerificationRequest,
  resetPasswordRequest,
  signInRequest,
  signUpRequest,
  updateDisplayNameRequest,
  type ApiError,
  type ApproveEmailChangeRequest,
  type ChangeEmailRequest,
  type ConfirmEmailRequest,
  type MeResponse,
  type SignUpOptionsResponse,
  type SignUpRequest,
} from '@synapse/shared';
import type { Config } from '../config.js';
import {
  NotFoundError,
  OwnsSharedWorkspacesError,
  PASSWORD_REJECTED_MESSAGE,
  PasswordRejectedError,
  UnauthenticatedError,
  ValidationError,
  toDetails,
} from '../errors.js';
import type { Logger } from '../logger.js';
import type { App } from '../app.js';
import type { AppEnv, AuthUser } from '../middleware.js';
import { REQUEST_ID_HEADER } from '../request-id.js';
import {
  ACCOUNT_PATH,
  ALLOWED_AUTH_ROUTES,
  APPROVE_REQUEST_TYPE,
  AUTH_BASE_PATH,
  CHANGE_EMAIL_APPROVED_PATH,
  CHANGE_EMAIL_CHANGED_PATH,
  RESET_LINK_ROUTE_PATH,
  RESET_PASSWORD_PATH,
  VERIFY_EMAIL_PATH,
  VERIFY_REQUEST_TYPE,
  isInviteCallback,
  requestTypeOf,
  type AllowedRoute,
  type AuthGateway,
} from './auth.js';
import type { LinkRead } from './email-links.js';
import type { SignInThrottle } from './limits.js';
import { OWNS_SHARED_WORKSPACES_LIBRARY_CODE } from './delete-user-hook.js';
import { PASSWORD_REJECTED_CODES, PASSWORD_ROUTES, type PasswordField } from './password-hook.js';
import { requireUser } from './require-user.js';
import type { SignUpGate } from './sign-up-gate.js';

export const ME_PATH = '/api/me';
export const SIGN_UP_OPTIONS_PATH = '/api/sign-up-options';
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
const CHANGE_PASSWORD_PATH = `${AUTH_BASE_PATH}/change-password`;
const UPDATE_USER_PATH = `${AUTH_BASE_PATH}/update-user`;
const CHANGE_EMAIL_PATH = `${AUTH_BASE_PATH}/change-email`;
const DELETE_USER_PATH = `${AUTH_BASE_PATH}/delete-user`;
/** Our own routes under the mount: the pages behind the mailed links post to them. */
export const CONFIRM_EMAIL_PATH = `${AUTH_BASE_PATH}/verify-email`;
export const APPROVE_EMAIL_CHANGE_PATH = `${AUTH_BASE_PATH}/approve-email-change`;
/** Routes that answer `401 unauthenticated` before the body is looked at. */
const SESSION_REQUIRED_PATHS: ReadonlySet<string> = new Set([
  CHANGE_PASSWORD_PATH,
  UPDATE_USER_PATH,
  CHANGE_EMAIL_PATH,
  DELETE_USER_PATH,
]);
/** Routes whose library `INVALID_PASSWORD` means the current password is wrong. */
const CURRENT_PASSWORD_PATHS: ReadonlySet<string> = new Set([
  CHANGE_PASSWORD_PATH,
  DELETE_USER_PATH,
]);
const CHANGE_EMAIL_INVALID_TOKEN_REDIRECT = `${ACCOUNT_PATH}?error=INVALID_TOKEN`;
export const CHANGE_EMAIL_ERROR_CODES = [
  'TOKEN_EXPIRED',
  'INVALID_TOKEN',
  'USER_NOT_FOUND',
  'INVALID_USER',
] as const;
const RESET_INVALID_TOKEN_REDIRECT = `${RESET_PASSWORD_PATH}?error=INVALID_TOKEN`;
export const MAX_RESET_TOKEN_LENGTH = 256;
const RESET_TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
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
  [CHANGE_PASSWORD_PATH]: changePasswordRequest,
  [UPDATE_USER_PATH]: updateDisplayNameRequest,
  [CHANGE_EMAIL_PATH]: changeEmailRequest,
  [DELETE_USER_PATH]: deleteAccountRequest,
  [CONFIRM_EMAIL_PATH]: confirmEmailRequest,
  [APPROVE_EMAIL_CHANGE_PATH]: approveEmailChangeRequest,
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
  [CHANGE_PASSWORD_PATH, 'newPassword'],
]);

function isJsonContentType(contentType: string | null | undefined): boolean {
  const mediaType = (contentType ?? '').split(';')[0]?.trim().toLowerCase();
  return mediaType === JSON_CONTENT_TYPE;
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

/** The `requestType` claim each callback of `GET /verify-email` accepts; undefined means none. */
const REQUEST_TYPE_BY_CALLBACK: ReadonlyMap<string, string | undefined> = new Map([
  [VERIFY_EMAIL_PATH, undefined],
  [CHANGE_EMAIL_APPROVED_PATH, APPROVE_REQUEST_TYPE],
  [CHANGE_EMAIL_CHANGED_PATH, VERIFY_REQUEST_TYPE],
]);

const INVITE_NEXT_PREFIX = `${VERIFY_EMAIL_PATH}?next=`;

function isKnownCallback(callback: string): boolean {
  return REQUEST_TYPE_BY_CALLBACK.has(callback) || isInviteCallback(callback);
}

/**
 * The one callback of a followed verify link when it is one of the three fixed ones or an invite
 * callback (matched as one exact string, never decoded).
 */
export function verifyCallbackOf(search: URLSearchParams): string | undefined {
  const callbacks = search.getAll('callbackURL');
  const [callback] = callbacks;
  return callbacks.length === 1 && callback !== undefined && isKnownCallback(callback)
    ? callback
    : undefined;
}

/**
 * The error callback of a link that names no single callback: a token whose claim says it is a
 * change-email token goes to the account page, anything else to the sign-up page. The claim is
 * unsigned and only picks this location; the library is not called.
 */
export function unnamedCallbackOf(search: URLSearchParams): string {
  if (search.getAll('callbackURL').length === 1) return VERIFY_EMAIL_PATH;
  const requestType = requestTypeOf(search.get('token') ?? '');
  return requestType === APPROVE_REQUEST_TYPE || requestType === VERIFY_REQUEST_TYPE
    ? CHANGE_EMAIL_APPROVED_PATH
    : VERIFY_EMAIL_PATH;
}

/** True when a token with this `requestType` claim may be used with this callback. */
export function callbackMatchesRequestType(
  callback: string,
  requestType: string | undefined,
): boolean {
  // An invite callback is not in the map: it takes only sign-up tokens, whose claim is absent.
  return isKnownCallback(callback) && REQUEST_TYPE_BY_CALLBACK.get(callback) === requestType;
}

/**
 * The error location of a callback; the sign-up callback keeps its own page and an invite callback
 * keeps its `next` value (copied unchanged) after the `error` parameter.
 */
export function verifyErrorLocation(callback: string, code: string): string {
  if (isInviteCallback(callback)) {
    return `${VERIFY_EMAIL_PATH}?error=${code}&next=${callback.slice(INVITE_NEXT_PREFIX.length)}`;
  }
  return callback === VERIFY_EMAIL_PATH
    ? `${VERIFY_EMAIL_PATH}?error=${code}`
    : `${ACCOUNT_PATH}?error=${code}`;
}

/** The fixed callbacks are the only values accepted, so no query value can steer the redirect. */
export function parseVerifyQuery(
  search: URLSearchParams,
): { token: string; callback: string } | undefined {
  const tokens = search.getAll('token');
  const callback = verifyCallbackOf(search);
  const [token] = tokens;
  if (tokens.length !== 1 || callback === undefined) return undefined;
  if (!token || token.length > MAX_VERIFICATION_TOKEN_LENGTH) return undefined;
  return { token, callback };
}

/**
 * Throws a validation failure on `newEmail` when it is the session's own address. The library has
 * no error code for this case, so the check is made here and never on its message text.
 */
export function assertNewEmailDiffers(parsed: unknown, currentEmail: string): void {
  const newEmail = (parsed as { newEmail?: unknown } | null)?.newEmail;
  if (typeof newEmail !== 'string') return;
  if (newEmail.trim().toLowerCase() === currentEmail.trim().toLowerCase()) {
    throw new ValidationError([
      { path: 'newEmail', message: 'Must differ from the current email.' },
    ]);
  }
}

/**
 * The relative redirect for the library's answer to a change-email link: the callback itself on
 * success, `/account?error=<CODE>` for one of the known codes, the invalid-token error otherwise.
 */
export function changeEmailRedirectFor(
  location: string | null,
  callback: string,
  publicOrigin: string,
): string {
  if (location === null) return CHANGE_EMAIL_INVALID_TOKEN_REDIRECT;
  let target: URL;
  try {
    target = new URL(location, publicOrigin);
  } catch {
    return CHANGE_EMAIL_INVALID_TOKEN_REDIRECT;
  }
  if (target.origin !== publicOrigin || target.pathname !== ACCOUNT_PATH) {
    return CHANGE_EMAIL_INVALID_TOKEN_REDIRECT;
  }
  const relative = `${target.pathname}${target.search}`;
  if (relative === callback) return callback;
  const code = target.searchParams.get('error');
  const known = CHANGE_EMAIL_ERROR_CODES.find((candidate) => candidate === code);
  return known === undefined
    ? CHANGE_EMAIL_INVALID_TOKEN_REDIRECT
    : `${ACCOUNT_PATH}?error=${known}`;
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

/** Where a verification link leads: the page that asks for the password. */
export function confirmLocation(token: string, callback: string): string {
  const next = isInviteCallback(callback)
    ? `&next=${callback.slice(INVITE_NEXT_PREFIX.length)}`
    : '';
  return `${VERIFY_EMAIL_PATH}?token=${encodeURIComponent(token)}${next}`;
}

const invalidLink = () => rewritten(400, 'invalid_token');

const MESSAGES = {
  invalid_token: 'The reset link is invalid or has expired.',
  invalid_credentials: 'Invalid email or password.',
  invalid_current_password: 'Current password is incorrect.',
  unauthenticated: 'Authentication required.',
  email_not_verified: 'Email address not verified.',
  validation_failed: 'Request is invalid.',
  origin_rejected: 'Origin not allowed.',
  rate_limited: 'Too many requests.',
  owns_shared_workspaces: new OwnsSharedWorkspacesError().message,
  internal_error: 'An unexpected error occurred.',
} as const;

export interface RewrittenError {
  status: 400 | 401 | 403 | 409 | 429 | 500;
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
  // The same library code means a wrong password elsewhere, so only these two routes answer it.
  if (
    status === 400 &&
    libraryCode === 'INVALID_PASSWORD' &&
    path !== undefined &&
    CURRENT_PASSWORD_PATHS.has(path)
  ) {
    return rewritten(400, 'invalid_current_password');
  }
  if (status === 401 && libraryCode === 'UNAUTHORIZED') {
    return rewritten(401, 'unauthenticated');
  }
  if (status === 401 && libraryCode === 'INVALID_EMAIL_OR_PASSWORD') {
    return rewritten(401, 'invalid_credentials');
  }
  if (status === 403 && libraryCode === 'EMAIL_NOT_VERIFIED') {
    return rewritten(403, 'email_not_verified');
  }
  if (
    status === 409 &&
    libraryCode === OWNS_SHARED_WORKSPACES_LIBRARY_CODE &&
    path === DELETE_USER_PATH
  ) {
    return rewritten(409, 'owns_shared_workspaces');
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

export interface AuthRoutesOptions {
  auth: AuthGateway;
  config: Config;
  logger: Logger;
  /** Per account sign-in lockout; absent means no lockout (test seam). */
  signInThrottle?: SignInThrottle | undefined;
  /** Per account lockout of wrong current passwords; absent means none (test seam). */
  currentPasswordThrottle?: SignInThrottle | undefined;
  links: EmailLinks;
  /** Who may create an account: the sign-up code or an invitation. */
  signUpGate: SignUpGate;
}

/** What the routes need to know about mailed links; `createEmailLinks` is the real one. */
export interface EmailLinks {
  read(token: string): LinkRead;
  isPending(token: string): boolean;
  consume(token: string): void;
  isVerified(email: string): boolean;
  passwordMatches(email: string, password: string): Promise<boolean>;
  isEmailTaken(email: string, exceptUserId: string): boolean;
  /**
   * Mails the current address the approve link for an address that is already in use, so the inbox
   * does not show which addresses have an account. Approving it changes nothing.
   */
  sendApprovalForTaken(user: AuthUser, newEmail: string, request: Request): Promise<void>;
}

export const CONFIRM_EMAIL_PAGE_PATH = '/account/confirm-email';

function emailOf(parsed: unknown): string | undefined {
  const email = (parsed as { email?: unknown } | null)?.email;
  return typeof email === 'string' ? email : undefined;
}

export function registerAuthRoutes(
  app: App,
  {
    auth,
    config,
    logger,
    signInThrottle,
    currentPasswordThrottle,
    links,
    signUpGate,
  }: AuthRoutesOptions,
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

  /** Calls the library's link route with the visitor's cookies. */
  const followLink = (c: Context<AppEnv>, token: string, callback: string): Promise<Response> => {
    const search = `?token=${encodeURIComponent(token)}&callbackURL=${encodeURIComponent(callback)}`;
    const headers = new Headers(c.req.raw.headers);
    headers.delete('Content-Length');
    headers.delete('Content-Type');
    headers.delete('Transfer-Encoding');
    headers.set(REQUEST_ID_HEADER, c.get('requestId'));
    return callLibrary(c, new Request(libraryUrl(VERIFY_PATH, search), { headers }));
  };

  const readBody = async (c: Context<AppEnv>, path: string): Promise<unknown> =>
    parseAuthBody(path, c.req.header('Content-Type'), await c.req.text());

  /** `{}` with the library's cookies when it redirected to the success target, else 400. */
  const linkAnswer = (response: Response, callback: string): Response => {
    const location = response.headers.get('Location') ?? '';
    if (location !== callback) return jsonResponse(invalidLink().body, 400, new Headers());
    const headers = new Headers();
    keepCookiesAndRetryAfter(response, headers);
    return jsonResponse({}, 200, headers);
  };

  const confirmEmail = async (c: Context<AppEnv>): Promise<Response> => {
    const body = (await readBody(c, CONFIRM_EMAIL_PATH)) as ConfirmEmailRequest;
    const link = links.read(body.token);
    if (!link.ok || link.claims.requestType !== undefined || link.claims.updateTo !== undefined) {
      return jsonResponse(invalidLink().body, 400, new Headers());
    }
    const { email } = link.claims;
    // A used link checks no further password, so its holder cannot keep asking for that work.
    if (links.isVerified(email)) {
      return jsonResponse(invalidLink().body, 400, new Headers());
    }
    const refused = jsonResponse(rewritten(401, 'invalid_credentials').body, 401, new Headers());
    // The same budget as sign-in: this is another place to guess the password.
    if (signInThrottle && !signInThrottle.reserve(email)) return refused;
    let settled = false;
    try {
      const matches = await links.passwordMatches(email, body.password);
      settled = true;
      if (!matches) {
        signInThrottle?.recordFailure(email);
        return refused;
      }
      signInThrottle?.recordSuccess(email);
    } finally {
      if (!settled) signInThrottle?.release(email);
    }
    const response = await followLink(c, body.token, VERIFY_EMAIL_PATH);
    return linkAnswer(response, VERIFY_EMAIL_PATH);
  };

  const approveEmailChange = async (c: Context<AppEnv>): Promise<Response> => {
    const { token } = (await readBody(c, APPROVE_EMAIL_CHANGE_PATH)) as ApproveEmailChangeRequest;
    const link = links.read(token);
    const claims = link.ok ? link.claims : undefined;
    if (
      claims?.requestType !== APPROVE_REQUEST_TYPE ||
      claims.updateTo === undefined ||
      claims.userId === undefined ||
      !links.isPending(token)
    ) {
      return jsonResponse(invalidLink().body, 400, new Headers());
    }
    // Refused before the link is used up, so the account it belongs to can still approve it.
    const session = await auth.getSession(c.req.raw.headers);
    if (session && session.user.id !== claims.userId) {
      return jsonResponse(invalidLink().body, 400, new Headers());
    }
    links.consume(token);
    // Answered like a success, so approving does not show that the address is in use.
    if (links.isEmailTaken(claims.updateTo, claims.userId)) {
      return jsonResponse({}, 200, new Headers());
    }
    const response = await followLink(c, token, CHANGE_EMAIL_APPROVED_PATH);
    return linkAnswer(response, CHANGE_EMAIL_APPROVED_PATH);
  };

  const verifyEmail = async (c: Context<AppEnv>, url: URL): Promise<Response> => {
    const query = parseVerifyQuery(url.searchParams);
    if (!query) {
      const named = verifyCallbackOf(url.searchParams) ?? unnamedCallbackOf(url.searchParams);
      return c.redirect(verifyErrorLocation(named, 'INVALID_TOKEN'), 302);
    }
    // Each callback takes only its own token type; the library binds neither to the other.
    if (!callbackMatchesRequestType(query.callback, requestTypeOf(query.token))) {
      return c.redirect(verifyErrorLocation(query.callback, 'INVALID_TOKEN'), 302);
    }
    // Opening a link changes nothing: a mail scanner opens links too. Sign-up and approval links
    // lead to a page that asks for the password or a press of a button.
    const link = links.read(query.token);
    if (!link.ok) return c.redirect(verifyErrorLocation(query.callback, link.code), 302);
    const isApproval = query.callback === CHANGE_EMAIL_APPROVED_PATH;
    if (query.callback === VERIFY_EMAIL_PATH || isInviteCallback(query.callback)) {
      return c.redirect(confirmLocation(query.token, query.callback), 302);
    }
    if (!links.isPending(query.token)) {
      return c.redirect(verifyErrorLocation(query.callback, 'INVALID_TOKEN'), 302);
    }
    if (isApproval) {
      const page = `${CONFIRM_EMAIL_PAGE_PATH}?token=${encodeURIComponent(query.token)}`;
      return c.redirect(page, 302);
    }
    const response = await followLink(c, query.token, query.callback);
    // A change-email link only ever answers with a redirect, also when the library failed.
    const redirected = response.status >= 300 && response.status < 400;
    if (!redirected && !thrown.has(response)) {
      logger.error('auth_library_error', {
        requestId: c.get('requestId'),
        status: response.status,
        libraryCode: await readLibraryCode(response),
      });
    }
    const changeHeaders = new Headers();
    if (redirected) keepCookiesAndRetryAfter(response, changeHeaders);
    changeHeaders.set(
      'Location',
      redirected
        ? changeEmailRedirectFor(
            response.headers.get('Location'),
            query.callback,
            config.publicOrigin,
          )
        : CHANGE_EMAIL_INVALID_TOKEN_REDIRECT,
    );
    const succeeded = redirected && changeHeaders.get('Location') === query.callback;
    if (succeeded) links.consume(query.token);
    return new Response(null, { status: 302, headers: changeHeaders });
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

  /**
   * A refused reservation (locked, or failures plus attempts in flight at the maximum) gets exactly
   * the answer of a wrong password. A taken one is settled by `trackSignIn`.
   */
  const checkThrottle = (path: string, email: string): Response | undefined => {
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

  /** A wrong current password counts, success resets, anything else gives the try back. */
  const trackCurrentPassword = async (email: string, response: Response): Promise<void> => {
    if (!currentPasswordThrottle) return;
    if (response.status === 200) return currentPasswordThrottle.recordSuccess(email);
    const wrong =
      response.status === 400 && (await readLibraryCode(response.clone())) === 'INVALID_PASSWORD';
    if (wrong) currentPasswordThrottle.recordFailure(email);
    else currentPasswordThrottle.release(email);
  };

  const postRoute = async (c: Context<AppEnv>, route: AllowedRoute): Promise<Response> => {
    // The session comes first, so a request without one never reaches validation or the library.
    let sessionUser: AuthUser | undefined;
    if (SESSION_REQUIRED_PATHS.has(route.path)) {
      const found = await auth.getSession(c.req.raw.headers);
      if (!found) throw new UnauthenticatedError();
      sessionUser = found.user;
    }
    const sessionEmail = sessionUser?.email;
    const text = await c.req.text();
    let parsed = parseAuthBody(route.path, c.req.header('Content-Type'), text);
    // Before any other sign-up work: a refused request reaches neither the library nor its hooks.
    if (route.path === SIGN_UP_PATH) {
      parsed = signUpGate.admit(parsed as SignUpRequest, c.req.raw.headers);
    }
    if (route.path === CHANGE_EMAIL_PATH && sessionEmail !== undefined) {
      assertNewEmailDiffers(parsed, sessionEmail);
    }
    const email = emailOf(parsed);
    if (email !== undefined) {
      const early = checkThrottle(route.path, email);
      if (early) return early;
    }
    const guessed = CURRENT_PASSWORD_PATHS.has(route.path) ? sessionEmail : undefined;
    if (
      guessed !== undefined &&
      currentPasswordThrottle &&
      !currentPasswordThrottle.reserve(guessed)
    ) {
      return jsonResponse(rewritten(400, 'invalid_current_password').body, 400, new Headers());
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
      headers.set(REQUEST_ID_HEADER, c.get('requestId'));
      const request = new Request(libraryUrl(route.path), {
        method: 'POST',
        headers,
        body: JSON.stringify(parsed),
      });
      response = await callLibrary(c, request);
      if (guessed !== undefined) await trackCurrentPassword(guessed, response);
      if (route.path === CHANGE_EMAIL_PATH && response.status === 200 && sessionUser) {
        const { newEmail } = parsed as ChangeEmailRequest;
        if (links.isEmailTaken(newEmail, sessionUser.id)) {
          await links.sendApprovalForTaken(sessionUser, newEmail, request);
        }
      }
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

  app.get(SIGN_UP_OPTIONS_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    const body: SignUpOptionsResponse = { codeRequired: signUpGate.codeRequired };
    return c.json(body);
  });

  app.post(CONFIRM_EMAIL_PATH, confirmEmail);
  app.post(APPROVE_EMAIL_CHANGE_PATH, approveEmailChange);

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
