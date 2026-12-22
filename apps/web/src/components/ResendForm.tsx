import { VERIFY_CALLBACK, resendVerification } from '../services/auth';
import { EmailRequestForm } from './EmailRequestForm';

interface ResendFormProps {
  readonly initialEmail: string;
}

const MESSAGES = {
  emailLabel: 'resend.emailLabel',
  submit: 'resend.submit',
  submitting: 'resend.submitting',
  sent: 'resend.sent',
  rateLimited: 'resend.rateLimited',
} as const;

function sendVerificationLink(email: string) {
  return resendVerification({ email, callbackURL: VERIFY_CALLBACK });
}

/** Asks for a new verification link. */
export function ResendForm({ initialEmail }: ResendFormProps) {
  return (
    <EmailRequestForm initialEmail={initialEmail} send={sendVerificationLink} messages={MESSAGES} />
  );
}
