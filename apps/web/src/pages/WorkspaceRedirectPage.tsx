import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';
import { SessionError, SessionLoading } from '../components/SessionStatus';
import { useWorkspaceList } from '../hooks/useWorkspaceQueries';
import { readLastWorkspaceId } from '../services/lastWorkspace';

/** `/w`: opens the last-used workspace if the host still has it, else the personal workspace. */
export function WorkspaceRedirectPage() {
  const { t } = useTranslation();
  // Ask again on every visit: a cached list may still hold a workspace that was deleted meanwhile.
  const list = useWorkspaceList({ enabled: true, fresh: true });

  if (list.isFetching) return <SessionLoading message={t('workspace.redirect.loading')} />;

  const workspaces = list.isError ? undefined : list.data;
  const lastId = readLastWorkspaceId();
  const target =
    workspaces?.find((workspace) => workspace.id === lastId) ??
    workspaces?.find((workspace) => workspace.kind === 'personal');
  if (target) return <Navigate replace to={`/w/${target.id}`} />;

  return (
    <SessionError
      message={t('workspace.redirect.error')}
      retryLabel={t('workspace.redirect.retry')}
      onRetry={() => void list.refetch()}
    />
  );
}
