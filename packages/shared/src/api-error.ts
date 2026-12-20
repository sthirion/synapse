import { z } from 'zod';

export const ApiErrorCode = z.enum([
  'validation_failed',
  'unauthenticated',
  'forbidden',
  'origin_rejected',
  'not_found',
  'payload_too_large',
  'internal_error',
  'invalid_credentials',
  'email_not_verified',
  'password_rejected',
  'invalid_current_password',
  'invalid_token',
  'rate_limited',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

export const ApiErrorDetail = z.object({
  path: z.string(),
  message: z.string(),
});
export type ApiErrorDetail = z.infer<typeof ApiErrorDetail>;

export const ApiError = z.object({
  error: z.object({
    code: ApiErrorCode,
    message: z.string(),
    details: z.array(ApiErrorDetail).optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;
