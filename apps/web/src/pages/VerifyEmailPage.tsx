import { useTranslation } from 'react-i18next';
import { Link, Navigate, useSearchParams } from 'react-router';
import { ResendForm } from '../components/ResendForm';
import { SessionError, SessionLoading } from '../components/SessionStatus';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { DEFAULT_DESTINATION } from '../services/navigation';

const EXPIRED_ERROR = 'TOKEN_EXPIRED';

function VerificationFailed({ expired }: { readonly expired: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <h1>{expired ? t('verifyEmail.expiredHeading') : t('verifyEmail.invalidHeading')}</h1>
      <p>{expired ? t('verifyEmail.expiredMessage') : t('verifyEmail.invalidMessage')}</p>
      <ResendForm initialEmail="" />
      <p>
        <Link className="button button--secondary" to="/signin">
          {t('verifyEmail.signIn')}
        </Link>
      </p>
    </>
  );
}

/** The mail link has already signed the visitor in (session cookie); confirm it with `/api/me`. */
function VerificationSucceeded() {
  const { t } = useTranslation();
  // A cached signed-out answer must not decide a fresh verification.
  const session = useCurrentUser({ fresh: true });

  if (session.status === 'signedIn') return <Navigate replace to={DEFAULT_DESTINATION} />;
  if (session.status === 'signedOut') return <Navigate replace to="/signin" />;
  return (
    <>
      <h1>{t('verifyEmail.verifyingHeading')}</h1>
      {session.status === 'error' ? (
        <SessionError onRetry={session.refetch} />
      ) : (
        <SessionLoading message={t('verifyEmail.verifying')} />
      )}
    </>
  );
}

export function VerifyEmailPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const error = searchParams.get('error');
  useDocumentTitle(t('verifyEmail.title'));

  // Only the raw code picks the copy; it is never displayed.
  if (error) return <VerificationFailed expired={error === EXPIRED_ERROR} />;
  return <VerificationSucceeded />;
}
