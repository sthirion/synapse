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
      {/* A full load, so that page files replaced by a new deploy are fetched again. */}
      <Link className="button button--secondary" to="/" reloadDocument>
        {t('error.goHome')}
      </Link>
    </>
  );
}
