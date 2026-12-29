import type { ControlCommand, HostStateView, StandingsView } from '@synapse/shared';
import { useCallback, useLayoutEffect, useRef, type Ref, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { CommandError } from '../../hooks/useHostCommands';

export type Send = (command: ControlCommand) => void;

interface ControlButtonProps {
  readonly label: string;
  /** `aria-disabled`, so the button keeps the focus; a press then sends nothing. */
  readonly disabled?: boolean;
  readonly primary?: boolean;
  readonly onClick: () => void;
  readonly ref?: Ref<HTMLButtonElement> | undefined;
  /** Marks a standings button, so that the focus can be moved to it. */
  readonly standings?: 'hide' | 'leaderboard' | 'podium';
}

export function ControlButton({
  label,
  disabled = false,
  primary = false,
  onClick,
  ref,
  standings,
}: ControlButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      className={`button ${primary ? 'button--primary' : 'button--secondary'} host-control`}
      aria-disabled={disabled ? 'true' : undefined}
      data-standings={standings}
      onClick={() => {
        if (!disabled) onClick();
      }}
    >
      {label}
    </button>
  );
}

type Ranked = Exclude<StandingsView, 'hidden'>;

/**
 * The standings that come before the next slide: after a revealed quiz question the leaderboard,
 * and after the last one the podium too. `null` when the next step is a slide.
 */
export function nextStandings(state: HostStateView): Ranked | null {
  const allows = (view: Ranked) => state.allowedStandings.includes(view);
  if (state.standings === 'hidden' && allows('leaderboard')) return 'leaderboard';
  if (state.standings === 'leaderboard' && allows('podium')) return 'podium';
  return null;
}

/** What "Next" sends; `null` at the end of the presentation. */
export function nextCommand(state: HostStateView): ControlCommand | null {
  if (state.status === 'lobby') return { cmd: 'start' };
  const view = nextStandings(state);
  if (view) return { cmd: 'showStandings', view };
  return state.slideIndex < state.slideCount - 1 ? { cmd: 'next' } : null;
}

interface ControlsProps {
  readonly state: HostStateView;
  readonly send: Send;
}

/** "Start" in the lobby, then "Previous" and "Next"; `nextFirst` is the remote's order. */
export function MoveControls({
  state,
  send,
  nextFirst = false,
  nextRef,
}: ControlsProps & {
  readonly nextFirst?: boolean;
  readonly nextRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation();
  if (state.status === 'lobby') {
    return (
      <div className="host-controls">
        <ControlButton
          label={t('sessions.host.start')}
          primary
          onClick={() => send({ cmd: 'start' })}
        />
      </div>
    );
  }
  const previous = (
    <ControlButton
      key="prev"
      label={t('sessions.host.previous')}
      disabled={state.slideIndex === 0}
      onClick={() => send({ cmd: 'prev' })}
    />
  );
  const forward = nextCommand(state);
  const next = (
    <ControlButton
      key="next"
      ref={nextRef}
      label={t('sessions.host.next')}
      primary
      disabled={forward === null}
      onClick={() => {
        if (forward) send(forward);
      }}
    />
  );
  return <div className="host-controls">{nextFirst ? [next, previous] : [previous, next]}</div>;
}

export function AnswerControls({ state, send }: ControlsProps) {
  const { t } = useTranslation();
  return (
    <div className="host-controls">
      <ControlButton
        label={t('sessions.host.closeAnswers')}
        disabled={state.phase !== 'open'}
        onClick={() => send({ cmd: 'closeAnswers' })}
      />
      <ControlButton
        label={t('sessions.host.revealResults')}
        disabled={state.phase !== 'open' && state.phase !== 'closed'}
        onClick={() => send({ cmd: 'revealResults' })}
      />
    </div>
  );
}

/**
 * Shows and hides the leaderboard and the podium, as far as the `state` allows. A button that goes
 * away with the focus on it hands it to the hide button, else to "Show leaderboard", else to "Next".
 */
export function StandingsControls({
  state,
  send,
  nextRef,
}: ControlsProps & { readonly nextRef: RefObject<HTMLButtonElement | null> }) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const lost = useRef(false);
  // React runs this cleanup before it takes the button out of the page, while it still has focus.
  const watch = useCallback(
    (node: HTMLButtonElement) => () => {
      if (document.activeElement === node) lost.current = true;
    },
    [],
  );

  useLayoutEffect(() => {
    if (!lost.current) return;
    lost.current = false;
    const offered = (kind: string) =>
      container.current?.querySelector<HTMLButtonElement>(`[data-standings="${kind}"]`);
    (offered('hide') ?? offered('leaderboard') ?? nextRef.current)?.focus();
  });

  const shown: StandingsView = state.standings;
  const buttons = (['leaderboard', 'podium'] as const).filter(
    (view) => view !== shown && state.allowedStandings.includes(view),
  );
  if (shown === 'hidden' && buttons.length === 0) return null;

  return (
    <>
      <div ref={container} className="host-controls">
        {buttons.map((view) => (
          <ControlButton
            key={view}
            ref={watch}
            standings={view}
            label={t(`sessions.standings.show.${view}`)}
            onClick={() => send({ cmd: 'showStandings', view })}
          />
        ))}
        {shown === 'hidden' ? null : (
          <ControlButton
            key={`hide-${shown}`}
            ref={watch}
            standings="hide"
            label={t(`sessions.standings.hide.${shown}`)}
            onClick={() => send({ cmd: 'showStandings', view: 'hidden' })}
          />
        )}
      </div>
      {shown === 'hidden' ? null : <p>{t(`sessions.standings.showing.${shown}`)}</p>}
    </>
  );
}

export function CommandAlert({ error }: { readonly error: CommandError | null }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="form__error">
      {error ? <p key={error.key}>{t(error.message)}</p> : null}
    </div>
  );
}
