import { useTranslation } from 'react-i18next';
import { PresentationBrowser } from '../components/PresentationBrowser';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useWorkspace } from '../hooks/useWorkspace';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';

/** The active presentations of a workspace. */
export function LibraryPage() {
  const { t } = useTranslation();
  const { workspace } = useWorkspace();
  useDocumentTitle(t('library.title', { name: useWorkspaceLabel()(workspace) }));
  // Keyed: moving to another workspace starts with a clean page.
  return <PresentationBrowser key={workspace.id} archived={false} heading={t('library.heading')} />;
}
