import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function NotFoundPage() {
  const { t } = useTranslation();
  useDocumentTitle(t('notFound.title'));
  return (
    <>
      <h1>{t('notFound.heading')}</h1>
      <p>{t('notFound.message')}</p>
      <Link className="button button--secondary" to="/">
        {t('notFound.goHome')}
      </Link>
    </>
  );
}
