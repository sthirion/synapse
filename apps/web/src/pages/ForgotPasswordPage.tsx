import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmailRequestForm } from '../components/EmailRequestForm';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { RESET_CALLBACK, requestPasswordReset } from '../services/auth';

const MESSAGES = {
  emailLabel: 'forgotPassword.emailLabel',
  submit: 'forgotPassword.submit',
  submitting: 'forgotPassword.submitting',
  sent: 'forgotPassword.sent',
  rateLimited: 'resend.rateLimited',
} as const;

function sendResetLink(email: string) {
  return requestPasswordReset({ email, redirectTo: RESET_CALLBACK });
}

/** No route guard: a signed-in presenter may also ask for a reset (D5). */
export function ForgotPasswordPage() {
  const { t } = useTranslation();
  useDocumentTitle(t('forgotPassword.title'));
  return (
    <>
      <h1>{t('forgotPassword.heading')}</h1>
      <p>{t('forgotPassword.intro')}</p>
      <EmailRequestForm initialEmail="" send={sendResetLink} messages={MESSAGES} />
      <p>
        <Link className="button button--secondary" to="/signin">
          {t('forgotPassword.backToSignIn')}
        </Link>
      </p>
    </>
  );
}
