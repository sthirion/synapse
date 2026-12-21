import { createHash } from 'node:crypto';
import type { Logger } from '../logger.js';

export const HIBP_RANGE_URL = 'https://api.pwnedpasswords.com/range/';
export const HIBP_TIMEOUT_MS = 2000;
export const HIBP_USER_AGENT = 'synapse';

const PREFIX_LENGTH = 5;
const RANGE_LINE = /^([0-9A-Fa-f]{35}):(\d+)$/;

export type HibpFailureReason = 'timeout' | 'network' | 'status';

export interface HibpClientOptions {
  logger: Logger;
  /** Injected so tests never reach the network. */
  fetch: typeof fetch;
  timeoutMs?: number;
}

export interface HibpClient {
  /**
   * True when the password appears in the range response with a count above zero. Never throws: a
   * timeout, a network error or a status other than 200 logs one warning and answers false.
   */
  isBreached(password: string): Promise<boolean>;
}

function sha1Upper(password: string): string {
  return createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
}

function hasSuffixWithCount(body: string, suffix: string): boolean {
  for (const raw of body.split('\n')) {
    const match = RANGE_LINE.exec(raw.trim());
    if (match && match[1]?.toUpperCase() === suffix && Number(match[2]) > 0) return true;
  }
  return false;
}

/**
 * Asks the HIBP range API (k-anonymity: only a 5-character prefix leaves the process). The caller
 * passes the NFKC form. No password-derived value reaches the logger or an error.
 */
export function createHibpClient({
  logger,
  fetch: fetchRange,
  timeoutMs = HIBP_TIMEOUT_MS,
}: HibpClientOptions): HibpClient {
  const failOpen = (reason: HibpFailureReason, status?: number): false => {
    logger.warn('hibp_unavailable', status === undefined ? { reason } : { reason, status });
    return false;
  };

  return {
    async isBreached(password) {
      const hash = sha1Upper(password);
      const controller = new AbortController();
      // One timer covers the headers and the body.
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchRange(`${HIBP_RANGE_URL}${hash.slice(0, PREFIX_LENGTH)}`, {
          method: 'GET',
          headers: { 'Add-Padding': 'true', 'User-Agent': HIBP_USER_AGENT },
          signal: controller.signal,
        });
        if (response.status !== 200) {
          await response.body?.cancel().catch(() => undefined);
          return failOpen('status', response.status);
        }
        return hasSuffixWithCount(await response.text(), hash.slice(PREFIX_LENGTH));
      } catch {
        return failOpen(controller.signal.aborted ? 'timeout' : 'network');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
