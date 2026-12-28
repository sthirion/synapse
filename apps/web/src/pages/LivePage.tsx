import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { ConnectionBanners } from '../components/live/ConnectionBanners';
import { Countdown } from '../components/live/Countdown';
import { HeadingScreen } from '../components/live/HeadingScreen';
import { StandingAnnouncer } from '../components/live/OwnStanding';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useLiveSession, type LiveFailure } from '../hooks/useLiveSession';
import { useSessionAnnouncement } from '../hooks/useSessionAnnouncement';
import { clearJoinMarker, readJoinMarker } from '../services/joinMarker';
import type { MessageKey } from '../services/validation';
import { liveTexts } from '../slides/defineSlideLiveViews';
import { slideLiveViews, type SlideLiveViewRegistry } from '../slides/liveRegistry';

const ANSWER_MESSAGES: Partial<Record<LiveFailure, MessageKey>> = {
  answers_closed: 'live.answer.closed',
  not_current_slide: 'live.answer.moved',
  already_answered: 'live.answer.already',
  invalid_response: 'live.answer.invalid',
  rate_limited: 'live.answer.rateLimited',
};

type Participation = ReturnType<typeof useLiveSession<'participant'>>;

function NotJoined() {
  const { t } = useTranslation();
  return (
    <HeadingScreen
      heading={t('live.notJoined')}
      link={{ to: '/join', label: t('live.enterCode') }}
    />
  );
}

/** A browser that had joined lost its seat and joins again; any other never had one. */
function Unauthorized({ sessionId }: { readonly sessionId: string }) {
  const navigate = useNavigate();
  const [code] = useState(() => readJoinMarker(sessionId));

  useEffect(() => {
    if (code === null) return;
    // Without the marker the join page shows its form, so this cannot loop.
    clearJoinMarker(sessionId);
    void navigate(`/j/${code}`, { replace: true, state: { rejoin: true } });
  }, [code, sessionId, navigate]);

  return code === null ? <NotJoined /> : null;
}

function Ended({ sessionId }: { readonly sessionId: string }) {
  const { t } = useTranslation();
  useEffect(() => clearJoinMarker(sessionId), [sessionId]);
  return (
    <HeadingScreen
      heading={t('live.ended')}
      link={{ to: '/join', label: t('live.joinAnother') }}
      focus
    />
  );
}

interface SessionViewProps {
  readonly live: Participation;
  readonly views: SlideLiveViewRegistry;
}

function SessionView({ live, views }: SessionViewProps) {
  const { t } = useTranslation();
  const { state, answerError } = live;
  useDocumentTitle(t('live.documentTitle', { title: state?.title ?? t('live.heading') }));
  const slide = state?.status === 'live' ? state.slide : null;
  const module = slide ? views.get(slide.type) : undefined;
  const outOfDate = live.outOfDate || (slide !== null && !module);
  const inResults = state?.phase === 'results';
  const answered = state ? state.me.response !== null : false;
  const answerable = module?.answerable === true;
  // Not while an answer that may replace the stored one is on its way, or has just failed.
  const received =
    answered &&
    !live.sending &&
    !answerError &&
    (state?.phase === 'open' || state?.phase === 'closed');
  const texts = liveTexts(module);
  const alertKey = answerError?.key;

  // The status area covers the bottom of the screen; the control in use moves out from under it.
  useEffect(() => {
    if (!answerable || (alertKey === undefined && !received)) return;
    const used = document.activeElement?.closest('[data-answer-control]');
    used?.scrollIntoView?.({ block: 'nearest' });
  }, [answerable, alertKey, received]);

  return (
    <>
      <ConnectionBanners reconnecting={live.reconnecting} outOfDate={outOfDate} />
      {!state ? (
        <>
          <h1>{t('live.heading')}</h1>
          <p>{t('live.connecting')}</p>
        </>
      ) : !slide ? (
        <>
          <h1>
            <bdi>{state.title}</bdi>
          </h1>
          <p>{t('live.lobby.joined')}</p>
          <p>
            <span>{t('live.lobby.nickname')}</span> <bdi>{state.me.nickname}</bdi>
          </p>
          <p>{t('live.lobby.waiting')}</p>
        </>
      ) : (
        <>
          <h1 className="visually-hidden">
            <bdi>{state.title}</bdi>
          </h1>
          {module ? (
            <module.Audience
              key={slide.id}
              config={slide.config}
              image={slide.image}
              phase={state.phase}
              answer={state.me.response}
              respond={live.respond}
              sending={live.sending}
              sentAnswer={live.sentAnswer}
              answerRefused={live.answerRefused}
              answerFailed={answerError !== null}
              results={inResults ? (live.results[slide.id] ?? null) : null}
              feedback={inResults ? (live.feedback[slide.id] ?? null) : null}
              standing={live.standings}
            />
          ) : null}
        </>
      )}
      <StandingAnnouncer slideId={slide?.id ?? null} standing={live.standings} />
      <div className={answerable ? 'live-dock' : undefined}>
        {state?.phase === 'closed' && slide ? <p>{t(texts.closed)}</p> : null}
        {/* Always mounted, so that the confirmation is announced when it appears. */}
        <div role="status">{slide && received ? <p>{t(texts.received)}</p> : null}</div>
        {inResults && slide ? <p>{t('live.phase.results')}</p> : null}
        {answerError && slide ? (
          <p key={answerError.key} role="alert" className="form__error">
            {t(ANSWER_MESSAGES[answerError.error] ?? 'live.answer.failed')}
          </p>
        ) : null}
        <Countdown
          phase={state?.phase ?? 'idle'}
          deadline={state?.deadline ?? null}
          serverNow={state?.serverNow ?? 0}
          receivedAt={live.receivedAt}
        />
      </div>
    </>
  );
}

interface LiveSessionProps {
  readonly sessionId: string;
  readonly views: SlideLiveViewRegistry;
}

function LiveSession({ sessionId, views }: LiveSessionProps) {
  const live = useLiveSession('participant', sessionId);
  const announcement = useSessionAnnouncement(live.state, live.reconnecting, views);
  const { t } = useTranslation();

  let screen;
  if (live.ending === 'removed') screen = <HeadingScreen heading={t('live.removed')} focus />;
  else if (live.ending === 'ended') screen = <Ended sessionId={sessionId} />;
  else if (live.ending === 'unauthorized') screen = <Unauthorized sessionId={sessionId} />;
  else screen = <SessionView live={live} views={views} />;

  return (
    <>
      <p role="status" className="visually-hidden" data-testid="announcer">
        {live.ending ? '' : announcement}
      </p>
      {screen}
    </>
  );
}

interface LivePageProps {
  readonly views?: SlideLiveViewRegistry;
}

export function LivePage({ views = slideLiveViews }: LivePageProps) {
  const { sessionId } = useParams();
  const parsed = z.uuid().safeParse(sessionId);
  if (!parsed.success) return <NotJoined />;
  return <LiveSession key={parsed.data} sessionId={parsed.data} views={views} />;
}
