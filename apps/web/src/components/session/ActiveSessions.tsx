import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { QUERY_KEYS } from '../../constants/queryKeys';
import { useCurrentUser } from '../../hooks/useCurrentUser';
import { presenterPath } from '../../hooks/usePresent';
import { useWorkspace, useWorkspaceAccess } from '../../hooks/useWorkspace';
import { ApiRequestError } from '../../services/api';
import { endSessionWhenUnauthenticated, isUnauthenticated } from '../../services/session';
import { fetchActiveSessions } from '../../services/sessions';
import { isAccessChange, reportAccessChangeOnce } from '../../services/workspaces';
import { SessionError } from '../SessionStatus';

export const STRIP_REFRESH_MS = 30_000;

/** The running sessions of the workspace, above the library. */
export function ActiveSessions() {
  const { t } = useTranslation();
  const headingId = useId();
  const queryClient = useQueryClient();
  const { workspace, can } = useWorkspace();
  const { report } = useWorkspaceAccess();
  const user = useCurrentUser();
  const query = useQuery({
    queryKey: QUERY_KEYS.activeSessions(workspace.id),
    queryFn: ({ signal }) => fetchActiveSessions(workspace.id, signal),
    retry: false,
    refetchInterval: (current) => (isAccessChange(current.state.error) ? false : STRIP_REFRESH_MS),
    refetchOnWindowFocus: false,
    // An access change remounts the content: a refused list must not be asked again by that.
    refetchOnMount: (current) => !isAccessChange(current.state.error),
    retryOnMount: (current) => !isAccessChange(current.state.error),
  });
  const { error, data, refetch } = query;

  useEffect(() => {
    if (error instanceof ApiRequestError) endSessionWhenUnauthenticated(queryClient, error);
    reportAccessChangeOnce(report, error);
  }, [error, queryClient, report]);

  // The query library only watches the visibility; a window can get the focus while visible.
  useEffect(() => {
    const onFocus = () => void refetch({ cancelRefetch: false });
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refetch]);

  // Not `isError`: a new attempt clears it, and the message and its button would blink.
  const failed = data === undefined && query.errorUpdateCount > 0;
  const refused =
    error instanceof ApiRequestError &&
    (isUnauthenticated(error) || isAccessChange(error as unknown));
  if (refused || (!failed && !data?.length)) return null;

  return (
    <section className="active-sessions" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('sessions.strip.heading')}</h2>
      {failed ? (
        <SessionError
          message={t('sessions.strip.loadError')}
          retryLabel={t('sessions.strip.retry')}
          onRetry={() => void refetch()}
        />
      ) : (
        <ul className="active-sessions__list">
          {data?.map((session) => (
            <li key={session.id} className="active-sessions__item">
              <p className="active-sessions__title">
                <bdi>{session.title}</bdi>
              </p>
              <p>
                {session.hostName === null
                  ? t('sessions.strip.hostedByFormer')
                  : t('sessions.strip.hostedBy', { name: session.hostName })}
              </p>
              <p>{t('sessions.strip.participants', { count: session.participantCount })}</p>
              {user.status === 'signedIn' &&
              session.hostUserId === user.user.id &&
              can('session.run') ? (
                <Link
                  className="button button--secondary"
                  to={presenterPath(workspace.id, session.id)}
                  aria-label={t('sessions.strip.returnLabel', { title: session.title })}
                >
                  {t('sessions.present.returnToSession')}
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
