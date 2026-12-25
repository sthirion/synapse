import type { EndedReason } from '@synapse/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { QUERY_KEYS } from '../../constants/queryKeys';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useLiveSession } from '../../hooks/useLiveSession';
import { useSessionAnnouncement } from '../../hooks/useSessionAnnouncement';
import { useWorkspace, useWorkspaceAccess } from '../../hooks/useWorkspace';
import { ApiRequestError } from '../../services/api';
import { endSessionWhenUnauthenticated, isUnauthenticated } from '../../services/session';
import { fetchSession, type HostSessionSummary } from '../../services/sessions';
import { isWorkspaceNotFound } from '../../services/workspaces';
import { slideLiveViews } from '../../slides/liveRegistry';
import { ConnectionBanners } from '../live/ConnectionBanners';
import { HeadingScreen } from '../live/HeadingScreen';

export type HostLive = ReturnType<typeof useLiveSession<'host'>>;

export interface HostPageProps {
  readonly sessionId: string;
  readonly session: HostSessionSummary;
  readonly live: HostLive;
  /** The session is over: shows the ended screen and closes the connection. */
  readonly onEnded: () => void;
  /** Handles the failures of a session request that change what may be shown; `false` otherwise. */
  readonly onAccessFailure: (error: unknown) => boolean;
}

type Over =
  | { readonly kind: 'notHost' | 'notFound' }
  | { readonly kind: 'ended'; readonly reason: EndedReason | null };

/** What a failed session request says about this page; `null` for a failure that may pass. */
function overBy(error: unknown): Over | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.status === 403 && error.code === 'forbidden') return { kind: 'notHost' };
  if (error.code === 'session_not_found') return { kind: 'notFound' };
  if (error.code === 'session_ended') return { kind: 'ended', reason: null };
  return null;
}

function Connecting({ heading }: { readonly heading: string }) {
  const { t } = useTranslation();
  return (
    <>
      <h1>
        <bdi>{heading}</bdi>
      </h1>
      <p>{t('live.connecting')}</p>
    </>
  );
}

export function BackLink() {
  const { t } = useTranslation();
  const { workspace } = useWorkspace();
  return (
    <p>
      <Link className="host-back" to={`/w/${workspace.id}`}>
        {t('editor.back')}
      </Link>
    </p>
  );
}

interface LiveProps extends Omit<HostPageProps, 'live'> {
  readonly title: (title: string) => string;
  readonly onOver: (over: Over) => void;
  readonly onRefused: () => void;
  readonly children: (props: HostPageProps) => ReactNode;
}

/** Holds the connection; unmounting it closes the socket. */
function LiveHost({ title, onOver, onRefused, children, ...props }: LiveProps) {
  const live = useLiveSession('host', props.sessionId);
  const announcement = useSessionAnnouncement(live.state, live.reconnecting, slideLiveViews);
  const { ending, endedReason, state } = live;
  useDocumentTitle(title(state?.title ?? props.session.title));

  useEffect(() => {
    if (ending === 'ended') onOver({ kind: 'ended', reason: endedReason });
    else if (ending === 'unauthorized') onRefused();
  }, [ending, endedReason, onOver, onRefused]);

  const slide = state?.status === 'live' ? state.slide : null;
  const outOfDate = live.outOfDate || (slide !== null && !slideLiveViews.get(slide.type));

  return (
    <>
      <p role="status" className="visually-hidden" data-testid="announcer">
        {ending ? '' : announcement}
      </p>
      <ConnectionBanners reconnecting={live.reconnecting} outOfDate={outOfDate} />
      {state ? (
        children({ ...props, live })
      ) : (
        <>
          <BackLink />
          <Connecting heading={props.session.title} />
        </>
      )}
    </>
  );
}

interface HostSessionProps {
  /** The document title of the page, from the presentation title. */
  readonly title: (title: string) => string;
  /** Holds the connection back, and shows this instead, after the session read succeeded. */
  readonly hold?: ((session: HostSessionSummary) => ReactNode) | null;
  readonly children: (props: HostPageProps) => ReactNode;
}

interface VisitProps extends HostSessionProps {
  readonly sessionId: string;
}

/** Reads the session, then connects as its host; every other outcome is a screen of its own. */
function Visit({ sessionId, title, hold, children }: VisitProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const { report } = useWorkspaceAccess();
  const [over, setOver] = useState<Over | null>(null);
  const [refused, setRefused] = useState(false);
  const [read, setRead] = useState(0);

  const query = useQuery({
    queryKey: QUERY_KEYS.hostSession(workspace.id, sessionId, read),
    queryFn: ({ signal }) => fetchSession(workspace.id, sessionId, signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { error, data } = query;

  useEffect(() => {
    if (!(error instanceof ApiRequestError)) return;
    endSessionWhenUnauthenticated(queryClient, error);
    if (isWorkspaceNotFound(error)) report(error);
  }, [error, queryClient, report]);

  const final = over ?? overBy(error);
  const notHost = final?.kind === 'notHost';
  // Read again without the access notice: the role that allowed "Present" may be gone.
  useEffect(() => {
    if (!notHost) return;
    void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
    void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspace(workspace.id) });
  }, [notHost, queryClient, workspace.id]);

  const onEnded = useCallback(() => setOver({ kind: 'ended', reason: null }), []);
  const onRefused = useCallback(() => {
    setRefused(true);
    setRead((value) => value + 1);
  }, []);
  const onAccessFailure = useCallback(
    (failure: unknown) => {
      const next = overBy(failure);
      if (next) {
        setOver(next);
        return true;
      }
      if (!(failure instanceof ApiRequestError)) return false;
      if (isUnauthenticated(failure)) endSessionWhenUnauthenticated(queryClient, failure);
      else if (isWorkspaceNotFound(failure)) report(failure);
      else return false;
      return true;
    },
    [queryClient, report],
  );

  const back = { to: `/w/${workspace.id}`, label: t('editor.back') };
  const screen = (heading: string, body?: ReactNode) => (
    <HeadingScreen key={heading} heading={heading} link={back} focus>
      {body}
    </HeadingScreen>
  );

  if (final?.kind === 'notFound') return screen(t('sessions.host.notFound'));
  if (final?.kind === 'notHost') {
    return screen(t('sessions.host.notHost'), <p>{t('sessions.host.notHostText')}</p>);
  }
  const ended = final?.kind === 'ended' ? final : null;
  if (ended || data?.status === 'ended') {
    const reason = ended?.reason;
    return screen(
      t('live.ended'),
      reason === 'host_absent' || reason === 'max_duration' ? (
        <p>{t(`sessions.host.reason.${reason}`)}</p>
      ) : null,
    );
  }
  // A `401` redirects and a lost workspace is replaced by the layout: nothing to say here.
  const leaving =
    error instanceof ApiRequestError && (isUnauthenticated(error) || isWorkspaceNotFound(error));
  if (error && !leaving) {
    return screen(
      t('sessions.host.loadError'),
      <p>
        <button
          type="button"
          className="button button--primary"
          onClick={() => void query.refetch()}
        >
          {t('sessions.host.retry')}
        </button>
      </p>,
    );
  }
  if (!data) {
    return (
      <>
        <BackLink />
        <Connecting heading={t('live.heading')} />
      </>
    );
  }
  if (refused) {
    return screen(
      t('sessions.host.connectError'),
      <p>
        <button type="button" className="button button--primary" onClick={() => setRefused(false)}>
          {t('sessions.host.retry')}
        </button>
      </p>,
    );
  }
  const held = hold?.(data);
  if (held) return held;
  return (
    <LiveHost
      sessionId={sessionId}
      session={data}
      title={title}
      onOver={setOver}
      onRefused={onRefused}
      onEnded={onEnded}
      onAccessFailure={onAccessFailure}
    >
      {children}
    </LiveHost>
  );
}

/** The session of `/w/:workspaceId/s/:sessionId/...`; another session starts clean. */
export function HostSession(props: HostSessionProps) {
  const { sessionId = '' } = useParams();
  return <Visit key={sessionId} sessionId={sessionId} {...props} />;
}
