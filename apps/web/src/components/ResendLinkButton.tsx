import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { resendVerification, verifyCallbackFor } from '../services/auth';
import { FormAlert } from './FormAlert';

interface ResendLinkButtonProps {
  /** An address that already passed the email schema. */
  readonly email: string;
  /** The raw `next`: only an invitation path changes the callback. */
  readonly next?: string | null;
}

/** "Send another link" for the unverified sign-in refusal; the address is the one just submitted. */
export function ResendLinkButton({ email, next }: ResendLinkButtonProps) {
  const { t } = useTranslation();
  const [sent, setSent] = useState(false);
  const form = useFormSubmit<never, string>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'resend.rateLimited',
    validate: () => ({ ok: true, body: email }),
    send: async (address) => {
      setSent(false);
      await resendVerification({ email: address, callbackURL: verifyCallbackFor(next) });
      setSent(true);
    },
  });

  return (
    <>
      <button
        type="button"
        className="button button--secondary"
        aria-busy={form.pending ? 'true' : undefined}
        aria-disabled={form.pending ? 'true' : undefined}
        onClick={() => {
          void form.submit();
        }}
      >
        {form.pending ? t('resend.submitting') : t('signIn.sendAnother')}
      </button>
      {sent && !form.pending ? (
        <p role="status" className="form__status">
          {t('resend.sent')}
        </p>
      ) : null}
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
    </>
  );
}
