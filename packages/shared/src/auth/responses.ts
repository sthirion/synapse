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

export const passwordRejectionReason = z.enum(['too_short', 'too_long', 'common', 'breached']);
export type PasswordRejectionReason = z.infer<typeof passwordRejectionReason>;
