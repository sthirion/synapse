import { resendVerification, verifyCallbackFor } from '../services/auth';
import { EmailRequestForm } from './EmailRequestForm';

interface ResendFormProps {
  readonly initialEmail: string;
  /** The raw `next`: only an invitation path changes the callback. */
  readonly next?: string | null;
}

const MESSAGES = {
  emailLabel: 'resend.emailLabel',
  submit: 'resend.submit',
  submitting: 'resend.submitting',
  sent: 'resend.sent',
  rateLimited: 'resend.rateLimited',
} as const;

/** Asks for a new verification link. */
export function ResendForm({ initialEmail, next }: ResendFormProps) {
  return (
    <EmailRequestForm
      initialEmail={initialEmail}
      send={(email) => resendVerification({ email, callbackURL: verifyCallbackFor(next) })}
      messages={MESSAGES}
    />
  );
}
