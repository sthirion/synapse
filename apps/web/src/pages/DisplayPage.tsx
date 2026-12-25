import { displaySessionRequest, type DisplaySessionRequest } from '@synapse/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { BigScreenSession, type BigScreenViews } from '../components/bigscreen/BigScreenSession';
import { HeadingScreen } from '../components/live/HeadingScreen';
import { QUERY_KEYS } from '../constants/queryKeys';
import { ApiRequestError } from '../services/api';
import { openDisplay } from '../services/live';

function BrokenLink() {
  const { t } = useTranslation();
  return (
    <HeadingScreen heading={t('bigScreen.brokenLink.heading')} focus>
      <p>{t('bigScreen.brokenLink.text')}</p>
    </HeadingScreen>
  );
}

interface ExchangeProps extends BigScreenViews {
  readonly request: DisplaySessionRequest;
}

function Exchange({ request, ...views }: ExchangeProps) {
  const { t } = useTranslation();
  // One request per visit and per "Try again". The signal is not used: aborting on the second mount
  // of development's strict mode would send the exchange twice.
  const exchange = useQuery({
    queryKey: QUERY_KEYS.display(request.token),
    queryFn: () => openDisplay(request),
    retry: false,
    retryOnMount: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  if (exchange.data) {
    return (
      <BigScreenSession
        {...views}
        key={exchange.data.sessionId}
        role="display"
        sessionId={exchange.data.sessionId}
        refused={<BrokenLink />}
      />
    );
  }
  if (!exchange.isError) return <HeadingScreen heading={t('bigScreen.opening')} />;

  const code = exchange.error instanceof ApiRequestError ? exchange.error.code : null;
  if (code === 'session_not_found' || code === 'validation_failed') return <BrokenLink />;
  return (
    <HeadingScreen
      heading={t(code === 'rate_limited' ? 'bigScreen.rateLimited' : 'bigScreen.failed')}
      alert
    >
      <button
        type="button"
        className="button button--primary"
        onClick={() => void exchange.refetch()}
      >
        {t('bigScreen.tryAgain')}
      </button>
    </HeadingScreen>
  );
}

/** `/display/:token`. The token is a secret: it goes into the exchange and nowhere else. */
export function DisplayPage(views: BigScreenViews) {
  const { token } = useParams();
  const request = displaySessionRequest.safeParse({ token });
  if (!request.success) return <BrokenLink />;
  return <Exchange {...views} key={request.data.token} request={request.data} />;
}
