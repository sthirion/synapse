import type { ControlCommand, HostParticipantsEvent, HostStateView } from '@synapse/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { JoinArea } from '../components/bigscreen/JoinArea';
import { Standings } from '../components/bigscreen/Standings';
import { Countdown } from '../components/live/Countdown';
import { DisplayLinkDialog } from '../components/session/DisplayLinkDialog';
import { EndSessionDialog } from '../components/session/EndSessionDialog';
import { BackLink, HostSession, type HostPageProps } from '../components/session/HostSession';
import { ParticipantList } from '../components/session/ParticipantList';
import {
  AnswerControls,
  CommandAlert,
  ControlButton,
  MoveControls,
  StandingsControls,
  nextCommand,
  nextStandings,
  type Send,
} from '../components/session/SlideControls';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFocusAfterStart } from '../hooks/useFocusAfterStart';
import { useHostCommands } from '../hooks/useHostCommands';
import type { LiveOutcome } from '../hooks/useLiveSession';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { usePresenterShortcuts } from '../hooks/usePresenterShortcuts';
import { useWorkspace } from '../hooks/useWorkspace';
import { groupCode } from '../services/joinCode';
import { liveTexts } from '../slides/defineSlideLiveViews';
import { slideLiveViews } from '../slides/liveRegistry';

export const PRESENTER_QUERY = '(min-width: 1024px)';

interface GoToSlideProps {
  readonly state: HostStateView;
  readonly send: (command: ControlCommand) => Promise<LiveOutcome | null>;
}

function GoToSlide({ state, send }: GoToSlideProps) {
  const { t } = useTranslation();
  const id = useId();
  const [choice, setChoice] = useState<number | null>(null);
  const value = choice ?? state.slideIndex;
  return (
    <form
      className="host-goto"
      onSubmit={(event) => {
        event.preventDefault();
        void send({ cmd: 'goTo', index: value }).then((outcome) => {
          // A choice that was not taken stays, to be sent again.
          if (outcome?.ok) setChoice((current) => (current === value ? null : current));
        });
      }}
    >
      <label htmlFor={id}>{t('sessions.host.goTo')}</label>
      <select id={id} value={value} onChange={(event) => setChoice(Number(event.target.value))}>
        {Array.from({ length: state.slideCount }, (_, index) => (
          <option key={index} value={index}>
            {index + 1}
          </option>
        ))}
      </select>
      <button type="submit" className="button button--secondary">
        {t('sessions.host.go')}
      </button>
    </form>
  );
}

interface BigScreenControlsProps {
  readonly state: HostStateView;
  readonly send: Send;
}

function BigScreenControls({ state, send }: BigScreenControlsProps) {
  const { t } = useTranslation();
  return (
    <>
      <div className="host-controls">
        <ControlButton
          label={t(state.joinLocked ? 'sessions.host.unlockJoining' : 'sessions.host.lockJoining')}
          onClick={() => send({ cmd: 'setJoinLocked', locked: !state.joinLocked })}
        />
        <ControlButton
          label={t(state.bannerVisible ? 'sessions.host.hideBanner' : 'sessions.host.showBanner')}
          onClick={() => send({ cmd: 'setBanner', visible: !state.bannerVisible })}
        />
        <ControlButton
          label={t(state.blank ? 'sessions.host.unblank' : 'sessions.host.blank')}
          onClick={() => send({ cmd: 'setBlank', blank: !state.blank })}
        />
      </div>
      {state.joinLocked ? <p>{t('sessions.host.joiningLocked')}</p> : null}
      {state.blank ? <p>{t('sessions.host.blanked')}</p> : null}
    </>
  );
}

/** The current slide as the host sees it. */
function CurrentSlide({
  state,
  results,
}: {
  readonly state: Extract<HostStateView, { status: 'live' }>;
  readonly results: unknown;
}) {
  const { t } = useTranslation();
  const { slide, phase } = state;
  const module = slideLiveViews.get(slide.type);
  return (
    <>
      <p>{t('live.slide', { n: state.slideIndex + 1, total: state.slideCount })}</p>
      {module ? (
        <module.Presenter key={slide.id} config={slide.config} phase={phase} results={results} />
      ) : null}
      {slide.image ? (
        <img
          className="live-image"
          src={slide.image.url}
          width={slide.image.width}
          height={slide.image.height}
          alt={slide.image.decorative ? '' : slide.image.alt}
        />
      ) : null}
      <p>
        {t(
          phase === 'idle'
            ? 'sessions.host.idle'
            : phase === 'results'
              ? 'live.phase.results'
              : liveTexts(module)[phase],
        )}
      </p>
    </>
  );
}

interface PresenterProps extends HostPageProps {
  /** The host asked for this view, and the button that did so is gone. */
  readonly asked: boolean;
}

function Presenter({ sessionId, live, onEnded, onAccessFailure, asked }: PresenterProps) {
  const { t } = useTranslation();
  const { workspace } = useWorkspace();
  const { send, error } = useHostCommands(live.emitControl, onEnded);
  // Kept after closing, so the dialog can return the focus; `opening` starts the next one clean.
  const [dialog, setDialog] = useState<{
    kind: 'link' | 'end';
    open: boolean;
    opening: number;
  } | null>(null);
  const [copied, setCopied] = useState(0);
  const openerRef = useRef<HTMLElement | null>(null);
  // Only mounted once the first `state` has arrived.
  const state = live.state as HostStateView;
  const slide = state.status === 'live' ? state.slide : null;
  const upcoming = nextStandings(state);
  const { nextRef, noteCommand } = useFocusAfterStart(state.status);
  const move: Send = (command) => {
    noteCommand(command);
    void send(command);
  };
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (asked && document.activeElement === document.body) headingRef.current?.focus();
  }, [asked]);

  const shortcuts = usePresenterShortcuts({
    forward: () => {
      const command = nextCommand(state);
      if (command) move(command);
    },
    back: () => {
      if (state.status === 'live' && state.slideIndex > 0) move({ cmd: 'prev' });
    },
    blank: () => move({ cmd: 'setBlank', blank: !state.blank }),
  });

  function openDialog(kind: 'link' | 'end', button: HTMLButtonElement) {
    openerRef.current = button;
    setCopied(0);
    setDialog((current) => ({ kind, open: true, opening: (current?.opening ?? 0) + 1 }));
  }

  const closeDialog = () => setDialog((current) => current && { ...current, open: false });
  // A host connection only ever receives the host's list.
  const participants = live.participants as HostParticipantsEvent | null;

  return (
    <div className="presenter">
      <div className="presenter__bar">
        <BackLink />
        <h1 ref={headingRef} tabIndex={-1}>
          <bdi>{state.title}</bdi>
        </h1>
        <p>
          <span>{t('sessions.host.joinCode')}</span>{' '}
          <strong className="presenter__code">{groupCode(state.joinCode)}</strong>
        </p>
        <div className="host-controls">
          <ControlButton
            label={t('sessions.host.openScreen')}
            // A window name per session, without `noopener`, so the same window is used again.
            onClick={() =>
              window
                .open(
                  `/w/${workspace.id}/s/${encodeURIComponent(sessionId)}/screen`,
                  `synapse-screen-${sessionId}`,
                )
                ?.focus()
            }
          />
          <button
            type="button"
            className="button button--secondary host-control"
            onClick={(event) => openDialog('link', event.currentTarget)}
          >
            {t('sessions.host.copyLink')}
          </button>
          <button
            type="button"
            className="button button--danger host-control"
            onClick={(event) => openDialog('end', event.currentTarget)}
          >
            {t('sessions.end.confirm')}
          </button>
        </div>
        <p role="status" className="form__status">
          {copied ? <span key={copied}>{t('sessions.link.copied')}</span> : null}
        </p>
      </div>
      <div className="presenter__columns">
        <div className="presenter__main">
          <div
            className="presenter__stage"
            role="group"
            aria-label={t('sessions.host.currentSlide')}
            tabIndex={0}
          >
            <div className="presenter__stats">
              <Countdown
                phase={state.phase}
                deadline={state.deadline}
                serverNow={state.serverNow}
                receivedAt={live.receivedAt}
              />
              <p>{t('sessions.host.participants', { n: live.participants?.count ?? '-' })}</p>
              {slide && state.phase !== 'idle' ? (
                <p>{t('sessions.host.answers', { n: live.counts?.responses ?? '-' })}</p>
              ) : null}
            </div>
            {state.status === 'live' && state.standings !== 'hidden' ? (
              <Standings view={state.standings} entries={live.standings?.entries ?? null} />
            ) : state.status === 'live' ? (
              <CurrentSlide state={state} results={live.results[state.slide.id] ?? null} />
            ) : (
              <>
                <p>{t('sessions.host.waiting')}</p>
                <div className="presenter__lobby">
                  <JoinArea code={state.joinCode} locked={false} />
                </div>
              </>
            )}
          </div>
          <section className="presenter__controls" aria-label={t('sessions.host.controls')}>
            <MoveControls state={state} send={move} nextRef={nextRef} />
            <CommandAlert error={error} />
            {slide ? (
              <>
                <GoToSlide state={state} send={send} />
                <AnswerControls state={state} send={move} />
                <StandingsControls state={state} send={move} nextRef={nextRef} />
              </>
            ) : null}
            <BigScreenControls state={state} send={move} />
          </section>
        </div>
        <div className="presenter__side">
          <section>
            <h2>{t('sessions.host.nextHeading')}</h2>
            <p>
              {upcoming ? (
                t(`sessions.host.nextStandings.${upcoming}`)
              ) : state.nextSlide ? (
                <bdi>{state.nextSlide.title?.trim() || t('editor.list.untitled')}</bdi>
              ) : (
                t('sessions.host.lastSlide')
              )}
            </p>
          </section>
          {slide ? (
            <section>
              <h2>{t('sessions.host.notes')}</h2>
              <p className="live-body">{slide.notes || t('sessions.host.noNotes')}</p>
            </section>
          ) : null}
          <ParticipantList participants={participants} send={send} />
          <section>
            <h2>{t('sessions.shortcuts.heading')}</h2>
            <ul>
              <li>{t('sessions.shortcuts.forward')}</li>
              <li>{t('sessions.shortcuts.back')}</li>
              <li>{t('sessions.shortcuts.blank')}</li>
            </ul>
            <p>{t('sessions.shortcuts.hint')}</p>
            <label className="host-check">
              <input
                type="checkbox"
                checked={shortcuts.enabled}
                onChange={(event) => shortcuts.setEnabled(event.target.checked)}
              />
              {t('sessions.shortcuts.use')}
            </label>
          </section>
        </div>
      </div>
      {dialog?.kind === 'link' ? (
        <DisplayLinkDialog
          key={dialog.opening}
          open={dialog.open}
          sessionId={sessionId}
          openerRef={openerRef}
          onClose={closeDialog}
          onCopied={() => setCopied((value) => value + 1)}
          onAccessFailure={onAccessFailure}
        />
      ) : null}
      {dialog?.kind === 'end' ? (
        <EndSessionDialog
          key={dialog.opening}
          open={dialog.open}
          sessionId={sessionId}
          openerRef={openerRef}
          onClose={closeDialog}
          onEnded={onEnded}
          onAccessFailure={onAccessFailure}
        />
      ) : null}
    </div>
  );
}

function NarrowNotice({
  title,
  sessionId,
  onShow,
}: {
  readonly title: string;
  readonly sessionId: string;
  readonly onShow: () => void;
}) {
  const { t } = useTranslation();
  const { workspace } = useWorkspace();
  useDocumentTitle(t('sessions.host.presenterTitle', { title }));
  return (
    <>
      <BackLink />
      <h1>
        <bdi>{title}</bdi>
      </h1>
      <p>{t('sessions.narrow.text')}</p>
      <div className="actions">
        <Link
          className="button button--primary"
          to={`/w/${workspace.id}/s/${encodeURIComponent(sessionId)}/remote`}
        >
          {t('sessions.narrow.openRemote')}
        </Link>
        <button type="button" className="button button--secondary" onClick={onShow}>
          {t('sessions.narrow.showAnyway')}
        </button>
      </div>
    </>
  );
}

/** `/w/:workspaceId/s/:sessionId/present`. */
export function PresenterPage() {
  const { t } = useTranslation();
  const wide = useMediaQuery(PRESENTER_QUERY);
  // Once wide or asked for, the view stays: a window that becomes narrower keeps its connection.
  const [shown, setShown] = useState(false);
  if (wide && !shown) setShown(true);
  const [asked, setAsked] = useState(false);

  return (
    <HostSession
      title={(title) => t('sessions.host.presenterTitle', { title })}
      hold={
        shown || wide
          ? null
          : (session) => (
              <NarrowNotice
                title={session.title}
                sessionId={session.id}
                onShow={() => {
                  setShown(true);
                  setAsked(true);
                }}
              />
            )
      }
    >
      {(props) => <Presenter {...props} asked={asked} />}
    </HostSession>
  );
}
