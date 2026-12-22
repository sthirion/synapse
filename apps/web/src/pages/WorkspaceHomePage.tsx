import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useWorkspace } from '../hooks/useWorkspace';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';

/** The home of a workspace: a placeholder until presentations arrive. */
export function WorkspaceHomePage() {
  const { t } = useTranslation();
  const { workspace, role } = useWorkspace();
  const name = useWorkspaceLabel()(workspace);
  useDocumentTitle(t('workspace.home.title', { name }));

  return (
    <>
      <h1 className="text-wrap-anywhere">{name}</h1>
      <p>{t('workspace.home.role', { role: t(`workspace.role.${role}`) })}</p>
      <p>{t('workspace.home.empty')}</p>
    </>
  );
}
