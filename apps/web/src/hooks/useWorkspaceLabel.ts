import type { WorkspaceKind } from '@synapse/shared';
import { useTranslation } from 'react-i18next';

/** The text for a workspace: the translated "Personal" for a personal one, never its stored name. */
export function useWorkspaceLabel(): (workspace: {
  readonly name: string;
  readonly kind: WorkspaceKind;
}) => string {
  const { t } = useTranslation();
  return (workspace) => (workspace.kind === 'personal' ? t('workspace.personal') : workspace.name);
}
