import type { LogLevel } from './config.js';

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

export interface LoggerOptions {
  level: LogLevel;
  write?: (line: string) => void;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const RESERVED_KEYS = ['time', 'level', 'msg'];
const REDACTED = '[redacted]';
const CIRCULAR = '[circular]';
const REDACTED_KEYS = new Set([
  'authorization',
  'cookie',
  'setcookie',
  'body',
  'query',
  'password',
  'token',
  'email',
  'nickname',
  'to',
  'currentpassword',
  'newpassword',
  'secret',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, '');
}

function sanitize(value: unknown, ancestors: object[]): unknown {
  if (value instanceof Error) {
    return sanitize({ name: value.name, message: value.message, stack: value.stack }, ancestors);
  }
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value !== 'object' || value === null) return value;
  if (ancestors.includes(value)) return CIRCULAR;

  const path = [...ancestors, value];
  if (Array.isArray(value)) return value.map((item) => sanitize(item, path));

  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    result[key] = REDACTED_KEYS.has(normalizeKey(key)) ? REDACTED : sanitize(child, path);
  }
  return result;
}

const defaultWrite = (line: string): void => {
  process.stdout.write(line);
};

export function createLogger({ level, write = defaultWrite }: LoggerOptions): Logger {
  const threshold = LEVEL_ORDER[level];

  const log = (lineLevel: LogLevel, msg: string, fields: LogFields = {}): void => {
    if (LEVEL_ORDER[lineLevel] < threshold) return;
    try {
      const safeFields = sanitize(fields, []) as LogFields;
      // Reserved keys come first in the output; the same keys from the caller are dropped.
      const rest = { ...safeFields };
      for (const reserved of RESERVED_KEYS) delete rest[reserved];
      const entry = { time: new Date().toISOString(), level: lineLevel, msg, ...rest };
      write(`${JSON.stringify(entry)}\n`);
    } catch {
      // Logging must never break a request.
    }
  };

  return {
    debug: (msg, fields) => log('debug', msg, fields),
    info: (msg, fields) => log('info', msg, fields),
    warn: (msg, fields) => log('warn', msg, fields),
    error: (msg, fields) => log('error', msg, fields),
  };
}
