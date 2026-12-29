import { z } from 'zod';
import {
  RESET_TOKEN_MAX_LENGTH,
  SIGN_UP_CODE_MAX_LENGTH,
  displayNameSchema,
  emailSchema,
  existingPasswordSchema,
  passwordSchema,
} from './fields.js';

import { INVITATION_TOKEN_LENGTH, invitationTokenSchema } from '../workspaces/requests.js';

export const VERIFY_EMAIL_CALLBACK = '/verify-email';
const INVITE_CALLBACK_PREFIX = `${VERIFY_EMAIL_CALLBACK}?next=%2Finvite%2F`;

/**
 * The invite callback, matched as one exact string: never decoded and checked again, never parsed
 * into parameters.
 */
export const INVITE_VERIFY_CALLBACK_PATTERN = new RegExp(
  `^\\/verify-email\\?next=%2Finvite%2F[A-Za-z0-9_-]{${INVITATION_TOKEN_LENGTH}}$`,
);

/** The callback that returns an invitee to their invitation after email verification. */
export function inviteVerifyCallback(token: string): string {
  return `${INVITE_CALLBACK_PREFIX}${invitationTokenSchema.parse(token)}`;
}

/** The invitation token of an exact invite callback; undefined for any other value. */
export function inviteTokenOfCallback(callback: string): string | undefined {
  return INVITE_VERIFY_CALLBACK_PATTERN.test(callback)
    ? callback.slice(INVITE_CALLBACK_PREFIX.length)
    : undefined;
}

const verifyCallback = z.union([
  z.literal(VERIFY_EMAIL_CALLBACK),
  z.string().regex(INVITE_VERIFY_CALLBACK_PATTERN),
]);

export const signUpRequest = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  name: displayNameSchema,
  callbackURL: verifyCallback,
  /** Needed only when the server has a sign-up code; empty after trimming counts as missing. */
  signUpCode: z.string().trim().max(SIGN_UP_CODE_MAX_LENGTH).optional(),
});
export type SignUpRequest = z.infer<typeof signUpRequest>;

/** The token of a mailed link; the bound limits work on a hostile body. */
const linkToken = z.string().min(1).max(2048);

/** Verifying an address also proves the password that was chosen at sign-up. */
export const confirmEmailRequest = z.strictObject({
  token: linkToken,
  password: existingPasswordSchema,
});
export type ConfirmEmailRequest = z.infer<typeof confirmEmailRequest>;

export const approveEmailChangeRequest = z.strictObject({ token: linkToken });
export type ApproveEmailChangeRequest = z.infer<typeof approveEmailChangeRequest>;

export const signInRequest = z.strictObject({
  email: emailSchema,
  password: existingPasswordSchema,
});
export type SignInRequest = z.infer<typeof signInRequest>;

export const resendVerificationRequest = z.strictObject({
  email: emailSchema,
  callbackURL: verifyCallback,
});
export type ResendVerificationRequest = z.infer<typeof resendVerificationRequest>;

export const requestPasswordResetRequest = z.strictObject({
  email: emailSchema,
  redirectTo: z.literal('/reset-password'),
});
export type RequestPasswordResetRequest = z.infer<typeof requestPasswordResetRequest>;

export const resetPasswordRequest = z.strictObject({
  newPassword: passwordSchema,
  token: z.string().min(1).max(RESET_TOKEN_MAX_LENGTH),
});
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequest>;

export const changePasswordRequest = z.strictObject({
  currentPassword: existingPasswordSchema,
  newPassword: passwordSchema,
  revokeOtherSessions: z.literal(true),
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequest>;

export const updateDisplayNameRequest = z.strictObject({
  name: displayNameSchema,
});
export type UpdateDisplayNameRequest = z.infer<typeof updateDisplayNameRequest>;

export const changeEmailRequest = z.strictObject({
  newEmail: emailSchema,
  callbackURL: z.literal('/account?email=changed'),
});
export type ChangeEmailRequest = z.infer<typeof changeEmailRequest>;

export const deleteAccountRequest = z.strictObject({
  password: existingPasswordSchema,
});
export type DeleteAccountRequest = z.infer<typeof deleteAccountRequest>;
