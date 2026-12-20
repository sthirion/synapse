import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/** Generic on purpose: never shows the error message, stack or component name. */
export function ErrorPage() {
  const { t } = useTranslation();
  useDocumentTitle(t('error.title'));
  return (
    <>
      <h1>{t('error.heading')}</h1>
      <p>{t('error.message')}</p>
      <Link className="button button--secondary" to="/">
        {t('error.goHome')}
      </Link>
    </>
  );
}
