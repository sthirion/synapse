import { useTranslation } from 'react-i18next';
import { PresentationBrowser } from '../components/PresentationBrowser';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useWorkspace } from '../hooks/useWorkspace';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';

/** The archived presentations of a workspace. */
export function ArchivePage() {
  const { t } = useTranslation();
  const { workspace } = useWorkspace();
  useDocumentTitle(t('archive.title', { name: useWorkspaceLabel()(workspace) }));
  return <PresentationBrowser key={workspace.id} archived heading={t('archive.heading')} />;
}
