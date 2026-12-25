import { can as canDo, type WorkspaceAction } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useMatch, useParams } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  WorkspaceAccessContext,
  WorkspaceContext,
  type WorkspaceAccessValue,
  type WorkspaceValue,
} from '../hooks/useWorkspace';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';
import { useWorkspaceQuery } from '../hooks/useWorkspaceQueries';
import { clearLastWorkspaceId, writeLastWorkspaceId } from '../services/lastWorkspace';
import { isAccessChange, isWorkspaceNotFound } from '../services/workspaces';
import { SessionError, SessionLoading } from './SessionStatus';
import { WorkspaceNotFound } from './WorkspaceNotFound';

/** Loads the workspace of `/w/:workspaceId`, shows its name and sub-navigation and provides `useWorkspace()`. */
export function WorkspaceLayout() {
  const { workspaceId = '' } = useParams();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const labelOf = useWorkspaceLabel();
  const query = useWorkspaceQuery(workspaceId);
  // The presenter view and the remote are full pages of their own, inside the workspace's contexts.
  const presenting = useMatch('/w/:workspaceId/s/:sessionId/present');
  const remoting = useMatch('/w/:workspaceId/s/:sessionId/remote');
  const bare = presenting !== null || remoting !== null;
  const [noticeFor, setNoticeFor] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [shownFor, setShownFor] = useState(workspaceId);
  if (shownFor !== workspaceId) {
    // The layout stays mounted when only the id changes: leaving a workspace drops its notice for good.
    setShownFor(workspaceId);
    setNoticeFor(null);
  }

  const { data: workspace, error } = query;
  const notFound = isWorkspaceNotFound(error);

  const report = useCallback(
    (reported: unknown) => {
      if (!isAccessChange(reported)) return;
      setNoticeFor(workspaceId);
      setEpoch((value) => value + 1);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspace(workspaceId) });
    },
    [queryClient, workspaceId],
  );

  const hadWorkspace = workspace !== undefined;
  useEffect(() => {
    // The workspace call itself failed after it had loaded: show the notice and refresh the list.
    // The workspace is not refetched here, so a repeating failure cannot loop.
    if (!hadWorkspace || !isAccessChange(error)) return;
    setNoticeFor(workspaceId);
    setEpoch((value) => value + 1);
    void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
  }, [error, hadWorkspace, workspaceId, queryClient]);

  const loadedId = workspace?.id;
  useEffect(() => {
    if (notFound) clearLastWorkspaceId(workspaceId);
    else if (loadedId !== undefined && !error) writeLastWorkspaceId(loadedId);
  }, [notFound, loadedId, error, workspaceId]);

  const value = useMemo<WorkspaceValue | null>(
    () =>
      workspace
        ? {
            workspace,
            role: workspace.role,
            can: (action: WorkspaceAction) => canDo(workspace.role, action, workspace.kind),
          }
        : null,
    [workspace],
  );
  const access = useMemo<WorkspaceAccessValue>(() => ({ epoch, report }), [epoch, report]);

  // Rendered in every state so the region exists before its text changes and is announced.
  const notice = (
    <p role="status" className="form__status workspace-notice">
      {noticeFor === workspaceId ? t('workspace.accessChanged') : ''}
    </p>
  );

  let body: ReactNode;
  if (notFound) {
    body = <WorkspaceNotFound />;
  } else if (!value || !workspace) {
    body =
      query.isError && !query.isFetching ? (
        <SessionError
          message={t('workspace.loadError')}
          retryLabel={t('workspace.retry')}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SessionLoading message={t('workspace.loading')} />
      );
  } else {
    body = (
      <WorkspaceContext value={value}>
        <WorkspaceAccessContext value={access}>
          {bare ? null : (
            <>
              <p className="workspace-name text-wrap-anywhere">{labelOf(workspace)}</p>
              <nav aria-label={t('workspace.nav.label')} className="workspace-nav">
                <ul className="workspace-nav__list">
                  <li>
                    <NavLink end className="workspace-nav__link" to={`/w/${workspace.id}`}>
                      {t('workspace.nav.library')}
                    </NavLink>
                  </li>
                  <li>
                    <NavLink className="workspace-nav__link" to={`/w/${workspace.id}/archive`}>
                      {t('workspace.nav.archive')}
                    </NavLink>
                  </li>
                  {workspace.kind === 'organization' ? (
                    <>
                      {value.can('members.view') ? (
                        <li>
                          <NavLink
                            className="workspace-nav__link"
                            to={`/w/${workspace.id}/members`}
                          >
                            {t('workspace.nav.members')}
                          </NavLink>
                        </li>
                      ) : null}
                      <li>
                        <NavLink className="workspace-nav__link" to={`/w/${workspace.id}/settings`}>
                          {t('workspace.nav.settings')}
                        </NavLink>
                      </li>
                    </>
                  ) : null}
                </ul>
              </nav>
            </>
          )}
          <Outlet />
        </WorkspaceAccessContext>
      </WorkspaceContext>
    );
  }

  return (
    <>
      {notice}
      {body}
    </>
  );
}
