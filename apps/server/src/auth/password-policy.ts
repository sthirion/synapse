import { readFileSync } from 'node:fs';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  type PasswordRejectionReason,
} from '@synapse/shared';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import { createHibpClient, type HibpClient } from './hibp-client.js';

export const CONTEXT_WORD = 'synapse';
export const COMMON_PASSWORDS_URL = new URL('./common-passwords.txt', import.meta.url);

const TRAILING_SYMBOLS = /[\p{N}\p{P}\p{S}]+$/u;
const WHITESPACE = /\s/gu;

/** NFKC, lower case, no whitespace. */
export function passwordKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(WHITESPACE, '');
}

/** The key without a trailing run of digits, punctuation and symbols; can be empty. */
export function passwordCore(value: string): string {
  return passwordKey(value).replace(TRAILING_SYMBOLS, '');
}

function addWord(set: Set<string>, word: string): void {
  const key = passwordKey(word);
  if (key !== '') set.add(key);
  const core = passwordCore(word);
  if (core !== '') set.add(core);
}

/** Reads the bundled list: one entry per line, `#` lines are comments. A missing file throws. */
export function loadCommonPasswords(url: URL = COMMON_PASSWORDS_URL): string[] {
  return readFileSync(url, 'utf8')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '' && !line.startsWith('#'));
}

export interface PasswordContext {
  email?: string;
  displayName?: string;
}

export interface PasswordPolicy {
  /** The first reason that applies (length, common, breached), or undefined when the password is fine. */
  check(password: string, context?: PasswordContext): Promise<PasswordRejectionReason | undefined>;
}

export interface PasswordPolicyOptions {
  commonPasswords: readonly string[];
  /** Omitted when HIBP is disabled: then no outbound request is ever made. */
  hibp?: HibpClient;
}

export function createPasswordPolicy({
  commonPasswords,
  hibp,
}: PasswordPolicyOptions): PasswordPolicy {
  const common = new Set<string>();
  for (const entry of commonPasswords) addWord(common, entry);

  const isCommon = (normalized: string, context: PasswordContext): boolean => {
    const words = new Set<string>();
    addWord(words, CONTEXT_WORD);
    if (context.email) {
      addWord(words, context.email);
      const at = context.email.lastIndexOf('@');
      if (at > 0) addWord(words, context.email.slice(0, at));
    }
    if (context.displayName) addWord(words, context.displayName);

    const key = passwordKey(normalized);
    const core = passwordCore(normalized);
    return (
      common.has(key) || words.has(key) || (core !== '' && (common.has(core) || words.has(core)))
    );
  };

  return {
    async check(password, context = {}) {
      const normalized = password.normalize('NFKC');
      const length = [...normalized].length;
      if (length < PASSWORD_MIN_LENGTH) return 'too_short';
      if (length > PASSWORD_MAX_LENGTH) return 'too_long';
      if (isCommon(normalized, context)) return 'common';
      if (hibp && (await hibp.isBreached(normalized))) return 'breached';
      return undefined;
    },
  };
}

export interface ConfiguredPasswordPolicyOptions {
  config: Config;
  logger: Logger;
  /** Replaces the bundled list (used by tests). */
  commonPasswords?: readonly string[];
  /** Replaces the global fetch (used by tests; production uses the global one). */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Builds the policy the app runs with; loads the bundled list, so a missing file fails startup. */
export function createConfiguredPasswordPolicy({
  config,
  logger,
  commonPasswords = loadCommonPasswords(),
  fetch: fetchRange = fetch,
  timeoutMs,
}: ConfiguredPasswordPolicyOptions): PasswordPolicy {
  const hibp = config.hibpEnabled
    ? createHibpClient({
        logger,
        fetch: fetchRange,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
    : undefined;
  return createPasswordPolicy({ commonPasswords, ...(hibp ? { hibp } : {}) });
}
