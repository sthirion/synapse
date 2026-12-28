import type { HostStateView } from '@synapse/shared';
import { useTranslation } from 'react-i18next';
import { Countdown } from '../components/live/Countdown';
import { BackLink, HostSession, type HostPageProps } from '../components/session/HostSession';
import {
  AnswerControls,
  CommandAlert,
  MoveControls,
  StandingsControls,
  type Send,
} from '../components/session/SlideControls';
import { useFocusAfterStart } from '../hooks/useFocusAfterStart';
import { useHostCommands } from '../hooks/useHostCommands';
import { liveTexts } from '../slides/defineSlideLiveViews';
import { slideLiveViews } from '../slides/liveRegistry';

function Remote({ live, onEnded }: HostPageProps) {
  const { t } = useTranslation();
  const { send, error } = useHostCommands(live.emitControl, onEnded);
  // Only mounted once the first `state` has arrived.
  const state = live.state as HostStateView;
  const slide = state.status === 'live' ? state.slide : null;
  const { nextRef, noteCommand } = useFocusAfterStart(state.status);
  const move: Send = (command) => {
    noteCommand(command);
    void send(command);
  };
  const module = slide ? slideLiveViews.get(slide.type) : undefined;
  const participants = (
    <p>{t('sessions.host.participants', { n: live.participants?.count ?? '-' })}</p>
  );

  return (
    <div className="remote">
      <BackLink />
      <h1 className={slide ? 'visually-hidden' : undefined}>
        <bdi>{state.title}</bdi>
      </h1>
      {slide ? (
        <>
          <p>{t('live.slide', { n: state.slideIndex + 1, total: state.slideCount })}</p>
          {/* Above the title, so a long one never pushes them off a small screen. */}
          <MoveControls state={state} send={move} nextFirst nextRef={nextRef} />
          <StandingsControls state={state} send={move} nextRef={nextRef} />
          <CommandAlert error={error} />
          {/* A title is cut after three lines, unless the slide's options follow it. */}
          <h2 className={module?.Remote ? 'remote__question' : 'remote__title'}>
            <bdi>{module?.title?.(slide.config) || t('editor.list.untitled')}</bdi>
          </h2>
          {module?.Remote ? (
            <module.Remote
              key={slide.id}
              config={slide.config}
              phase={state.phase}
              results={live.results[slide.id] ?? null}
            />
          ) : null}
          {participants}
          {state.phase === 'idle' ? null : (
            <p>{t('sessions.host.answers', { n: live.counts?.responses ?? '-' })}</p>
          )}
          <AnswerControls state={state} send={move} />
          {state.phase === 'idle' ? null : (
            <p>
              {t(state.phase === 'results' ? 'live.phase.results' : liveTexts(module)[state.phase])}
            </p>
          )}
        </>
      ) : (
        <>
          <p>{t('sessions.host.waiting')}</p>
          {participants}
          <MoveControls state={state} send={move} />
          <CommandAlert error={error} />
        </>
      )}
      <Countdown
        phase={state.phase}
        deadline={state.deadline}
        serverNow={state.serverNow}
        receivedAt={live.receivedAt}
      />
    </div>
  );
}

/** `/w/:workspaceId/s/:sessionId/remote`. */
export function RemotePage() {
  const { t } = useTranslation();
  return (
    <HostSession title={(title) => t('sessions.host.remoteTitle', { title })}>
      {(props) => <Remote {...props} />}
    </HostSession>
  );
}
