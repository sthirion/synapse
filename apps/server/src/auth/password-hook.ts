import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import type { PasswordRejectionReason } from '@synapse/shared';
import type { PasswordContext, PasswordPolicy } from './password-policy.js';

export type PasswordField = 'password' | 'newPassword';

/** The library routes that set a password, and the body field that carries it. */
export const PASSWORD_ROUTES: ReadonlyMap<string, PasswordField> = new Map([
  ['/sign-up/email', 'password'],
  ['/reset-password', 'newPassword'],
  ['/change-password', 'newPassword'],
]);

/** One library error code per reason; the public rewrite maps them back. */
export const PASSWORD_REJECTED_CODES: Readonly<Record<PasswordRejectionReason, string>> = {
  too_short: 'PASSWORD_REJECTED_TOO_SHORT',
  too_long: 'PASSWORD_REJECTED_TOO_LONG',
  common: 'PASSWORD_REJECTED_COMMON',
  breached: 'PASSWORD_REJECTED_BREACHED',
};

export interface PasswordHookInput {
  path: string | undefined;
  body: unknown;
  /** Loads the signed-in user's words, or undefined without a session; only called on change-password. */
  sessionContext: () => Promise<PasswordContext | undefined>;
  /** Loads the words of the account that owns a reset token; `{}` for an unknown or expired one. */
  tokenContext: (token: string) => Promise<PasswordContext>;
}

function stringField(body: unknown, name: string): string | undefined {
  const value = (body as Record<string, unknown> | null | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
}

async function contextFor(
  path: string,
  input: PasswordHookInput,
): Promise<PasswordContext | undefined> {
  if (path === '/sign-up/email') {
    const email = stringField(input.body, 'email');
    const displayName = stringField(input.body, 'name');
    return { ...(email ? { email } : {}), ...(displayName ? { displayName } : {}) };
  }
  if (path === '/change-password') return input.sessionContext();
  if (path === '/reset-password') {
    const token = stringField(input.body, 'token');
    return token ? input.tokenContext(token) : {};
  }
  return {};
}

/**
 * Runs the policy for the routes that set a password and throws the library error for a rejection.
 * Other paths, and bodies without a string password field, are left to the library.
 */
export async function runPasswordHook(
  policy: PasswordPolicy,
  input: PasswordHookInput,
): Promise<void> {
  const path = input.path;
  const field = path === undefined ? undefined : PASSWORD_ROUTES.get(path);
  if (path === undefined || field === undefined) return;
  const password = stringField(input.body, field);
  if (password === undefined) return;

  const context = await contextFor(path, input);
  // No session on change-password: the library answers 401, so skip the policy and the HIBP call.
  if (context === undefined) return;
  const reason = await policy.check(password, context);
  if (reason === undefined) return;
  // The message carries no password data and is never read by the app.
  throw new APIError('BAD_REQUEST', {
    message: 'Password is not allowed.',
    code: PASSWORD_REJECTED_CODES[reason],
  });
}

export function createPasswordHook(policy: PasswordPolicy) {
  return createAuthMiddleware(async (ctx) => {
    await runPasswordHook(policy, {
      path: ctx.path,
      body: ctx.body,
      sessionContext: async () => {
        const session = await getSessionFromCtx(ctx);
        return session ? { email: session.user.email, displayName: session.user.name } : undefined;
      },
      // Read-only lookups through the library, which hashes the identifier; nothing is consumed.
      tokenContext: async (token) => {
        const { internalAdapter } = ctx.context;
        const verification = await internalAdapter.findVerificationValue(`reset-password:${token}`);
        if (!verification || verification.expiresAt < new Date()) return {};
        const user = await internalAdapter.findUserById(verification.value);
        return user ? { email: user.email, displayName: user.name } : {};
      },
    });
  });
}
