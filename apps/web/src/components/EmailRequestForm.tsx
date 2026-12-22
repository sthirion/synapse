import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { validateEmail, type MessageKey } from '../services/validation';
import { FormAlert } from './FormAlert';
import { SubmitButton } from './SubmitButton';
import { TextField } from './TextField';

interface EmailRequestFormProps {
  readonly initialEmail: string;
  /** Sends the request for a validated (trimmed, lowercased) address. */
  readonly send: (email: string) => Promise<unknown>;
  readonly messages: {
    readonly emailLabel: MessageKey;
    readonly submit: MessageKey;
    readonly submitting: MessageKey;
    readonly sent: MessageKey;
    readonly rateLimited: MessageKey;
  };
}

/** Asks the server to email a link. The answer is neutral: the server also answers 200 when limited. */
export function EmailRequestForm({ initialEmail, send, messages }: EmailRequestFormProps) {
  const { t } = useTranslation();
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(false);
  const form = useFormSubmit<'email', { email: string }>({
    fieldOrder: ['email'],
    fieldFallbacks: { email: 'authErrors.emailInvalid' },
    rateLimited: messages.rateLimited,
    validate: () => {
      const result = validateEmail(email);
      return result.ok
        ? { ok: true, body: { email: result.value } }
        : { ok: false, fields: { email: result.message } };
    },
    send: async ({ email: validEmail }) => {
      await send(validEmail);
      setSent(true);
    },
  });
  const emailError = form.errors.fields.email;

  // A new submit hides the previous status, including one that fails validation.
  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    setSent(false);
    form.handleSubmit(event);
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="form">
      <TextField
        label={t(messages.emailLabel)}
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
          {t(messages.sent)}
        </p>
      ) : null}
      <SubmitButton
        pending={form.pending}
        label={t(messages.submit)}
        busyLabel={t(messages.submitting)}
      />
    </form>
  );
}
