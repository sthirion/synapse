import { describe, expect, it, vi } from 'vitest';
import type { SignUpRequest } from '@synapse/shared';
import { RateLimitedError, SignUpCodeInvalidError } from '../errors.js';
import {
  REFUSED_CODE_MAX,
  REFUSED_CODE_WINDOW_MS,
  SignUpCodeLimiter,
  SignUpGate,
  signUpCodeMatches,
  signUpModeOf,
} from './sign-up-gate.js';

const CODE = 'Example-Code-123';

function request(signUpCode?: string): SignUpRequest {
  return {
    email: 'ada@example.com',
    password: 'correct horse battery',
    name: 'Ada',
    callbackURL: '/verify-email',
    ...(signUpCode === undefined ? {} : { signUpCode }),
  };
}

const from = (ip: string): Headers => new Headers({ 'x-forwarded-for': ip });
const IP = from('203.0.113.1');

/** `code: null` is open sign-up. */
function setup({ code = CODE as string | null, invited = false } = {}) {
  const clock = { now: 1_000_000 };
  const limiter = new SignUpCodeLimiter({ now: () => clock.now });
  const isInvited = vi.fn<(callbackURL: string, email: string) => boolean>(() => invited);
  const gate = new SignUpGate({ code: code ?? undefined, limiter, isInvited });
  return { clock, limiter, isInvited, gate };
}

function outcome(gate: SignUpGate, body: SignUpRequest, headers = IP): unknown {
  try {
    gate.admit(body, headers);
    return 'admitted';
  } catch (error) {
    return error;
  }
}

function refuse(gate: SignUpGate, times: number): void {
  for (let i = 0; i < times; i += 1) outcome(gate, request('wrong'));
}

describe('signUpCodeMatches', () => {
  it('matches the same code', () => {
    expect(signUpCodeMatches(CODE, CODE)).toBe(true);
  });

  it.each(['', 'x', CODE.toLowerCase(), `${CODE}4`, CODE.slice(1)])('refuses "%s"', (given) => {
    expect(signUpCodeMatches(CODE, given)).toBe(false);
  });
});

describe('signUpModeOf', () => {
  it('is open without a code', () => {
    expect(signUpModeOf(undefined)).toBe('open');
  });

  it('is code_required with a code', () => {
    expect(signUpModeOf(CODE)).toBe('code_required');
  });
});

describe('SignUpGate', () => {
  it('requires a code only when one is configured', () => {
    expect([setup().gate.codeRequired, setup({ code: null }).gate.codeRequired]).toEqual([
      true,
      false,
    ]);
  });

  it('admits the right code and removes it from the body', () => {
    expect(setup().gate.admit(request(CODE), IP)).toEqual(request());
  });

  it.each([undefined, '', 'wrong'])('refuses the code %j', (given) => {
    expect(outcome(setup().gate, request(given))).toBeInstanceOf(SignUpCodeInvalidError);
  });

  it('with open sign-up removes a sent code and reads neither invitation nor limit', () => {
    const { gate, limiter, isInvited } = setup({ code: null });
    const waitMs = vi.spyOn(limiter, 'waitMs');

    const body = gate.admit(request('anything'), IP);

    expect([body, isInvited.mock.calls.length, waitMs.mock.calls.length]).toEqual([
      request(),
      0,
      0,
    ]);
  });

  it('asks for the invitation with the callback and address of the request', () => {
    const { gate, isInvited } = setup({ invited: true });

    gate.admit(request(), IP);

    expect(isInvited).toHaveBeenCalledWith('/verify-email', 'ada@example.com');
  });

  it('admits an invited request with a wrong code without reading or changing the limit', () => {
    const { gate, limiter } = setup({ invited: true });
    const waitMs = vi.spyOn(limiter, 'waitMs');
    const record = vi.spyOn(limiter, 'record');

    const body = gate.admit(request('wrong'), IP);

    expect([body, waitMs.mock.calls.length, record.mock.calls.length]).toEqual([request(), 0, 0]);
  });

  it('answers the last try within the limit as a refusal', () => {
    const { gate } = setup();
    refuse(gate, REFUSED_CODE_MAX - 1);

    expect(outcome(gate, request('wrong'))).toBeInstanceOf(SignUpCodeInvalidError);
  });

  it('limits the next try, also with the right code, for the rest of the window', () => {
    const { gate } = setup();
    refuse(gate, REFUSED_CODE_MAX);

    const error = outcome(gate, request(CODE));

    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAfterSeconds).toBe(REFUSED_CODE_WINDOW_MS / 1000);
  });

  it('counts missing codes', () => {
    const { gate } = setup();
    for (let i = 0; i < REFUSED_CODE_MAX; i += 1) outcome(gate, request());

    expect(outcome(gate, request(CODE))).toBeInstanceOf(RateLimitedError);
  });

  it('does not extend the wait with a limited try', () => {
    const { gate, clock } = setup();
    refuse(gate, REFUSED_CODE_MAX);
    clock.now += REFUSED_CODE_WINDOW_MS - 1;
    // As many limited tries as the limit: had they been recorded, they would still fill the window.
    for (let i = 0; i < REFUSED_CODE_MAX; i += 1) {
      expect(outcome(gate, request('wrong'))).toBeInstanceOf(RateLimitedError);
    }
    clock.now += 1;

    expect(outcome(gate, request(CODE))).toBe('admitted');
  });

  it('frees one try when only the oldest refusal is 15 minutes old', () => {
    const { gate, clock } = setup();
    refuse(gate, 1);
    clock.now += 60_000;
    refuse(gate, REFUSED_CODE_MAX - 1);
    clock.now += REFUSED_CODE_WINDOW_MS - 60_000;
    refuse(gate, 1);

    const error = outcome(gate, request(CODE));

    expect((error as RateLimitedError).retryAfterSeconds).toBe(60);
  });

  it('does not reset the count with a right code', () => {
    const { gate } = setup();
    refuse(gate, REFUSED_CODE_MAX - 1);
    gate.admit(request(CODE), IP);
    refuse(gate, 1);

    expect(outcome(gate, request(CODE))).toBeInstanceOf(RateLimitedError);
  });

  it('counts each client IP by itself', () => {
    const { gate } = setup();
    refuse(gate, REFUSED_CODE_MAX);

    expect(outcome(gate, request(CODE), from('203.0.113.2'))).toBe('admitted');
  });
});
