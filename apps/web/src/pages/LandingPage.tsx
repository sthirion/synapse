import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function LandingPage() {
  const { t } = useTranslation();
  useDocumentTitle(t('landing.title'));
  return (
    <>
      <h1>{t('landing.heading')}</h1>
      <p>{t('landing.intro')}</p>
      <div className="actions">
        <Link className="button button--primary" to="/join">
          {t('landing.join')}
        </Link>
        <Link className="button button--secondary" to="/signin">
          {t('landing.signIn')}
        </Link>
      </div>
    </>
  );
}
