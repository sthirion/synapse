import { can as canDo, type WorkspaceAction } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useMatch, useParams } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  WorkspaceAccessContext,
  WorkspaceContext,
  type WorkspaceAccessValue,
  type WorkspaceValue,
} from '../hooks/useWorkspace';
import { useHeaderSlot } from '../hooks/useHeaderSlot';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { SIDE_MENU_QUERY } from '../hooks/useSideMenu';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';
import { useWorkspaceQuery } from '../hooks/useWorkspaceQueries';
import { clearLastWorkspaceId, writeLastWorkspaceId } from '../services/lastWorkspace';
import { isAccessChange, isWorkspaceNotFound } from '../services/workspaces';
import { MenuIcon } from './MenuIcon';
import { MenuShortcuts } from './MenuShortcuts';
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
  const editing = useMatch('/w/:workspaceId/p/:presentationId') !== null;
  const slot = useHeaderSlot();
  const wide = useMediaQuery(SIDE_MENU_QUERY);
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
    const nav = (
      <nav aria-label={t('workspace.nav.label')} className="workspace-nav">
        <ul className="workspace-nav__list">
          <li>
            <NavLink
              end
              // An open presentation belongs to the library, but is not the library page itself.
              className={`workspace-nav__link${editing ? ' workspace-nav__link--within' : ''}`}
              to={`/w/${workspace.id}`}
              title={t('workspace.nav.library')}
            >
              <MenuIcon name="library" />
              <span className="menu-text">{t('workspace.nav.library')}</span>
            </NavLink>
          </li>
          <li>
            <NavLink
              className="workspace-nav__link"
              to={`/w/${workspace.id}/archive`}
              title={t('workspace.nav.archive')}
            >
              <MenuIcon name="archive" />
              <span className="menu-text">{t('workspace.nav.archive')}</span>
            </NavLink>
          </li>
          {workspace.kind === 'organization' ? (
            <>
              {value.can('members.view') ? (
                <li>
                  <NavLink
                    className="workspace-nav__link"
                    to={`/w/${workspace.id}/members`}
                    title={t('workspace.nav.members')}
                  >
                    <MenuIcon name="members" />
                    <span className="menu-text">{t('workspace.nav.members')}</span>
                  </NavLink>
                </li>
              ) : null}
              <li>
                <NavLink
                  className="workspace-nav__link"
                  to={`/w/${workspace.id}/settings`}
                  title={t('workspace.nav.settings')}
                >
                  <MenuIcon name="settings" />
                  <span className="menu-text">{t('workspace.nav.settings')}</span>
                </NavLink>
              </li>
            </>
          ) : null}
        </ul>
        {slot && wide ? <MenuShortcuts /> : null}
      </nav>
    );
    // Wide: in the side menu, which the header is then.
    const menu = slot && wide ? createPortal(nav, slot) : nav;
    body = (
      <WorkspaceContext value={value}>
        <WorkspaceAccessContext value={access}>
          {bare ? null : (
            <>
              <p className="workspace-name text-wrap-anywhere">{labelOf(workspace)}</p>
              {menu}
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
