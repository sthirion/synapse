import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { passwordRejectionReason } from '@synapse/shared';
import {
  PASSWORD_REJECTED_CODES,
  PASSWORD_ROUTES,
  createPasswordHook,
  runPasswordHook,
} from './password-hook.js';
import type { PasswordContext, PasswordPolicy } from './password-policy.js';

function policyReturning(reason: 'too_short' | 'too_long' | 'common' | 'breached' | undefined) {
  const check = vi.fn<PasswordPolicy['check']>(() => Promise.resolve(reason));
  return { policy: { check } satisfies PasswordPolicy, check };
}

let noSession: Mock<() => Promise<PasswordContext | undefined>>;

beforeEach(() => {
  noSession = vi.fn<() => Promise<PasswordContext | undefined>>(() => Promise.resolve({}));
});

async function thrownBy(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('PASSWORD_ROUTES', () => {
  it('names the field of the three routes that set a password', () => {
    expect([...PASSWORD_ROUTES.entries()]).toEqual([
      ['/sign-up/email', 'password'],
      ['/reset-password', 'newPassword'],
      ['/change-password', 'newPassword'],
    ]);
  });
});

describe('PASSWORD_REJECTED_CODES', () => {
  it('has one distinct code per reason that fits the library code pattern', () => {
    const codes = passwordRejectionReason.options.map((reason) => PASSWORD_REJECTED_CODES[reason]);
    expect(codes).toEqual([
      'PASSWORD_REJECTED_TOO_SHORT',
      'PASSWORD_REJECTED_TOO_LONG',
      'PASSWORD_REJECTED_COMMON',
      'PASSWORD_REJECTED_BREACHED',
    ]);
    expect(codes.every((code) => /^[A-Z0-9_]{1,64}$/.test(code))).toBe(true);
  });
});

describe('runPasswordHook', () => {
  it.each([
    ['/sign-up/email', { password: 'p-sign-up' }, 'p-sign-up'],
    ['/reset-password', { newPassword: 'p-reset', token: 't' }, 'p-reset'],
    ['/change-password', { newPassword: 'p-change', currentPassword: 'old' }, 'p-change'],
  ])('checks the password field of %s', async (path, body, expected) => {
    const { policy, check } = policyReturning(undefined);

    await runPasswordHook(policy, { path, body, sessionContext: noSession });

    expect(check).toHaveBeenCalledTimes(1);
    expect(check.mock.calls[0]?.[0]).toBe(expected);
  });

  it.each([
    ['too_short', 'PASSWORD_REJECTED_TOO_SHORT'],
    ['too_long', 'PASSWORD_REJECTED_TOO_LONG'],
    ['common', 'PASSWORD_REJECTED_COMMON'],
    ['breached', 'PASSWORD_REJECTED_BREACHED'],
  ] as const)('throws a 400 library error with the code for %s', async (reason, code) => {
    const { policy } = policyReturning(reason);

    const error = await thrownBy(() =>
      runPasswordHook(policy, {
        path: '/sign-up/email',
        body: { password: 'secret-value-123' },
        sessionContext: noSession,
      }),
    );

    expect(error).toMatchObject({ statusCode: 400, body: { code } });
    expect(JSON.stringify(error)).not.toContain('secret-value-123');
    expect((error as Error).message).not.toContain('secret-value-123');
  });

  it('passes the sign-up email and name as context', async () => {
    const { policy, check } = policyReturning(undefined);

    await runPasswordHook(policy, {
      path: '/sign-up/email',
      body: { password: 'p', email: 'ada@example.com', name: 'Ada' },
      sessionContext: noSession,
    });

    expect(check.mock.calls[0]?.[1]).toEqual({ email: 'ada@example.com', displayName: 'Ada' });
    expect(noSession).not.toHaveBeenCalled();
  });

  it('leaves out context values that are not strings', async () => {
    const { policy, check } = policyReturning(undefined);

    await runPasswordHook(policy, {
      path: '/sign-up/email',
      body: { password: 'p', email: 5, name: '' },
      sessionContext: noSession,
    });

    expect(check.mock.calls[0]?.[1]).toEqual({});
  });

  it('uses the session user as context on change-password', async () => {
    const { policy, check } = policyReturning(undefined);
    const sessionContext = vi.fn(() =>
      Promise.resolve({ email: 'host@example.com', displayName: 'Host' }),
    );

    await runPasswordHook(policy, {
      path: '/change-password',
      body: { newPassword: 'p' },
      sessionContext,
    });

    expect(check.mock.calls[0]?.[1]).toEqual({ email: 'host@example.com', displayName: 'Host' });
  });

  it('does not run the policy on change-password without a session', async () => {
    const { policy, check } = policyReturning('breached');
    const sessionContext = vi.fn(() => Promise.resolve(undefined));

    const error = await thrownBy(() =>
      runPasswordHook(policy, {
        path: '/change-password',
        body: { newPassword: 'p', currentPassword: 'old' },
        sessionContext,
      }),
    );

    expect(error).toBeUndefined();
    expect(sessionContext).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
  });

  it('uses no account words on reset-password', async () => {
    const { policy, check } = policyReturning(undefined);

    await runPasswordHook(policy, {
      path: '/reset-password',
      body: { newPassword: 'p', token: 'x' },
      sessionContext: noSession,
    });

    expect(check.mock.calls[0]?.[1]).toEqual({});
    expect(noSession).not.toHaveBeenCalled();
  });

  it.each([
    '/sign-in/email',
    '/sign-out',
    '/verify-email',
    '/constructor',
    '/__proto__',
    undefined,
  ])('does not call the policy for %s', async (path) => {
    const { policy, check } = policyReturning('common');

    await runPasswordHook(policy, {
      path,
      body: { password: 'p', newPassword: 'p' },
      sessionContext: noSession,
    });

    expect(check).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing body', undefined],
    ['a null body', null],
    ['no password field', { email: 'a@b.io' }],
    ['a numeric password', { password: 12345 }],
    ['the wrong field for the route', { newPassword: 'p' }],
  ])('leaves %s to the library on sign-up', async (_name, body) => {
    const { policy, check } = policyReturning('common');

    await runPasswordHook(policy, { path: '/sign-up/email', body, sessionContext: noSession });

    expect(check).not.toHaveBeenCalled();
  });
});

describe('createPasswordHook', () => {
  const call = (policy: PasswordPolicy, path: string, body: unknown) =>
    createPasswordHook(policy)({ path, body, headers: new Headers(), context: {} } as never);

  it('rejects a bad password on a route that sets one', async () => {
    const { policy } = policyReturning('breached');

    const error = await thrownBy(() =>
      call(policy, '/reset-password', { newPassword: 'p', token: 't' }),
    );

    expect(error).toMatchObject({ statusCode: 400, body: { code: 'PASSWORD_REJECTED_BREACHED' } });
  });

  it('does not run the policy on change-password when no session is found', async () => {
    const { policy, check } = policyReturning('breached');

    const error = await thrownBy(() =>
      call(policy, '/change-password', { newPassword: 'p', currentPassword: 'old' }),
    );

    expect(error).toBeUndefined();
    expect(check).not.toHaveBeenCalled();
  });

  it('does nothing on another route', async () => {
    const { policy, check } = policyReturning('common');

    await call(policy, '/sign-in/email', { email: 'a@b.io', password: 'p' });

    expect(check).not.toHaveBeenCalled();
  });
});
