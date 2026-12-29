import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { ConnectionBanners } from '../components/live/ConnectionBanners';
import { Countdown } from '../components/live/Countdown';
import { HeadingScreen } from '../components/live/HeadingScreen';
import { StandingAnnouncer } from '../components/live/OwnStanding';
import { Stage } from '../components/live/Stage';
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
      <div className="stage__slide">
        <div className="stage__banners">
          <ConnectionBanners reconnecting={live.reconnecting} outOfDate={outOfDate} />
        </div>
        {!state ? (
          <>
            <h1 className="stage__title">{t('live.heading')}</h1>
            <div className="stage__card">
              <p>{t('live.connecting')}</p>
            </div>
          </>
        ) : !slide ? (
          <>
            <h1 className="stage__title">
              <bdi>{state.title}</bdi>
            </h1>
            <div className="stage__lobby">
              <p className="stage__big">{t('live.lobby.joined')}</p>
              <div className="stage__card">
                <span
                  className="stage__avatar"
                  aria-hidden="true"
                  data-initial={[...state.me.nickname][0]?.toUpperCase()}
                />
                <p className="stage__nickname">
                  <span>{t('live.lobby.nickname')}</span> <bdi>{state.me.nickname}</bdi>
                </p>
                <p className="stage__waiting">{t('live.lobby.waiting')}</p>
              </div>
            </div>
          </>
        ) : (
          <>
            <h1 className="stage__title">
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
        {/* Beside the question, and in view while the page scrolls. */}
        <div className="stage__time">
          <Countdown
            phase={state?.phase ?? 'idle'}
            deadline={state?.deadline ?? null}
            serverNow={state?.serverNow ?? 0}
            receivedAt={live.receivedAt}
          />
        </div>
      </div>
      <StandingAnnouncer slideId={slide?.id ?? null} standing={live.standings} />
      <div className={answerable ? 'live-dock stage__dock' : 'stage__note'}>
        {state?.phase === 'closed' && slide ? <p>{t(texts.closed)}</p> : null}
        {/* Always mounted, so that the confirmation is announced when it appears. */}
        <div role="status">{slide && received ? <p>{t(texts.received)}</p> : null}</div>
        {inResults && slide ? <p>{t('live.phase.results')}</p> : null}
        {answerError && slide ? (
          <p key={answerError.key} role="alert" className="form__error">
            {t(ANSWER_MESSAGES[answerError.error] ?? 'live.answer.failed')}
          </p>
        ) : null}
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
    <Stage art={live.ending !== null}>
      <p role="status" className="visually-hidden" data-testid="announcer">
        {live.ending ? '' : announcement}
      </p>
      {screen}
    </Stage>
  );
}

interface LivePageProps {
  readonly views?: SlideLiveViewRegistry;
}

export function LivePage({ views = slideLiveViews }: LivePageProps) {
  const { sessionId } = useParams();
  const parsed = z.uuid().safeParse(sessionId);
  if (!parsed.success) {
    return (
      <Stage art>
        <NotJoined />
      </Stage>
    );
  }
  return <LiveSession key={parsed.data} sessionId={parsed.data} views={views} />;
}
