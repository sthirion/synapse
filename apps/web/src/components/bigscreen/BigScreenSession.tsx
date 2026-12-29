import {
  createSlideRegistry,
  slideTypeDefinitions,
  type DisplayStateView,
  type HostStateView,
  type SlideRegistry,
} from '@synapse/shared';
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useFit } from '../../hooks/useFit';
import { useLiveSession } from '../../hooks/useLiveSession';
import type { SlideLiveViews } from '../../slides/defineSlideLiveViews';
import { slideLiveViews, type SlideLiveViewRegistry } from '../../slides/liveRegistry';
import { Countdown } from '../live/Countdown';
import { HeadingScreen } from '../live/HeadingScreen';
import { JoinArea } from './JoinArea';
import { Lobby } from './Lobby';
import { Standings } from './Standings';

const slideDefinitions = createSlideRegistry(slideTypeDefinitions);

export interface BigScreenViews {
  readonly views?: SlideLiveViewRegistry;
  /** Where the host page finds what of a config the big screen may see. */
  readonly definitions?: SlideRegistry;
}

interface BigScreenSessionProps extends BigScreenViews {
  readonly role: 'host' | 'display';
  readonly sessionId: string;
  /** What shows when the server refuses this browser. */
  readonly refused: ReactNode;
}

export function SessionEnded() {
  const { t } = useTranslation();
  return <HeadingScreen heading={t('live.ended')} focus />;
}

function OutOfDate() {
  const { t } = useTranslation();
  return (
    <HeadingScreen heading={t('live.outOfDate')} alert>
      <button type="button" className="button button--primary" onClick={() => location.reload()}>
        {t('live.reload')}
      </button>
    </HeadingScreen>
  );
}

/** Grows each time the connection returns, so that a failed image is asked for again. */
function useReconnections(reconnecting: boolean): number {
  const [seen, setSeen] = useState({ reconnecting, count: 0 });
  if (seen.reconnecting !== reconnecting) {
    setSeen({ reconnecting, count: seen.count + (reconnecting ? 0 : 1) });
  }
  return seen.count;
}

type Live = ReturnType<typeof useLiveSession<'host' | 'display'>>;

interface LoadedProps {
  readonly role: 'host' | 'display';
  readonly live: Live;
  readonly state: HostStateView | DisplayStateView;
  /** The views of the current slide's type; `null` in the lobby. */
  readonly module: SlideLiveViews | null;
  readonly definitions: SlideRegistry;
}

/** The current slide beside the time and the join area, with its text as large as fits. */
function SlideFrame({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useFit(ref);
  return (
    <div className="bigscreen__slide" ref={ref}>
      {children}
    </div>
  );
}

function Loaded({ role, live, state, module, definitions }: LoadedProps) {
  const { t } = useTranslation();
  const reconnections = useReconnections(live.reconnecting);
  useDocumentTitle(t('bigScreen.documentTitle', { title: state.title }));

  if (state.blank) {
    return (
      <div className="bigscreen__blank">
        <h1 className="visually-hidden">{t('bigScreen.blanked')}</h1>
      </div>
    );
  }
  const code = state.bannerVisible ? state.joinCode : null;
  if (state.status === 'lobby' || !module) {
    return (
      <Lobby
        title={state.title}
        code={code}
        locked={state.joinLocked}
        participants={live.participants}
      />
    );
  }

  const { slide, phase } = state;
  // A display already receives the reduced config; a host receives all of it.
  const config =
    role === 'host'
      ? (definitions.live(slide.type).displayConfig(slide.config, phase) as typeof slide.config)
      : slide.config;
  const counting = phase === 'open' && state.deadline !== null;

  return (
    <SlideFrame>
      <h1 className="visually-hidden">
        <bdi>{state.title}</bdi>
      </h1>
      <div className="bigscreen__view" data-fit>
        {state.standings === 'hidden' ? (
          <module.BigScreen
            key={slide.id}
            config={config}
            image={slide.image}
            imageRetry={reconnections}
            phase={phase}
            results={live.results[slide.id] ?? null}
          />
        ) : (
          <Standings view={state.standings} entries={live.standings?.entries ?? null} />
        )}
      </div>
      {code !== null || counting ? (
        <div className="bigscreen__aside">
          <Countdown
            phase={phase}
            deadline={state.deadline}
            serverNow={state.serverNow}
            receivedAt={live.receivedAt}
            announce={false}
          />
          {code === null ? null : <JoinArea code={code} locked={state.joinLocked} />}
        </div>
      ) : null}
    </SlideFrame>
  );
}

/** The read-only screen the room looks at. It announces nothing but a lost connection. */
export function BigScreenSession({
  role,
  sessionId,
  refused,
  views = slideLiveViews,
  definitions = slideDefinitions,
}: BigScreenSessionProps) {
  const { t } = useTranslation();
  const live = useLiveSession<'host' | 'display'>(role, sessionId);
  const { state } = live;

  if (live.ending === 'ended') return <SessionEnded />;
  if (live.ending) return refused;

  const slide = state?.status === 'live' ? state.slide : null;
  const module = slide ? views.get(slide.type) : undefined;
  const unknown = slide !== null && (!module || !definitions.get(slide.type));
  if (live.outOfDate || unknown) return <OutOfDate />;

  return (
    <>
      {/* Always mounted, so that the text is announced when it appears. */}
      <p role="status" className="live-banner bigscreen__reconnecting">
        {live.reconnecting && !state?.blank ? t('live.reconnecting') : ''}
      </p>
      {state ? (
        <Loaded
          role={role}
          live={live}
          state={state}
          module={module ?? null}
          definitions={definitions}
        />
      ) : (
        <HeadingScreen heading={t('live.connecting')} />
      )}
    </>
  );
}
