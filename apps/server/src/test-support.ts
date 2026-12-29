import { createHash, createHmac } from 'node:crypto';
import { APPROVE_EMAIL_CHANGE_PATH } from './auth/auth-routes.js';
import type { Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type SqliteConnection from 'better-sqlite3';
import { afterEach, expect } from 'vitest';
import { createApp, type App } from './app.js';
import { createAuth, createAuthGateway, type AuthGateway } from './auth/auth.js';
import { EmailSendLimiter, SignInThrottle } from './auth/limits.js';
import { SignUpCodeLimiter } from './auth/sign-up-gate.js';
import { createConfiguredPasswordPolicy } from './auth/password-policy.js';
import type { ImagePipeline } from './images/image-pipeline.js';
import type { ImageReferenceRegistry } from './images/image-references.js';
import type { ImageStore } from './images/image-store.js';
import { ImageUploadLimiter } from './images/image-upload-limiter.js';
import type { JoinCodePicker } from './live/join-code.js';
import { FailedTryLimiter } from './live/limits.js';
import { endSessionsOfDeletedUser } from './live/account-deletion.js';
import { SessionManager } from './live/session-manager.js';
import { createSessionRepository } from './live/session-repository.js';
import { PresentationCopyLimiter } from './presentations/presentation-copy-limiter.js';
import { CreateWorkspaceLimiter } from './workspaces/limits.js';
import { InvitationIpLimiter, InvitationLimiter } from './workspaces/invitation-limits.js';
import {
  createInvitationRepository,
  type InvitationRepository,
} from './workspaces/invitation-repository.js';
import { createWorkspaceRepository } from './workspaces/workspace-repository.js';
import { WorkspaceService } from './workspaces/workspace-service.js';
import { loadConfig, type Config } from './config.js';
import { createDatabase, type Database } from './db/database.js';
import { runMigrations } from './db/migrate.js';
import { openSqlite } from './db/sqlite.js';
import { createLogger, type Logger } from './logger.js';
import { createMailService, createMailTransport } from './mail/mail-service.js';
import {
  createOutboxStore,
  createOutboxTransport,
  type OutboxMessage,
  type OutboxStore,
} from './mail/outbox-transport.js';
import type { MailKind, MailService } from './mail/types.js';

/** Shared by tests only (excluded from the build): an in-memory database with every migration applied. */
export function createTestDatabase(): { db: Database; sqlite: SqliteConnection.Database } {
  const sqlite = openSqlite(':memory:');
  runMigrations(sqlite);
  return { db: createDatabase(sqlite), sqlite };
}

/** A migrated database on a file (a restart reopens the same file); close `sqlite` to stop it. */
export function createFileTestDatabase(dbPath: string): {
  db: Database;
  sqlite: SqliteConnection.Database;
} {
  const sqlite = openSqlite(dbPath);
  runMigrations(sqlite);
  return { db: createDatabase(sqlite), sqlite };
}

/** `PostExtra` headers for a client IP as the library reads it (one single-value `X-Forwarded-For`). */
export function forwardedFor(ip: string): { headers: Record<string, string> } {
  return { headers: { 'X-Forwarded-For': ip } };
}

/** A new documentation-range IP per call (198.51.100.x and 198.51.101.x), so no per-IP rule applies. */
export function createIpSource(): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `198.51.${100 + Math.floor(counter / 250)}.${(counter % 250) + 1}`;
  };
}

/**
 * The needles that appear in the recorded log lines or response bodies (AC-012): any given value in
 * any case, plus any 64-character hex string (the shape of a limiter key).
 */
export function findLeaks(
  harness: { lines: string[]; bodies: string[] },
  values: string[],
): string[] {
  const text = [...harness.lines, ...harness.bodies].join('\n').toLowerCase();
  const leaks = values.filter((value) => text.includes(value.toLowerCase()));
  if (/[0-9a-f]{64}/.test(text)) leaks.push('64-character hex key');
  // Every IP the tests hand out (`createIpSource` and the 203.0.113.x documentation range).
  const ips = text.match(/\b(?:198\.51\.\d+|203\.0\.113)\.\d+\b/g);
  if (ips) leaks.push(...new Set(ips));
  return leaks;
}

/**
 * Registers an `afterEach` that fails when a tracked harness recorded any of `values` (or any test
 * IP or limiter key, see `findLeaks`); returns the function that tracks a harness.
 */
export function trackHarnesses(
  values: string[],
): <Tracked extends AuthHarness>(h: Tracked) => Tracked {
  const tracked: AuthHarness[] = [];
  afterEach(() => {
    const leaks = tracked.flatMap((h) => findLeaks(h, values));
    tracked.length = 0;
    expect(leaks).toEqual([]);
  });
  return (h) => {
    tracked.push(h);
    return h;
  };
}

/** The body of a verification-mail resend for an address. */
export const resendBody = (email: string): { email: string; callbackURL: string } => ({
  email,
  callbackURL: '/verify-email',
});

/** The mail service the server builds: the configured transport around the shared outbox. */
export function createTestMail(config: Config, logger: Logger, outbox: OutboxStore): MailService {
  return createMailService(createMailTransport(config, logger, outbox), logger);
}

export const TEST_ORIGIN = 'http://localhost:3300';
export const TEST_AUTH_SECRET = 'integration-secret-Qx71-0123456789-abcdefgh';
export const TEST_PASSWORD = 'correct-horse-Zk93-staple';
export const TEST_EMAIL = 'ada@example.com';
export const TEST_NAME = 'Ada';
export const WRONG_PASSWORD = 'wrong-password-Pq12-zzz';
export const OTHER_PASSWORD = 'another-password-Mn45';
export const UNKNOWN_EMAIL = 'nobody@example.com';
export const OTHER_EMAIL = 'grace@example.com';
/** Full-width "ada": the shared email schema rejects it (non-ASCII), its NFKC form is `ada@example.com`. */
export const FULL_WIDTH_EMAIL = '\uFF41\uFF44\uFF41@example.com';
/** A documentation-range client IP shared by the rate-limit specs. */
export const TEST_IP = '203.0.113.7';
/** The start of the injectable clock of the limiter specs. */
export const TEST_START = 1_700_000_000_000;
export const MINUTE_MS = 60_000;

/** Response headers without the ones that differ on every request, sorted for comparison. */
export function headersWithoutVolatile(response: Response): [string, string][] {
  return [...response.headers.entries()]
    .filter(([name]) => !['x-request-id', 'date'].includes(name.toLowerCase()))
    .sort(([a], [b]) => a.localeCompare(b));
}

export const SIGN_UP_PATH = '/api/auth/sign-up/email';
export const SIGN_IN_PATH = '/api/auth/sign-in/email';
export const SIGN_OUT_PATH = '/api/auth/sign-out';
export const RESEND_PATH = '/api/auth/send-verification-email';
export const VERIFY_PATH = '/api/auth/verify-email';
export const ME_PATH = '/api/me';
export const REQUEST_RESET_PATH = '/api/auth/request-password-reset';
export const RESET_PASSWORD_PATH = '/api/auth/reset-password';
export const RESET_PAGE_PATH = '/reset-password';

/** The body of a password reset request for an address. */
export const resetRequestBody = (email: string): { email: string; redirectTo: string } => ({
  email,
  redirectTo: RESET_PAGE_PATH,
});

/** `GET /api/me` with a session cookie, kept out of the recorded bodies (it answers the address). */
export const meOf = (h: { app: App }, cookie: string): Promise<Response> | Response =>
  h.app.request(ME_PATH, { headers: { Cookie: cookie } });

/** Lets the pending (not awaited) mail sends settle; polls with `setImmediate`, never sleeps. */
export async function waitForMails(
  h: { mailsOf: (email: string, kind?: MailKind) => OutboxMessage[] },
  email: string,
  kind: MailKind,
  count: number,
): Promise<OutboxMessage[]> {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const found = h.mailsOf(email, kind);
    if (found.length >= count) return found;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`expected ${count} ${kind} mail(s) for the address`);
}

/** The newest reset link of an address: the path and query a browser follows, and its raw token. */
export function resetLinkOf(
  h: { mailsOf: (email: string, kind?: MailKind) => OutboxMessage[] },
  email: string,
): { url: string; path: string; token: string } {
  const url = h.mailsOf(email, 'reset-password').at(-1)?.links[0];
  if (!url) throw new Error('no reset mail');
  const parsed = new URL(url);
  const token = decodeURIComponent(parsed.pathname.slice(parsed.pathname.lastIndexOf('/') + 1));
  return { url, path: `${parsed.pathname}${parsed.search}`, token };
}

/** Acceptable passwords for a reset (not common, not breached, 15+ code points). */
export const NEW_PASSWORD = 'fresh-staple-Hq47-battery';
export const SECOND_PASSWORD = 'second-staple-Wd58-battery';
/** The query of a mailed reset link. */
export const LINK_QUERY = `callbackURL=${encodeURIComponent(RESET_PAGE_PATH)}`;
export const HIBP_RANGE_URL = 'https://api.pwnedpasswords.com/range/';

const sha1Of = (password: string): string =>
  createHash('sha1').update(password.normalize('NFKC'), 'utf8').digest('hex').toUpperCase();

/** A range API stub that lists the given passwords as breached. */
export function hibpStub(breached: string[]): (url: string) => Promise<Response> {
  return (url) => {
    const prefix = url.slice(HIBP_RANGE_URL.length);
    const lines = breached
      .filter((password) => sha1Of(password).startsWith(prefix))
      .map((password) => `${sha1Of(password).slice(5)}:7`);
    return Promise.resolve(
      new Response(['0'.repeat(35) + ':0', ...lines].join('\r\n'), { status: 200 }),
    );
  };
}

/** Lets pending (not awaited) work settle for one macrotask. */
export const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Requests a reset and returns the raw token of the newly mailed link. */
export async function requestResetToken(
  h: AuthHarness,
  email: string = TEST_EMAIL,
  extra?: PostExtra,
): Promise<string> {
  const before = h.mailsOf(email, 'reset-password').length;
  const response = await h.post(REQUEST_RESET_PATH, resetRequestBody(email), extra);
  expect(response.status).toBe(200);
  await waitForMails(h, email, 'reset-password', before + 1);
  return resetLinkOf(h, email).token;
}

export const TEST_HOST = '127.0.0.1';

/** A TCP port that was free a moment ago (the probe server is closed before returning). */
export async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, TEST_HOST, resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** Closes an HTTP server and drops its open connections so the close callback fires. */
export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

export const PRODUCTION_SMTP_ENV = {
  MAIL_TRANSPORT: 'smtp',
  MAIL_FROM: 'Synapse <noreply@example.com>',
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: 'user-Qx71-distinct',
  SMTP_PASSWORD: 'pw-Zk93-distinct',
};

export interface AuthHarnessOptions {
  nodeEnv?: 'development' | 'test' | 'production';
  /** Replaces the mail service (for example one whose transport fails). */
  mail?: (logger: Logger, outbox: OutboxStore) => MailService;
  /**
   * `'off'` (default) disables the library limiter, the email limiter and the throttle, so older
   * suites keep their assertions; `'on'` runs all three as in production.
   */
  limits?: 'on' | 'off';
  /** The clock of the email limiter and the throttle (the library limiter uses `Date.now`). */
  now?: () => number;
  /** A database from `createFileTestDatabase`; defaults to a fresh in-memory one. */
  database?: { db: Database; sqlite: SqliteConnection.Database };
  /** Awaited before every call into the library, so a test can hold requests inside it. */
  beforeLibrary?: (request: Request) => Promise<void> | void;
  /** Wraps or replaces the invitation repository, for example with one that throws mid-write. */
  invitationRepository?: (real: InvitationRepository) => InvitationRepository;
  /** Replaces the personal-workspace step of the sign-up hook, for example one that throws. */
  onUserCreated?: (userId: string) => void;
  /** Mounts extra routes, for example one protected with `requireUser`. */
  routes?: (app: App, auth: AuthGateway) => void;
  /** `DATA_DIR` of the config: give every test that stores a file its own `mkdtemp` folder. */
  dataDir?: string;
  /** The image upload limits; default off, like the other limiters (`limits: 'on'` turns it on). */
  imageUploadLimiter?: ImageUploadLimiter | false | 'app-default';
  /** The duplicate and copy rate limit; default off, like the other limiters. */
  presentationCopyLimiter?: PresentationCopyLimiter | false | 'app-default';
  imagePipeline?: ImagePipeline;
  imageStore?: ImageStore;
  imageReferences?: ImageReferenceRegistry;
  /** `SIGNUP_CODE` of the config; default unset (open sign-up). */
  signUpCode?: string;
  /** The limit of refused sign-up codes; default a new one on the clock of `now`. Always on. */
  signUpCodeLimiter?: SignUpCodeLimiter;
  /** `SESSION_MAX_PARTICIPANTS` of the config; default unset (500). */
  maxParticipants?: number;
  /** The active sessions, so a test can ask what it holds. */
  sessionManager?: SessionManager;
  /** Replaces the random join code. */
  pickJoinCode?: JoinCodePicker;
  /** HIBP settings; the harness never reaches the network: its default fetch answers a miss. */
  hibp?: {
    /** Defaults to the config default (off when `NODE_ENV=test`). */
    enabled?: boolean;
    /** Replaces the stub; every call is still recorded in `hibpCalls`. */
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
    timeoutMs?: number;
  };
}

export interface HibpCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal | null | undefined;
}

export interface PostExtra {
  /** `null` sends no Origin header. */
  origin?: string | null;
  headers?: Record<string, string>;
  contentType?: string;
}

export interface ParsedCookie {
  name: string;
  value: string;
  attributes: Map<string, string>;
}

export interface SessionRow {
  id: string;
  user_id: string;
  token: string;
  expires_at: number;
}

export function parseSetCookie(setCookie: string): ParsedCookie {
  const [pair = '', ...rest] = setCookie.split(';').map((part) => part.trim());
  const separator = pair.indexOf('=');
  const attributes = new Map<string, string>();
  for (const part of rest) {
    const index = part.indexOf('=');
    const key = (index === -1 ? part : part.slice(0, index)).toLowerCase();
    attributes.set(key, index === -1 ? '' : part.slice(index + 1));
  }
  return { name: pair.slice(0, separator), value: pair.slice(separator + 1), attributes };
}

/** The `name=value` pair of the first session cookie in a response, or undefined. */
export function sessionCookiePair(response: Response): string | undefined {
  const cookie = response.headers.getSetCookie().find((entry) => /session_token=/.test(entry));
  return cookie?.split(';')[0];
}

/** The one cookie a response sets; fails when it sets none or several (no other cookie may appear). */
export function onlyCookie(response: Response): ParsedCookie {
  const cookies = response.headers.getSetCookie();
  if (cookies.length !== 1)
    throw new Error(`expected exactly one Set-Cookie, got ${cookies.length}`);
  return parseSetCookie(cookies[0] ?? '');
}

/** An HS256 token shaped like the library's verification token, signed with any secret and time. */
export function forgeVerificationToken(options: {
  secret: string;
  email: string;
  issuedAt: number;
  expiresAt: number;
  userId?: string;
}): string {
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({
    email: options.email,
    ...(options.userId ? { userId: options.userId } : {}),
    iat: options.issuedAt,
    exp: options.expiresAt,
  });
  const signature = createHmac('sha256', options.secret)
    .update(`${head}.${payload}`)
    .digest('base64url');
  return `${head}.${payload}.${signature}`;
}

/** Changes the first character of the signature part of a `a.b.c` token or `value.signature` cookie. */
export function tamperLastSegment(value: string): string {
  const index = value.lastIndexOf('.') + 1;
  const replacement = value[index] === 'A' ? 'B' : 'A';
  return `${value.slice(0, index)}${replacement}${value.slice(index + 1)}`;
}

/**
 * The real app: the real auth library on a migrated in-memory database, with the real outbox
 * transport. Every log line and response body is recorded so tests can search them.
 */
export function createAuthHarness(options: AuthHarnessOptions = {}) {
  const nodeEnv = options.nodeEnv ?? 'test';
  const lines: string[] = [];
  const bodies: string[] = [];
  const logger = createLogger({ level: 'debug', write: (line) => lines.push(line) });
  const config = loadConfig({
    NODE_ENV: nodeEnv,
    PUBLIC_ORIGIN: TEST_ORIGIN,
    STATIC_DIR: 'static-test',
    AUTH_SECRET: TEST_AUTH_SECRET,
    // Production requires it; nothing is written there unless a test uploads a file.
    ...(options.dataDir === undefined && nodeEnv !== 'production'
      ? {}
      : { DATA_DIR: options.dataDir ?? path.join(tmpdir(), 'synapse-unused-data') }),
    ...(options.hibp?.enabled === undefined ? {} : { HIBP_ENABLED: String(options.hibp.enabled) }),
    ...(options.signUpCode === undefined ? {} : { SIGNUP_CODE: options.signUpCode }),
    ...(options.maxParticipants === undefined
      ? {}
      : { SESSION_MAX_PARTICIPANTS: String(options.maxParticipants) }),
    ...(nodeEnv === 'production' ? PRODUCTION_SMTP_ENV : {}),
  });
  const hibpCalls: HibpCall[] = [];
  const stubHibp =
    options.hibp?.fetch ?? (() => Promise.resolve(new Response('', { status: 200 })));
  const hibpFetch: typeof fetch = (input, init = {}) => {
    hibpCalls.push({
      url: String(input),
      method: init.method,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: init.body,
      signal: init.signal,
    });
    return stubHibp(String(input), init);
  };
  const passwordPolicy = createConfiguredPasswordPolicy({
    config,
    logger,
    fetch: hibpFetch,
    ...(options.hibp?.timeoutMs === undefined ? {} : { timeoutMs: options.hibp.timeoutMs }),
  });
  const { db, sqlite } = options.database ?? createTestDatabase();
  const inner = createOutboxStore();
  const sent: OutboxMessage[] = [];
  const outbox: OutboxStore = {
    add: (message) => {
      sent.push(message);
      inner.add(message);
    },
    listFor: (to) => inner.listFor(to),
  };
  const mail =
    options.mail?.(logger, outbox) ??
    createMailService(
      createOutboxTransport(outbox, logger, undefined, nodeEnv === 'development'),
      logger,
    );
  const limitsOn = options.limits === 'on';
  const emailSendLimiter = new EmailSendLimiter(options.now ? { now: options.now } : {});
  const signInThrottle = new SignInThrottle(options.now ? { now: options.now } : {});
  const createWorkspaceLimiter = new CreateWorkspaceLimiter(
    options.now ? { now: options.now } : {},
  );
  const invitationLimiter = new InvitationLimiter(options.now ? { now: options.now } : {});
  const invitationIpLimiter = new InvitationIpLimiter(options.now ? { now: options.now } : {});
  const clock = options.now;
  const joinFailureLimiter = new FailedTryLimiter(options.now ? { now: options.now } : {});
  const displayFailureLimiter = new FailedTryLimiter(options.now ? { now: options.now } : {});
  const sessionManager = options.sessionManager ?? new SessionManager();
  const realInvitationRepository = createInvitationRepository(db);
  const workspaceService = new WorkspaceService(createWorkspaceRepository(db));
  const realGateway = createAuthGateway(
    createAuth(config, db, mail, logger, passwordPolicy, {
      rateLimitEnabled: limitsOn,
      deletionCheck: workspaceService,
      emailSendLimiter: limitsOn ? emailSendLimiter : undefined,
      onUserCreated:
        options.onUserCreated ??
        ((userId) => void workspaceService.ensurePersonalWorkspace(userId)),
      onUserDeleted: (userId) =>
        endSessionsOfDeletedUser(
          sessionManager,
          createSessionRepository(db),
          userId,
          new Date(options.now?.() ?? Date.now()),
        ),
    }),
  );
  let libraryCallCount = 0;
  // Counts every call into the library, so a test can show that a refused request never reached it.
  const auth: AuthGateway = {
    handler: async (request) => {
      libraryCallCount += 1;
      await options.beforeLibrary?.(request);
      return realGateway.handler(request);
    },
    getSession: (headers, sessionOptions) => realGateway.getSession(headers, sessionOptions),
  };
  const app: App = createApp({
    emailSendLimiter: limitsOn ? emailSendLimiter : false,
    signUpCodeLimiter:
      options.signUpCodeLimiter ?? new SignUpCodeLimiter(options.now ? { now: options.now } : {}),
    signInThrottle: limitsOn ? signInThrottle : false,
    currentPasswordThrottle: limitsOn
      ? new SignInThrottle(options.now ? { now: options.now } : {})
      : false,
    createWorkspaceLimiter: limitsOn ? createWorkspaceLimiter : false,
    invitationLimiter: limitsOn ? invitationLimiter : false,
    invitationIpLimiter: limitsOn ? invitationIpLimiter : false,
    joinFailureLimiter: limitsOn ? joinFailureLimiter : false,
    displayFailureLimiter: limitsOn ? displayFailureLimiter : false,
    sessionManager,
    ...(options.pickJoinCode ? { pickJoinCode: options.pickJoinCode } : {}),
    // 'app-default' leaves the option out, so `createApp` builds its own default limiter.
    ...(options.imageUploadLimiter === 'app-default'
      ? {}
      : {
          imageUploadLimiter:
            options.imageUploadLimiter ?? (limitsOn ? new ImageUploadLimiter() : false),
        }),
    ...(options.presentationCopyLimiter === 'app-default'
      ? {}
      : {
          presentationCopyLimiter:
            options.presentationCopyLimiter ?? (limitsOn ? new PresentationCopyLimiter() : false),
        }),
    ...(options.imagePipeline ? { imagePipeline: options.imagePipeline } : {}),
    ...(options.imageStore ? { imageStore: options.imageStore } : {}),
    ...(options.imageReferences ? { imageReferences: options.imageReferences } : {}),
    invitationRepository:
      options.invitationRepository?.(realInvitationRepository) ?? realInvitationRepository,
    ...(clock ? { now: () => new Date(clock()) } : {}),
    config,
    logger,
    db,
    mail,
    outbox,
    auth,
    passwordPolicy,
    ...(options.routes
      ? { registerRoutes: (instance: App) => options.routes?.(instance, auth) }
      : {}),
  });

  async function send(path: string, init?: RequestInit): Promise<Response> {
    const response = await app.request(path, init);
    bodies.push(await response.clone().text());
    return response;
  }

  function post(path: string, body?: unknown, extra: PostExtra = {}): Promise<Response> {
    const headers: Record<string, string> = { ...extra.headers };
    if (extra.origin !== null) headers['Origin'] = extra.origin ?? TEST_ORIGIN;
    if (body !== undefined) headers['Content-Type'] = extra.contentType ?? 'application/json';
    const text = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);
    return send(path, { method: 'POST', headers, ...(text === undefined ? {} : { body: text }) });
  }

  const signUp = (
    overrides: Record<string, unknown> = {},
    extra: PostExtra = {},
  ): Promise<Response> =>
    post(
      SIGN_UP_PATH,
      {
        email: TEST_EMAIL,
        password: TEST_PASSWORD,
        name: TEST_NAME,
        callbackURL: '/verify-email',
        ...overrides,
      },
      extra,
    );

  const signIn = (email: string, password: string, extra: PostExtra = {}): Promise<Response> =>
    post(SIGN_IN_PATH, { email, password }, extra);

  const mailsOf = (email: string, kind?: MailKind): OutboxMessage[] =>
    outbox.listFor(email).filter((message) => kind === undefined || message.kind === kind);

  /** The path and query of the newest verification link for an address, as a browser would follow it. */
  function verifyLink(email: string): { path: string; token: string } {
    const message = mailsOf(email, 'verify-email').at(-1);
    const link = message?.links[0];
    if (!link) throw new Error('no verification mail');
    const url = new URL(link);
    return { path: `${url.pathname}${url.search}`, token: url.searchParams.get('token') ?? '' };
  }

  const get = (path: string, cookie?: string): Promise<Response> =>
    send(path, cookie ? { headers: { Cookie: cookie } } : undefined);

  /** What the verification page does with the newest link: posts its token and the password. */
  const confirmEmail = (
    email: string,
    password: string = TEST_PASSWORD,
    extra: PostExtra = {},
  ): Promise<Response> => post(VERIFY_PATH, { token: verifyLink(email).token, password }, extra);

  /** What the confirm-email page does with an approve link: posts its token. */
  const approveEmail = (link: { token: string }, cookie?: string): Promise<Response> =>
    post(
      APPROVE_EMAIL_CHANGE_PATH,
      { token: link.token },
      cookie ? { headers: { Cookie: cookie } } : {},
    );

  /** Signs up, confirms the link and returns that response with its session cookie. */
  async function createVerifiedUser(
    email = TEST_EMAIL,
    password = TEST_PASSWORD,
    name = TEST_NAME,
  ): Promise<Response> {
    const response = await signUp({ email, password, name });
    if (response.status !== 200) throw new Error(`sign-up answered ${response.status}`);
    return confirmEmail(email, password);
  }

  const queryAll = <Row>(sql: string, ...parameters: unknown[]): Row[] =>
    sqlite.prepare(sql).all(...parameters) as Row[];

  const sessions = (): SessionRow[] => queryAll<SessionRow>('SELECT * FROM auth_sessions');

  return {
    app,
    config,
    db,
    sqlite,
    logger,
    lines,
    bodies,
    hibpCalls,
    passwordPolicy,
    outbox,
    sent,
    post,
    get,
    send,
    signUp,
    signIn,
    mailsOf,
    verifyLink,
    confirmEmail,
    approveEmail,
    createVerifiedUser,
    queryAll,
    sessions,
    emailSendLimiter,
    signInThrottle,
    createWorkspaceLimiter,
    invitationLimiter,
    invitationIpLimiter,
    sessionManager,
    workspaceService,
    /** The number of calls that reached `AuthGateway.handler`. */
    get libraryCalls(): number {
      return libraryCallCount;
    },
  };
}

export type AuthHarness = ReturnType<typeof createAuthHarness>;

// Account management (story 14).
export const CHANGE_PASSWORD_PATH = '/api/auth/change-password';
export const UPDATE_USER_PATH = '/api/auth/update-user';
export const CHANGE_EMAIL_PATH = '/api/auth/change-email';
export const DELETE_USER_PATH = '/api/auth/delete-user';
export const ACCOUNT_ROUTES = [
  CHANGE_PASSWORD_PATH,
  UPDATE_USER_PATH,
  CHANGE_EMAIL_PATH,
  DELETE_USER_PATH,
] as const;
export const NEW_EMAIL = 'ada.new@example.com';
export const CHANGE_EMAIL_CALLBACK = '/account?email=changed';
export const APPROVED_CALLBACK = '/account?email=approved';
export const ACCOUNT_INVALID_TOKEN = '/account?error=INVALID_TOKEN';
export const SIGN_UP_INVALID_TOKEN = '/verify-email?error=INVALID_TOKEN';
export const DAY_MS = 86_400_000;
export const UNAUTHENTICATED_BODY = {
  error: { code: 'unauthenticated', message: 'Authentication required.' },
};

/** A request that carries a session cookie (and any other `PostExtra` fields). */
export const withCookie = (cookie: string, extra: PostExtra = {}): PostExtra => ({
  ...extra,
  headers: { ...extra.headers, Cookie: cookie },
});

export const changePasswordBody = (
  currentPassword: string = TEST_PASSWORD,
  newPassword: string = NEW_PASSWORD,
): { currentPassword: string; newPassword: string; revokeOtherSessions: true } => ({
  currentPassword,
  newPassword,
  revokeOtherSessions: true,
});

export const changeEmailBody = (
  newEmail: string = NEW_EMAIL,
): { newEmail: string; callbackURL: string } => ({ newEmail, callbackURL: CHANGE_EMAIL_CALLBACK });

/** A valid body for each of the four account routes. */
export const validAccountBody = (path: string): unknown => {
  if (path === CHANGE_PASSWORD_PATH) return changePasswordBody();
  if (path === UPDATE_USER_PATH) return { name: 'Grace' };
  if (path === CHANGE_EMAIL_PATH) return changeEmailBody();
  return { password: TEST_PASSWORD };
};

/** The stored password hash of an address, or undefined. */
export const passwordHashOf = (
  h: Pick<AuthHarness, 'queryAll'>,
  email: string = TEST_EMAIL,
): string | undefined =>
  h.queryAll<{ password: string }>(
    'SELECT i.password AS password FROM auth_identities i JOIN users u ON u.id = i.user_id WHERE u.email = ?',
    email,
  )[0]?.password;

/** Row counts of one account in the three tables a deletion must empty. */
export function rowCountsOf(
  h: Pick<AuthHarness, 'queryAll'>,
  email: string = TEST_EMAIL,
): { users: number; sessions: number; identities: number } {
  const count = (sql: string): number => h.queryAll<{ n: number }>(sql, email)[0]?.n ?? Number.NaN;
  return {
    users: count('SELECT COUNT(*) AS n FROM users WHERE email = ?'),
    sessions: count(
      'SELECT COUNT(*) AS n FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE u.email = ?',
    ),
    identities: count(
      'SELECT COUNT(*) AS n FROM auth_identities i JOIN users u ON u.id = i.user_id WHERE u.email = ?',
    ),
  };
}

/** Signs in again and returns the cookie of the new (second) session. */
export async function secondSessionOf(
  h: AuthHarness,
  email: string = TEST_EMAIL,
  password: string = TEST_PASSWORD,
): Promise<string> {
  const response = await h.signIn(email, password);
  if (response.status !== 200) throw new Error(`sign-in answered ${response.status}`);
  return sessionCookiePair(response) ?? '';
}

/** A verified Ada, her session cookie and a second session of hers. */
export async function adaWithTwoSessions(
  h: AuthHarness,
): Promise<{ cookie: string; cookieB: string }> {
  const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
  return { cookie, cookieB: await secondSessionOf(h) };
}

/** The newest change-email link of an address: the path and query a browser follows, and its token. */
export function changeEmailLinkOf(
  h: Pick<AuthHarness, 'mailsOf'>,
  email: string,
  kind: 'change-email-approve' | 'change-email-verify',
): { url: string; path: string; token: string } {
  const url = h.mailsOf(email, kind).at(-1)?.links[0];
  if (!url) throw new Error(`no ${kind} mail`);
  const parsed = new URL(url);
  return {
    url,
    path: `${parsed.pathname}${parsed.search}`,
    token: parsed.searchParams.get('token') ?? '',
  };
}

/** A verified Ada (and her session cookie) in a harness that the given tracker watches for leaks. */
export async function adaWithSession(
  track: ReturnType<typeof trackHarnesses>,
  options: AuthHarnessOptions = {},
): Promise<{ h: AuthHarness; cookie: string }> {
  const h = track(createAuthHarness(options));
  const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
  return { h, cookie };
}

/** Like `adaWithSession`, with a second session of Ada's. */
export async function adaWithSessions(
  track: ReturnType<typeof trackHarnesses>,
  options: AuthHarnessOptions = {},
): Promise<{ h: AuthHarness; cookie: string; cookieB: string }> {
  const h = track(createAuthHarness(options));
  const { cookie, cookieB } = await adaWithTwoSessions(h);
  return { h, cookie, cookieB };
}

/** The `user` object of `GET /api/me` for a session cookie. */
export async function meUserOf(h: { app: App }, cookie: string): Promise<Record<string, unknown>> {
  const response = await meOf(h, cookie);
  return ((await response.json()) as { user: Record<string, unknown> }).user;
}

/** Asks for an email change and returns the approve link and a reader of the later verify link. */
export async function requestChangeEmail(
  h: AuthHarness,
  cookie: string,
  newEmail: string = NEW_EMAIL,
  fromEmail: string = TEST_EMAIL,
): Promise<{ approve: ReturnType<typeof changeEmailLinkOf>; verifyPath: () => string }> {
  const before = h.mailsOf(fromEmail, 'change-email-approve').length;
  const response = await h.post(CHANGE_EMAIL_PATH, changeEmailBody(newEmail), withCookie(cookie));
  expect(response.status).toBe(200);
  await waitForMails(h, fromEmail, 'change-email-approve', before + 1);
  const approve = changeEmailLinkOf(h, fromEmail, 'change-email-approve');
  return {
    approve,
    verifyPath: () => changeEmailLinkOf(h, newEmail, 'change-email-verify').path,
  };
}

/** Lets the pending mail sends settle so a test can assert that none was sent. */
export async function settleMails(): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) await flush();
}

/** The parsed JSON log lines with a message. */
export const logEntries = (h: Pick<AuthHarness, 'lines'>, msg: string): Record<string, unknown>[] =>
  h.lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry['msg'] === msg);
