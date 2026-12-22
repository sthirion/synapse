import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  displayNameSchema,
  emailSchema,
  existingPasswordSchema,
  passwordSchema,
  resetPasswordRequest,
} from '@synapse/shared';
import type { ParseKeys } from 'i18next';

// The shared package does not export these two limits; the schemas enforce them, these pick the message.
const EMAIL_MAX_LENGTH = 254;
const DISPLAY_NAME_MAX_LENGTH = 50;

export type MessageKey = ParseKeys;

export type FieldResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: MessageKey };

/** A reset token from the link: 1 to 256 characters. Anything else cannot be a token the server issued. */
export function isUsableResetToken(value: string | null): value is string {
  return resetPasswordRequest.shape.token.safeParse(value).success;
}

/** Code points after NFKC normalization, the unit the server counts password length in. */
export function passwordLength(value: string): number {
  return [...value.normalize('NFKC')].length;
}

function codePointCount(value: string): number {
  return [...value].length;
}

export function validateEmail(value: string): FieldResult {
  const parsed = emailSchema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };
  const message =
    value.trim().length > EMAIL_MAX_LENGTH ? 'authErrors.emailTooLong' : 'authErrors.emailInvalid';
  return { ok: false, message };
}

export function validateDisplayName(value: string): FieldResult {
  const parsed = displayNameSchema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };
  const count = codePointCount(value.trim());
  if (count < 1) return { ok: false, message: 'authErrors.nameRequired' };
  if (count > DISPLAY_NAME_MAX_LENGTH) return { ok: false, message: 'authErrors.nameTooLong' };
  return { ok: false, message: 'authErrors.nameControl' };
}

/** A password being set: 15 to 128 code points. The value is returned unchanged. */
export function validateNewPassword(value: string): FieldResult {
  if (passwordSchema.safeParse(value).success) return { ok: true, value };
  const message =
    passwordLength(value) < PASSWORD_MIN_LENGTH
      ? 'authErrors.passwordTooShort'
      : 'authErrors.passwordTooLong';
  return { ok: false, message };
}

/** A password being checked: 1 to 128 code points. The value is returned unchanged. */
export function validateExistingPassword(value: string): FieldResult {
  if (existingPasswordSchema.safeParse(value).success) return { ok: true, value };
  const message =
    passwordLength(value) > PASSWORD_MAX_LENGTH
      ? 'authErrors.passwordTooLong'
      : 'authErrors.passwordRequired';
  return { ok: false, message };
}
