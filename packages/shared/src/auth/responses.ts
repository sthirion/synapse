import { z } from 'zod';

export const meResponse = z.object({
  user: z.object({
    id: z.string().min(1),
    email: z.string(),
    displayName: z.string(),
    emailVerified: z.boolean(),
  }),
  sessionExpiresAt: z.iso.datetime(),
});
export type MeResponse = z.infer<typeof meResponse>;

/** `GET /api/sign-up-options`: what the sign-up form has to ask for. */
export const signUpOptionsResponse = z.object({ codeRequired: z.boolean() });
export type SignUpOptionsResponse = z.infer<typeof signUpOptionsResponse>;

export const passwordRejectionReason = z.enum(['too_short', 'too_long', 'common', 'breached']);
export type PasswordRejectionReason = z.infer<typeof passwordRejectionReason>;

/** The one answer for a refused new password; `path` is the body field that carried it. */
export const passwordRejectedError = z.object({
  error: z.object({
    code: z.literal('password_rejected'),
    message: z.string(),
    details: z.tuple([
      z.object({
        path: z.enum(['password', 'newPassword']),
        message: passwordRejectionReason,
      }),
    ]),
  }),
});
export type PasswordRejectedError = z.infer<typeof passwordRejectedError>;
