import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function SignInPage() {
  const { t } = useTranslation();
  useDocumentTitle(t('signIn.title'));
  return (
    <>
      <h1>{t('signIn.heading')}</h1>
      <p>{t('signIn.unavailable')}</p>
      <Link className="button button--secondary" to="/">
        {t('signIn.backHome')}
      </Link>
    </>
  );
}
