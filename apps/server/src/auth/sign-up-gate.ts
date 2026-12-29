import { createHash, timingSafeEqual } from 'node:crypto';
import type { SignUpRequest } from '@synapse/shared';
import { RateLimitedError, SignUpCodeInvalidError } from '../errors.js';
import { SlidingWindows, clientIpKey, toCheck } from '../workspaces/invitation-limits.js';
import type { LimiterOptions } from './limits.js';

export const REFUSED_CODE_MAX = 10;
export const REFUSED_CODE_WINDOW_MS = 900_000;

/**
 * At most 10 refused sign-up codes per client IP key in any rolling 15 minutes. Only refusals are
 * recorded, so neither a right code nor a limited try changes the count.
 */
export class SignUpCodeLimiter extends SlidingWindows {
  constructor(options: LimiterOptions = {}) {
    super(REFUSED_CODE_MAX, REFUSED_CODE_WINDOW_MS, options.now ?? Date.now);
  }
}

export type SignUpMode = 'open' | 'code_required';

export function signUpModeOf(code: string | undefined): SignUpMode {
  return code === undefined ? 'open' : 'code_required';
}

const digestOf = (value: string): Buffer => createHash('sha256').update(value).digest();

/** Constant time: the digests have one length, whatever the length of the submitted code. */
export function signUpCodeMatches(expected: string, given: string): boolean {
  return timingSafeEqual(digestOf(expected), digestOf(given));
}

export interface SignUpGateOptions {
  /** `SIGNUP_CODE`; absent means sign-up is open. */
  code: string | undefined;
  limiter: SignUpCodeLimiter;
  /** True when the callback holds a pending invitation for this address. */
  isInvited: (callbackURL: string, email: string) => boolean;
}

/** Decides who may create an account, before the auth library sees the request. */
export class SignUpGate {
  constructor(private readonly options: SignUpGateOptions) {}

  get codeRequired(): boolean {
    return this.options.code !== undefined;
  }

  /**
   * Returns the body for the library, without `signUpCode`. Throws `RateLimitedError` or
   * `SignUpCodeInvalidError`. Synchronous, so parallel tries cannot pass the limit between the
   * check and the record.
   */
  admit(request: SignUpRequest, headers: Headers): Omit<SignUpRequest, 'signUpCode'> {
    const { signUpCode, ...body } = request;
    const { code, limiter, isInvited } = this.options;
    if (code === undefined || isInvited(body.callbackURL, body.email)) return body;
    const key = clientIpKey(headers);
    const check = toCheck(limiter.waitMs(key));
    if (!check.allowed) throw new RateLimitedError(check.retryAfterSeconds);
    // A configured code is never empty, so a missing or blank one cannot match.
    if (!signUpCodeMatches(code, signUpCode ?? '')) {
      limiter.record(key);
      throw new SignUpCodeInvalidError();
    }
    return body;
  }
}
