import { useRef, useState } from 'react';
import { joinCodeSchema } from '@synapse/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useParams } from 'react-router';
import { HeadingScreen } from '../components/live/HeadingScreen';
import { NicknameForm, type JoinRefusal } from '../components/live/NicknameForm';
import { Stage } from '../components/live/Stage';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiRequestError } from '../services/api';
import { readJoinMarker } from '../services/joinMarker';
import { lookupCode } from '../services/live';

const TOO_MANY_REQUESTS = 429;

function SessionNotFound({ focus = false }: { readonly focus?: boolean }) {
  const { t } = useTranslation();
  return (
    <HeadingScreen
      heading={t('live.lookup.notFound')}
      link={{ to: '/join', label: t('live.lookup.enterAnother') }}
      focus={focus}
    />
  );
}

interface CodeLookupProps {
  readonly code: string;
  /** The seat of this browser was lost, so it joins again. */
  readonly rejoin: boolean;
}

function CodeLookup({ code, rejoin }: CodeLookupProps) {
  const { t } = useTranslation();
  const [refusal, setRefusal] = useState<JoinRefusal | null>(null);
  const [retried, setRetried] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Failed lookups count towards a limit per address: one request per visit or "Try again".
  const lookup = useQuery({
    queryKey: QUERY_KEYS.liveCode(code),
    queryFn: ({ signal }) => lookupCode(code, signal),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: 'always',
  });
  const session = lookup.data;
  const title = session && !lookup.isError ? session.title : undefined;
  useDocumentTitle(title ? t('live.documentTitle', { title }) : t('join.title'));

  if (refusal === 'participant_removed') {
    return <HeadingScreen heading={t('live.removed')} focus />;
  }
  const failure = lookup.error;
  if (
    refusal === 'session_not_found' ||
    (failure instanceof ApiRequestError && failure.code === 'session_not_found')
  ) {
    return <SessionNotFound focus={refusal !== null || retried} />;
  }

  const notice = rejoin ? <p>{t('live.join.rejoin')}</p> : null;
  const retry = (
    <div className="actions">
      <button
        type="button"
        className="button button--primary"
        onClick={() => {
          // The button can leave the page during the lookup; the heading stays.
          headingRef.current?.focus();
          setRetried(true);
          void lookup.refetch({ cancelRefetch: false });
        }}
      >
        {t('live.lookup.retry')}
      </button>
    </div>
  );

  if (lookup.isError) {
    const limited = failure instanceof ApiRequestError && failure.status === TOO_MANY_REQUESTS;
    return (
      <>
        <h1 ref={headingRef} tabIndex={-1}>
          {t('join.heading')}
        </h1>
        <p key="failure" role="alert">
          {limited ? t('authErrors.rateLimited') : t('live.lookup.failed')}
        </p>
        {retry}
      </>
    );
  }
  if (!session) {
    return (
      <>
        <h1 ref={headingRef} tabIndex={-1}>
          {t('join.heading')}
        </h1>
        <p key="loading" role="status">
          {t('live.lookup.loading')}
        </p>
      </>
    );
  }
  if (readJoinMarker(session.sessionId) !== null) {
    return <Navigate to={`/live/${session.sessionId}`} replace />;
  }
  return (
    <>
      <h1 ref={headingRef} tabIndex={-1}>
        <bdi>{session.title}</bdi>
      </h1>
      {notice}
      {session.joinable ? (
        <NicknameForm code={code} onRefused={setRefusal} />
      ) : (
        <>
          <p>{t(session.reason === 'locked' ? 'live.lookup.locked' : 'live.lookup.full')}</p>
          {retry}
        </>
      )}
    </>
  );
}

function isRejoin(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'rejoin' in state && state.rejoin === true;
}

export function JoinCodePage() {
  const { code } = useParams();
  const location = useLocation();
  const parsed = joinCodeSchema.safeParse(code);
  return (
    <Stage art>
      {parsed.success ? (
        <CodeLookup key={parsed.data} code={parsed.data} rejoin={isRejoin(location.state)} />
      ) : (
        <SessionNotFound />
      )}
    </Stage>
  );
}
