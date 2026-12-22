import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/** Shown for a workspace the host cannot access: non-member, unknown or malformed id. */
export function WorkspaceNotFound() {
  const { t } = useTranslation();
  useDocumentTitle(t('workspace.notFound.title'));
  return (
    <>
      <h1>{t('workspace.notFound.heading')}</h1>
      <p>{t('workspace.notFound.message')}</p>
      <Link className="button button--secondary" to="/w">
        {t('workspace.notFound.link')}
      </Link>
    </>
  );
}
