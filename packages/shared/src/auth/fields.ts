import { z } from 'zod';

export const EMAIL_MAX_LENGTH = 254;
export const DISPLAY_NAME_MAX_LENGTH = 50;
export const PASSWORD_MIN_LENGTH = 15;

/** Bounds of the operator's sign-up code; a submitted code has only the upper one. */
export const SIGN_UP_CODE_MIN_LENGTH = 12;
export const SIGN_UP_CODE_MAX_LENGTH = 100;

export const PASSWORD_MAX_LENGTH = 128;
export const RESET_TOKEN_MAX_LENGTH = 256;

const CONTROL_CHARACTER = /\p{Cc}/u;

/** Counts Unicode code points (not UTF-16 units) after NFKC normalization. */
function codePointsAfterNfkc(value: string): number {
  return [...value.normalize('NFKC')].length;
}

function codePoints(value: string): number {
  return [...value].length;
}

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(EMAIL_MAX_LENGTH));

export const displayNameSchema = z
  .string()
  .trim()
  .refine((value) => codePoints(value) >= 1, { message: 'Display name is required.' })
  .refine((value) => codePoints(value) <= DISPLAY_NAME_MAX_LENGTH, {
    message: `Display name must be at most ${DISPLAY_NAME_MAX_LENGTH} characters.`,
  })
  .refine((value) => !CONTROL_CHARACTER.test(value), {
    message: 'Display name must not contain control characters.',
  });

/** A password being set: 15 to 128 code points after NFKC. The value is not trimmed or changed. */
export const passwordSchema = z
  .string()
  .refine((value) => codePointsAfterNfkc(value) >= PASSWORD_MIN_LENGTH, {
    message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`,
    // The reason identifies a length issue for callers; they never compare the message text.
    params: { reason: 'too_short' },
  })
  .refine((value) => codePointsAfterNfkc(value) <= PASSWORD_MAX_LENGTH, {
    message: `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`,
    params: { reason: 'too_long' },
  });

/** A password that is verified, never set: no minimum beyond one character. */
export const existingPasswordSchema = z
  .string()
  .refine((value) => codePointsAfterNfkc(value) >= 1, { message: 'Password is required.' })
  .refine((value) => codePointsAfterNfkc(value) <= PASSWORD_MAX_LENGTH, {
    message: `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`,
  });
