import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NODE_ENVS = ['development', 'test', 'production'] as const;
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

export type NodeEnv = (typeof NODE_ENVS)[number];
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface Config {
  nodeEnv: NodeEnv;
  port: number;
  host: string;
  publicOrigin: string;
  dbPath: string;
  staticDir: string | undefined;
  logLevel: LogLevel;
}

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
const PORT_PATTERN = /^[0-9]+$/;

const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = path.resolve(SERVER_ROOT, '..', '..');

const DEFAULTS = {
  nodeEnv: 'development',
  port: 3300,
  host: '127.0.0.1',
  publicOrigin: 'http://localhost:3300',
  logLevel: 'info',
} as const;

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

function parsePort(value: string): number | undefined {
  if (!PORT_PATTERN.test(value)) return undefined;
  const port = Number(value);
  return port >= MIN_PORT && port <= MAX_PORT ? port : undefined;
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

export const DEFAULT_STATIC_DIR = path.join(REPO_ROOT, 'apps', 'web', 'dist');

function defaultStaticDir(): string | undefined {
  return existsSync(DEFAULT_STATIC_DIR) ? DEFAULT_STATIC_DIR : undefined;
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

  if (variables.length > 0) throw new ConfigError(variables, problems);

  return { nodeEnv, port, host, publicOrigin, dbPath, staticDir, logLevel };
}
