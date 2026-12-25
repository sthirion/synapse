import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useParams } from 'react-router';
import { z } from 'zod';
import { BigScreenSession, type BigScreenViews } from '../components/bigscreen/BigScreenSession';
import { HeadingScreen } from '../components/live/HeadingScreen';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { DEFAULT_DESTINATION, signInPathFor } from '../services/navigation';

function CannotOpen() {
  const { t } = useTranslation();
  return (
    <HeadingScreen
      heading={t('bigScreen.refused.heading')}
      link={{ to: DEFAULT_DESTINATION, label: t('bigScreen.refused.link') }}
      focus
    >
      <p>{t('bigScreen.refused.text')}</p>
    </HeadingScreen>
  );
}

/**
 * `/w/:workspaceId/s/:sessionId/screen`. The workspace id is not read: the handshake decides by the
 * session id alone, so no workspace request is sent.
 */
export function ScreenPage(props: BigScreenViews) {
  const { t } = useTranslation();
  const { sessionId } = useParams();
  const user = useCurrentUser();
  const { pathname, search, hash } = useLocation();

  if (user.status === 'loading') return <HeadingScreen heading={t('session.loading')} />;
  if (user.status === 'error') {
    return (
      <HeadingScreen heading={t('session.error')} alert>
        <button type="button" className="button button--secondary" onClick={user.refetch}>
          {t('session.retry')}
        </button>
      </HeadingScreen>
    );
  }
  if (user.status === 'signedOut') {
    return <Navigate replace to={signInPathFor(`${pathname}${search}${hash}`)} />;
  }

  const parsed = z.uuid().safeParse(sessionId);
  if (!parsed.success) return <CannotOpen />;
  return (
    <BigScreenSession
      {...props}
      key={parsed.data}
      role="host"
      sessionId={parsed.data}
      refused={<CannotOpen />}
    />
  );
}
