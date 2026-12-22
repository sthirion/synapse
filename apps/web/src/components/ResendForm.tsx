import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { VERIFY_CALLBACK, resendVerification } from '../services/auth';
import { validateEmail } from '../services/validation';
import { FormAlert } from './FormAlert';
import { SubmitButton } from './SubmitButton';
import { TextField } from './TextField';

interface ResendFormProps {
  readonly initialEmail: string;
}

/** Asks for a new verification link. The answer is neutral: the server also answers 200 when limited. */
export function ResendForm({ initialEmail }: ResendFormProps) {
  const { t } = useTranslation();
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(false);
  const form = useFormSubmit<'email', { email: string }>({
    fieldOrder: ['email'],
    fieldFallbacks: { email: 'authErrors.emailInvalid' },
    rateLimited: 'resend.rateLimited',
    validate: () => {
      const result = validateEmail(email);
      return result.ok
        ? { ok: true, body: { email: result.value } }
        : { ok: false, fields: { email: result.message } };
    },
    send: async ({ email: validEmail }) => {
      setSent(false);
      await resendVerification({ email: validEmail, callbackURL: VERIFY_CALLBACK });
      setSent(true);
    },
  });
  const emailError = form.errors.fields.email;

  return (
    <form noValidate onSubmit={form.handleSubmit} className="form">
      <TextField
        label={t('resend.emailLabel')}
        name="email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={setEmail}
        error={emailError ? t(emailError) : undefined}
        errorKey={form.failedSubmits}
        inputRef={form.fieldRef('email')}
      />
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
      {sent && !form.pending ? (
        <p role="status" className="form__status">
          {t('resend.sent')}
        </p>
      ) : null}
      <SubmitButton
        pending={form.pending}
        label={t('resend.submit')}
        busyLabel={t('resend.submitting')}
      />
    </form>
  );
}
