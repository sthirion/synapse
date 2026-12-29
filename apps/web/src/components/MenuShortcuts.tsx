import { skipToken, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { presenterPath } from '../hooks/usePresent';
import { presentationsOf, type PresentationPages } from '../hooks/usePresentationList';
import { useWorkspace } from '../hooks/useWorkspace';
import type { ActiveSession } from '../services/sessions';
import { MenuIcon } from './MenuIcon';

const RECENT_COUNT = 3;
const RECENT_LIST = { archived: false, q: '', sort: 'updated' } as const;

/**
 * The host's running sessions and the latest presentations, in the side menu. Both are what the
 * library has already read: the menu itself asks the server for nothing.
 */
export function MenuShortcuts() {
  const { t } = useTranslation();
  const { workspace, can } = useWorkspace();
  const user = useCurrentUser();
  const sessions = useQuery<readonly ActiveSession[]>({
    queryKey: QUERY_KEYS.activeSessions(workspace.id),
    queryFn: skipToken,
  });
  const recent = useInfiniteQuery({
    queryKey: QUERY_KEYS.presentationList(workspace.id, RECENT_LIST),
    queryFn: skipToken,
    initialPageParam: null as string | null,
    getNextPageParam: () => null,
  });
  const userId = user.status === 'signedIn' ? user.user.id : null;
  const mine = can('session.run')
    ? (sessions.data ?? []).filter((session) => session.hostUserId === userId)
    : [];
  const latest = presentationsOf(recent.data as PresentationPages | undefined).slice(
    0,
    RECENT_COUNT,
  );

  return (
    <>
      {mine.length > 0 ? (
        <>
          <p className="workspace-nav__heading">{t('workspace.nav.live')}</p>
          <ul className="workspace-nav__list">
            {mine.map((session) => (
              <li key={session.id}>
                <NavLink
                  className="workspace-nav__link workspace-nav__link--live"
                  to={presenterPath(workspace.id, session.id)}
                  title={session.title}
                >
                  <MenuIcon name="presentation" />
                  <bdi className="menu-text">{session.title}</bdi>
                </NavLink>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {latest.length > 0 ? (
        <div className="workspace-nav__recent">
          <p className="workspace-nav__heading">{t('workspace.nav.recent')}</p>
          <ul className="workspace-nav__list">
            {latest.map(({ id, title }) => (
              <li key={id}>
                <NavLink
                  className="workspace-nav__link"
                  to={`/w/${workspace.id}/p/${encodeURIComponent(id)}`}
                  title={title}
                >
                  <MenuIcon name="presentation" />
                  <bdi className="menu-text">{title}</bdi>
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}
