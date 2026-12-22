import type { ChangeEmailRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { EMAIL_CHANGE_CALLBACK, changeEmail } from '../services/auth';
import { endSessionWhenUnauthenticated, mapUnauthenticated } from '../services/session';
import { validateEmail } from '../services/validation';
import { FormAlert } from './FormAlert';
import { SubmitButton } from './SubmitButton';
import { TextField } from './TextField';

interface EmailSectionProps {
  readonly currentEmail: string;
}

/** The server answers neutrally for a taken address, so the success text never repeats the new one. */
export function EmailSection({ currentEmail }: EmailSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const headingId = useId();
  const [newEmail, setNewEmail] = useState('');
  const [sent, setSent] = useState(false);
  const form = useFormSubmit<'newEmail', ChangeEmailRequest>({
    fieldOrder: ['newEmail'],
    fieldFallbacks: { newEmail: 'account.email.unchanged' },
    rateLimited: 'resend.rateLimited',
    validate: () => {
      const result = validateEmail(newEmail);
      if (!result.ok) return { ok: false, fields: { newEmail: result.message } };
      if (result.value === currentEmail.trim().toLowerCase()) {
        return { ok: false, fields: { newEmail: 'account.email.unchanged' } };
      }
      return {
        ok: true,
        body: { newEmail: result.value, callbackURL: EMAIL_CHANGE_CALLBACK },
      };
    },
    send: async (body) => {
      await changeEmail(body);
      setNewEmail('');
      setSent(true);
    },
    mapError: mapUnauthenticated,
    onError: (error) => endSessionWhenUnauthenticated(queryClient, error),
  });
  const emailError = form.errors.fields.newEmail;

  // A new submit empties the status first, including one that fails validation.
  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    setSent(false);
    form.handleSubmit(event);
  }

  return (
    <section className="account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('account.email.heading')}</h2>
      <p>{t('account.email.current', { email: currentEmail })}</p>
      <form noValidate onSubmit={handleSubmit} className="form">
        <TextField
          label={t('account.email.newLabel')}
          name="newEmail"
          type="email"
          autoComplete="email"
          value={newEmail}
          onChange={setNewEmail}
          error={emailError ? t(emailError) : undefined}
          errorKey={form.failedSubmits}
          inputRef={form.fieldRef('newEmail')}
        />
        <FormAlert
          message={form.errors.form ? t(form.errors.form) : undefined}
          alertKey={form.failedSubmits}
        />
        <SubmitButton
          pending={form.pending}
          label={t('account.email.submit')}
          busyLabel={t('account.email.submitting')}
        />
        <p role="status" className="form__status">
          {sent ? t('account.email.sent') : ''}
        </p>
      </form>
    </section>
  );
}
