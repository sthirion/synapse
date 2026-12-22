import type { ChangePasswordRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import type { ApiRequestError } from '../services/api';
import { changePassword } from '../services/auth';
import { mapPasswordRejection } from '../services/passwordRejection';
import { endSessionWhenUnauthenticated, mapUnauthenticated } from '../services/session';
import { validateExistingPassword, validateNewPassword } from '../services/validation';
import { FormAlert } from './FormAlert';
import { PasswordField } from './PasswordField';
import { SubmitButton } from './SubmitButton';

type PasswordSectionField = 'currentPassword' | 'newPassword';

const FIELD_ORDER: readonly PasswordSectionField[] = ['currentPassword', 'newPassword'];

function mapPasswordSectionError(
  error: ApiRequestError,
): FormErrors<PasswordSectionField> | undefined {
  if (error.code === 'invalid_current_password') {
    return { fields: { currentPassword: 'account.passwordIncorrect' } };
  }
  return mapUnauthenticated(error) ?? mapPasswordRejection(error, 'newPassword');
}

/** The server revokes other sessions and gives this tab a new cookie, so the presenter stays signed in. */
export function PasswordSection() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const headingId = useId();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [changed, setChanged] = useState(false);
  const form = useFormSubmit<PasswordSectionField, ChangePasswordRequest>({
    fieldOrder: FIELD_ORDER,
    fieldFallbacks: {
      currentPassword: 'authErrors.passwordInvalid',
      newPassword: 'authErrors.passwordInvalid',
    },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const current = validateExistingPassword(currentPassword);
      const next = validateNewPassword(newPassword);
      if (current.ok && next.ok) {
        return {
          ok: true,
          body: {
            currentPassword: current.value,
            newPassword: next.value,
            revokeOtherSessions: true,
          },
        };
      }
      return {
        ok: false,
        fields: {
          ...(current.ok ? {} : { currentPassword: current.message }),
          ...(next.ok ? {} : { newPassword: next.message }),
        },
      };
    },
    send: async (body) => {
      await changePassword(body);
      setCurrentPassword('');
      setNewPassword('');
      setChanged(true);
    },
    mapError: mapPasswordSectionError,
    onError: (error) => {
      if (error.code === 'invalid_current_password') setCurrentPassword('');
      endSessionWhenUnauthenticated(queryClient, error);
    },
  });
  const { fields } = form.errors;

  // A new submit empties the status first, including one that fails validation.
  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    setChanged(false);
    form.handleSubmit(event);
  }

  return (
    <section className="account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('account.password.heading')}</h2>
      <form noValidate onSubmit={handleSubmit} className="form">
        <PasswordField
          mode="current"
          label={t('account.password.currentLabel')}
          name="currentPassword"
          value={currentPassword}
          onChange={setCurrentPassword}
          error={fields.currentPassword ? t(fields.currentPassword) : undefined}
          errorKey={form.failedSubmits}
          inputRef={form.fieldRef('currentPassword')}
        />
        <PasswordField
          mode="new"
          label={t('account.password.newLabel')}
          name="newPassword"
          value={newPassword}
          onChange={setNewPassword}
          error={fields.newPassword ? t(fields.newPassword) : undefined}
          errorKey={form.failedSubmits}
          inputRef={form.fieldRef('newPassword')}
        />
        <p className="form__hint">{t('account.password.note')}</p>
        <FormAlert
          message={form.errors.form ? t(form.errors.form) : undefined}
          alertKey={form.failedSubmits}
        />
        <SubmitButton
          pending={form.pending}
          label={t('account.password.submit')}
          busyLabel={t('account.password.submitting')}
        />
        <p role="status" className="form__status">
          {changed ? t('account.password.changed') : ''}
        </p>
      </form>
    </section>
  );
}
