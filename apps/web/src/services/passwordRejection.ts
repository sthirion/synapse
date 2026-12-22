import { passwordRejectionReason } from '@synapse/shared';
import type { FormErrors } from '../hooks/useFormSubmit';
import type { ApiRequestError } from './api';
import type { MessageKey } from './validation';

const REJECTION_MESSAGES: Record<string, MessageKey> = {
  too_short: 'authErrors.passwordTooShort',
  too_long: 'authErrors.passwordTooLong',
  common: 'authErrors.passwordCommon',
  breached: 'authErrors.passwordBreached',
};

/**
 * Maps `password_rejected` onto the given field in our words; an unknown reason gets a neutral message.
 * Returns `undefined` for any other error so the shared mapping applies.
 */
export function mapPasswordRejection<Field extends string>(
  error: ApiRequestError,
  field: Field,
): FormErrors<Field> | undefined {
  if (error.code !== 'password_rejected') return undefined;
  const reason = passwordRejectionReason.safeParse(error.details?.[0]?.message);
  const message = reason.success ? REJECTION_MESSAGES[reason.data] : undefined;
  return {
    fields: { [field]: message ?? 'authErrors.passwordOther' } as FormErrors<Field>['fields'],
  };
}
