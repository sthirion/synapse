import { z } from 'zod';
import {
  RESET_TOKEN_MAX_LENGTH,
  displayNameSchema,
  emailSchema,
  existingPasswordSchema,
  passwordSchema,
} from './fields.js';

const verifyCallback = z.literal('/verify-email');

export const signUpRequest = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  name: displayNameSchema,
  callbackURL: verifyCallback,
});
export type SignUpRequest = z.infer<typeof signUpRequest>;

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
