import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_PARTICIPANTS_PER_SESSION,
  SIGN_UP_CODE_MAX_LENGTH,
  SIGN_UP_CODE_MIN_LENGTH,
  emailSchema,
} from '@synapse/shared';

export const NODE_ENVS = ['development', 'test', 'production'] as const;
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

export const MAIL_TRANSPORTS = ['smtp', 'outbox'] as const;

export type NodeEnv = (typeof NODE_ENVS)[number];
export type LogLevel = (typeof LOG_LEVELS)[number];

export type MailTransportName = (typeof MAIL_TRANSPORTS)[number];

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
}

export type MailConfig =
  { transport: 'outbox'; from: string } | { transport: 'smtp'; from: string; smtp: SmtpConfig };

export interface Config {
  nodeEnv: NodeEnv;
  port: number;
  host: string;
  publicOrigin: string;
  dbPath: string;
  /** The folder for uploaded files; images live under its `images` subfolder. */
  dataDir: string;
  staticDir: string | undefined;
  logLevel: LogLevel;
  mail: MailConfig;
  /** Signs verification links and session cookies. Never log or return it. */
  authSecret: string;
  /** Whether new passwords are checked against the HIBP range API. Off by default in tests. */
  hibpEnabled: boolean;
  /** The cap on active participants of one session (`SESSION_MAX_PARTICIPANTS`). */
  maxParticipantsPerSession: number;
  /** `SIGNUP_CODE`: needed to create an account; undefined when open. Never log or return it. */
  signUpCode: string | undefined;
}

/** Public on purpose: used outside production only, and refused in production. */
export const DEV_AUTH_SECRET = 'synapse-development-only-auth-secret-do-not-use-in-production';
export const AUTH_SECRET_MIN_LENGTH = 32;

export class ConfigError extends Error {
  readonly variables: string[];

  constructor(variables: string[], problems: string[]) {
    super(`Invalid configuration: ${problems.join('; ')}.`);
    this.name = 'ConfigError';
    this.variables = variables;
  }
}

const MIN_PORT = 1;
const MAX_PORT = 65535;
const MAX_HOST_LENGTH = 253;
const HOST_PATTERN = /^[A-Za-z0-9.:-]+$/;
const DIGITS_PATTERN = /^[0-9]+$/;

const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = path.resolve(SERVER_ROOT, '..', '..');

const DEFAULTS = {
  nodeEnv: 'development',
  port: 3300,
  host: '127.0.0.1',
  publicOrigin: 'http://localhost:3300',
  logLevel: 'info',
  mailFrom: 'synapse <no-reply@localhost>',
} as const;

const MAX_MAIL_NAME_LENGTH = 64;
const MAIL_FROM_WITH_NAME = /^([^<>",;\p{Cc}]+) <([^<>\s\p{Cc}]+)>$/u;

type Env = Record<string, string | undefined>;

function readVariable(env: Env, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === '' ? undefined : value;
}

function isPadded(value: string): boolean {
  return value !== value.trim();
}

function parseOneOf<T extends string>(value: string, allowed: readonly T[]): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

/** Plain digits only, within the bounds. */
function parseInteger(value: string, min: number, max: number): number | undefined {
  if (!DIGITS_PATTERN.test(value)) return undefined;
  const parsed = Number(value);
  return parsed >= min && parsed <= max ? parsed : undefined;
}

function parsePort(value: string): number | undefined {
  return parseInteger(value, MIN_PORT, MAX_PORT);
}

function parseHost(value: string): string | undefined {
  return value.length <= MAX_HOST_LENGTH && HOST_PATTERN.test(value) ? value : undefined;
}

function parsePublicOrigin(value: string): string | undefined {
  if (isPadded(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const isHttp = url.protocol === 'http:' || url.protocol === 'https:';
  const hasExtras =
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    value.includes('?') ||
    value.includes('#');
  return isHttp && !hasExtras ? url.origin : undefined;
}

/** Accepts `address` or `Name <address>`; the name cannot hold characters that inject headers. */
function parseMailFrom(value: string): string | undefined {
  if (isPadded(value)) return undefined;
  const withName = MAIL_FROM_WITH_NAME.exec(value);
  if (withName) {
    const [, name = '', address = ''] = withName;
    const nameValid = [...name].length <= MAX_MAIL_NAME_LENGTH && name === name.trim();
    return nameValid && emailSchema.safeParse(address).success ? value : undefined;
  }
  return emailSchema.safeParse(value).success && value === value.trim() ? value : undefined;
}

function parseSecure(value: string): boolean | undefined {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

export const DEFAULT_STATIC_DIR = path.join(REPO_ROOT, 'apps', 'web', 'dist');

function defaultStaticDir(): string | undefined {
  return existsSync(DEFAULT_STATIC_DIR) ? DEFAULT_STATIC_DIR : undefined;
}

function loadMailConfig(
  env: Env,
  nodeEnv: NodeEnv,
  fail: (name: string, problem: string) => void,
): MailConfig {
  const rawTransport = readVariable(env, 'MAIL_TRANSPORT');
  let transport: MailTransportName | undefined;
  if (rawTransport === undefined) {
    if (nodeEnv === 'production') fail('MAIL_TRANSPORT', 'is required in production');
    else transport = 'outbox';
  } else {
    transport = parseOneOf(rawTransport, MAIL_TRANSPORTS);
    if (!transport) fail('MAIL_TRANSPORT', `must be one of ${MAIL_TRANSPORTS.join(', ')}`);
    else if (transport === 'outbox' && nodeEnv === 'production') {
      fail('MAIL_TRANSPORT', 'must be smtp in production');
    }
  }

  const rawFrom = readVariable(env, 'MAIL_FROM');
  let from: string = DEFAULTS.mailFrom;
  if (rawFrom !== undefined) {
    const parsed = parseMailFrom(rawFrom);
    if (parsed !== undefined) from = parsed;
    else fail('MAIL_FROM', 'must be an address or Name <address> without special characters');
  } else if (transport === 'smtp') {
    fail('MAIL_FROM', 'is required with the smtp transport');
  }

  if (transport !== 'smtp') return { transport: 'outbox', from };

  const rawHost = readVariable(env, 'SMTP_HOST');
  let host = '';
  if (rawHost === undefined) fail('SMTP_HOST', 'is required with the smtp transport');
  else {
    const parsed = parseHost(rawHost);
    if (parsed !== undefined) host = parsed;
    else fail('SMTP_HOST', 'must be a host name or IP address without brackets or spaces');
  }

  const rawPort = readVariable(env, 'SMTP_PORT');
  let port = 0;
  if (rawPort === undefined) fail('SMTP_PORT', 'is required with the smtp transport');
  else {
    const parsed = parsePort(rawPort);
    if (parsed !== undefined) port = parsed;
    else fail('SMTP_PORT', `must be an integer from ${MIN_PORT} to ${MAX_PORT}`);
  }

  const rawSecure = readVariable(env, 'SMTP_SECURE');
  let secure = false;
  if (rawSecure === undefined) fail('SMTP_SECURE', 'is required with the smtp transport');
  else {
    const parsed = parseSecure(rawSecure);
    if (parsed !== undefined) secure = parsed;
    else fail('SMTP_SECURE', 'must be true or false');
  }

  const user = readVariable(env, 'SMTP_USER');
  if (user === undefined) fail('SMTP_USER', 'is required with the smtp transport');
  const password = readVariable(env, 'SMTP_PASSWORD');
  if (password === undefined) fail('SMTP_PASSWORD', 'is required with the smtp transport');

  return {
    transport,
    from,
    smtp: { host, port, secure, user: user ?? '', password: password ?? '' },
  };
}

const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Problems name the variable only: the value is a secret and never appears in a message. */
function loadAuthSecret(
  env: Env,
  nodeEnv: NodeEnv,
  fail: (name: string, problem: string) => void,
): string {
  const raw = readVariable(env, 'AUTH_SECRET');
  if (raw === undefined) {
    if (nodeEnv === 'production') fail('AUTH_SECRET', 'is required in production');
    return DEV_AUTH_SECRET;
  }
  if (isPadded(raw)) fail('AUTH_SECRET', 'must not have leading or trailing whitespace');
  else if (raw.length < AUTH_SECRET_MIN_LENGTH) {
    fail('AUTH_SECRET', `must be at least ${AUTH_SECRET_MIN_LENGTH} characters`);
  } else if (nodeEnv === 'production' && raw === DEV_AUTH_SECRET) {
    fail('AUTH_SECRET', 'must not be the development default');
  }
  return raw;
}

/** Unset or empty leaves sign-up open. Like `AUTH_SECRET`, the value never appears in a message. */
function loadSignUpCode(
  env: Env,
  fail: (name: string, problem: string) => void,
): string | undefined {
  const raw = readVariable(env, 'SIGNUP_CODE');
  if (raw === undefined) return undefined;
  if (isPadded(raw)) fail('SIGNUP_CODE', 'must not have leading or trailing whitespace');
  else if (raw.length < SIGN_UP_CODE_MIN_LENGTH || raw.length > SIGN_UP_CODE_MAX_LENGTH) {
    fail(
      'SIGNUP_CODE',
      `must be ${SIGN_UP_CODE_MIN_LENGTH} to ${SIGN_UP_CODE_MAX_LENGTH} characters`,
    );
  }
  return raw;
}

export function loadConfig(env: Env = process.env): Config {
  const variables: string[] = [];
  const problems: string[] = [];
  const fail = (name: string, problem: string): void => {
    variables.push(name);
    problems.push(`${name} ${problem}`);
  };

  const rawNodeEnv = readVariable(env, 'NODE_ENV');
  let nodeEnv: NodeEnv = DEFAULTS.nodeEnv;
  if (rawNodeEnv !== undefined) {
    const parsed = parseOneOf(rawNodeEnv, NODE_ENVS);
    if (parsed) nodeEnv = parsed;
    else fail('NODE_ENV', `must be one of ${NODE_ENVS.join(', ')}`);
  }

  const rawPort = readVariable(env, 'PORT');
  let port: number = DEFAULTS.port;
  if (rawPort !== undefined) {
    const parsed = parsePort(rawPort);
    if (parsed !== undefined) port = parsed;
    else fail('PORT', `must be an integer from ${MIN_PORT} to ${MAX_PORT}`);
  }

  const rawHost = readVariable(env, 'HOST');
  let host: string = DEFAULTS.host;
  if (rawHost !== undefined) {
    const parsed = parseHost(rawHost);
    if (parsed !== undefined) host = parsed;
    else fail('HOST', 'must be a host name or IP address without brackets or spaces');
  }

  const rawOrigin = readVariable(env, 'PUBLIC_ORIGIN');
  let publicOrigin: string = DEFAULTS.publicOrigin;
  if (rawOrigin !== undefined) {
    const parsed = parsePublicOrigin(rawOrigin);
    if (parsed !== undefined) publicOrigin = parsed;
    else fail('PUBLIC_ORIGIN', 'must be an http or https origin without path, query or fragment');
  }

  const rawDbPath = readVariable(env, 'DB_PATH');
  let dbPath: string;
  if (rawDbPath === undefined) dbPath = path.join(SERVER_ROOT, 'data', 'synapse.db');
  else if (isPadded(rawDbPath)) {
    dbPath = '';
    fail('DB_PATH', 'must be a path without leading or trailing whitespace');
  } else dbPath = rawDbPath === ':memory:' ? rawDbPath : path.resolve(rawDbPath);

  const rawDataDir = readVariable(env, 'DATA_DIR');
  let dataDir = path.join(SERVER_ROOT, 'data');
  if (rawDataDir === undefined) {
    if (nodeEnv === 'production') fail('DATA_DIR', 'is required in production');
  } else if (isPadded(rawDataDir)) {
    fail('DATA_DIR', 'must be a path without leading or trailing whitespace');
  } else dataDir = path.resolve(rawDataDir);

  const rawStaticDir = readVariable(env, 'STATIC_DIR');
  let staticDir: string | undefined;
  if (rawStaticDir === undefined) staticDir = defaultStaticDir();
  else if (isPadded(rawStaticDir)) {
    fail('STATIC_DIR', 'must be a path without leading or trailing whitespace');
  } else staticDir = path.resolve(rawStaticDir);

  const rawLogLevel = readVariable(env, 'LOG_LEVEL');
  let logLevel: LogLevel = DEFAULTS.logLevel;
  if (rawLogLevel !== undefined) {
    const parsed = parseOneOf(rawLogLevel, LOG_LEVELS);
    if (parsed) logLevel = parsed;
    else fail('LOG_LEVEL', `must be one of ${LOG_LEVELS.join(', ')}`);
  }

  const mail = loadMailConfig(env, nodeEnv, fail);
  const authSecret = loadAuthSecret(env, nodeEnv, fail);
  // NODE_ENV defaults to development. A server reachable under a real name must not run on the
  // public development secret, or serve its mail (with reset links) from the dev outbox.
  if (nodeEnv === 'development' && !LOCAL_HOSTNAMES.has(new URL(publicOrigin).hostname)) {
    if (authSecret === DEV_AUTH_SECRET) fail('AUTH_SECRET', 'is required for a public origin');
    if (mail.transport === 'outbox') fail('MAIL_TRANSPORT', 'must be smtp for a public origin');
  }

  const rawHibp = readVariable(env, 'HIBP_ENABLED');
  let hibpEnabled = nodeEnv !== 'test';
  if (rawHibp !== undefined) {
    const parsed = parseSecure(rawHibp);
    if (parsed !== undefined) hibpEnabled = parsed;
    else fail('HIBP_ENABLED', 'must be true or false');
  }

  const rawMaxParticipants = readVariable(env, 'SESSION_MAX_PARTICIPANTS');
  let maxParticipantsPerSession: number = MAX_PARTICIPANTS_PER_SESSION;
  if (rawMaxParticipants !== undefined) {
    const parsed = parseInteger(rawMaxParticipants, 1, MAX_PARTICIPANTS_PER_SESSION);
    if (parsed !== undefined) maxParticipantsPerSession = parsed;
    else {
      fail(
        'SESSION_MAX_PARTICIPANTS',
        `must be an integer from 1 to ${MAX_PARTICIPANTS_PER_SESSION}`,
      );
    }
  }

  const signUpCode = loadSignUpCode(env, fail);

  if (variables.length > 0) throw new ConfigError(variables, problems);

  return {
    nodeEnv,
    port,
    host,
    publicOrigin,
    dbPath,
    dataDir,
    staticDir,
    logLevel,
    mail,
    authSecret,
    hibpEnabled,
    maxParticipantsPerSession,
    signUpCode,
  };
}
